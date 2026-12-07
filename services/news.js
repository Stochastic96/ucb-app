import { getApiClient, classifyError, getAllPages, isStudipId, studipId } from './api';
import { getStaleCacheData, getCache, setCache } from './cache';
import { CACHE_TTL } from '../constants/config';
import { concurrentSettled } from '../utils/concurrentMap';
import useStore from '../store/useStore';
import { syncUnreadNewsCount } from './newsState';
import { toSeconds } from '../utils/datetime';
import { toPlainText } from '../utils/text';
import * as logger from './logger';

const NEWS_CACHE_KEY = 'news';

function getSourceKey(item) {
  return item?.sourceKey ?? item?.source ?? 'news';
}

export function getNewsIdentity(item) {
  if (!item) return '';
  return item.uniqueKey ?? `${getSourceKey(item)}:${item.id}`;
}

function sortNewsItems(items) {
  return [...items].sort((a, b) => {
    const da = toSeconds(a.date) ?? -Infinity;
    const db = toSeconds(b.date) ?? -Infinity;
    return db - da;
  });
}

// How specific a feed is about an announcement. The course feed wins because it is the
// only one that carries a course label and colour; the global feed is the vaguest.
function sourceRank(item) {
  const key = getSourceKey(item);
  if (key.startsWith('course:')) return 0;
  if (key === 'personal') return 1;
  return 2;
}

function normalizeNewsItems(items = []) {
  const seenKeys = new Set();
  const byNewsId = new Map();

  sortNewsItems(items).forEach((item) => {
    const normalized = {
      ...item,
      sourceKey: getSourceKey(item),
      uniqueKey: getNewsIdentity(item),
    };

    if (seenKeys.has(normalized.uniqueKey)) return;
    seenKeys.add(normalized.uniqueKey);

    // One announcement reaches us from several feeds at once (own feed, course feed,
    // global feed) with a different sourceKey each time. Keying only on
    // `sourceKey:id` let it show up to three times and counted each copy towards the
    // unread badge, so collapse on the Stud.IP news id and keep the most specific feed.
    const key = normalized.id ?? normalized.uniqueKey;
    const existing = byNewsId.get(key);
    if (!existing || sourceRank(normalized) < sourceRank(existing)) {
      byNewsId.set(key, normalized);
    }
  });

  return sortNewsItems([...byNewsId.values()]);
}

// The news schema exposes title/content/publication-start/mkdate. `topic`, `body` and
// `date` are kept as fallbacks for older installs — reading `body` alone meant every
// announcement arrived with an empty body. Content is HTML, so it is flattened here
// once, which also keeps the NewsFeed search from matching tag names.
function mapNewsItem(raw, source, sourceKey, courseColor) {
  const attrs = raw.attributes ?? {};
  return {
    id: raw.id,
    title: attrs.title ?? attrs.topic ?? 'Announcement',
    body: toPlainText(attrs.content ?? attrs.body ?? ''),
    date: attrs['publication-start'] ?? attrs.mkdate ?? attrs.date ?? null,
    source,
    sourceKey,
    uniqueKey: `${sourceKey}:${raw.id}`,
    courseColor: courseColor ?? null,
  };
}

// GET /studip/news is the system-wide announcement feed. GET /news is the signed-in
// user's OWN feed, which overlaps /users/{id}/news and the course feeds — it was the
// main source of the duplicates. Kept only as a fallback for installs without the
// /studip route.
async function fetchGlobalNews(client) {
  try {
    return await getAllPages(client, '/studip/news');
  } catch (err) {
    // Only a missing route means "older install". Retrying a 401 or an outage on
    // /news would just send a second failed request.
    if (err?.response?.status !== 404) throw err;
    logger.warn('News', '/studip/news unavailable, falling back to /news', {
      type: classifyError(err).type,
    });
    return getAllPages(client, '/news');
  }
}

const SESSION_ERRORS = new Set(['AUTH_FAILED', 'NO_CREDENTIALS']);

function buildSources(userId, courses) {
  const list = Array.isArray(courses) ? courses : [];
  return [
    { source: 'Personal', sourceKey: 'personal', courseColor: null,
      load: (client) => getAllPages(client, `/users/${studipId(userId)}/news`) },
    { source: 'UCB Global', sourceKey: 'global', courseColor: null,
      load: (client) => fetchGlobalNews(client) },
    ...list.filter((c) => isStudipId(c?.id)).map((c) => ({
      source: c.title || 'Course',
      sourceKey: `course:${c.id}`,
      courseColor: c.color ?? null,
      load: (client) => getAllPages(client, `/courses/${studipId(c.id)}/news`),
    })),
  ];
}

// Unless `force` is set, news saved less than CACHE_TTL.NEWS ago is reused without a
// request (pull-to-refresh and login pass force). Never throws for an ordinary failure: what could not be refreshed is answered from
// the saved feed. It DOES throw when Stud.IP rejects the session — asking the remaining
// sources with a rejected password would only pile up failed logins.
export async function fetchNews(userId, courses = [], force = false) {
  if (!force) {
    const fresh = await getCache(NEWS_CACHE_KEY, CACHE_TTL.NEWS);
    if (Array.isArray(fresh?.data)) {
      useStore.getState().setNews(fresh.data);
      await syncUnreadNewsCount(fresh.data);
      return fresh.data;
    }
  }

  const saved = (await getStaleCacheData(NEWS_CACHE_KEY))?.data ?? useStore.getState().news;
  const cachedNews = Array.isArray(saved) ? saved : [];

  let client;
  let sources;
  try {
    studipId(userId); // an unsafe user id fails here, before any request
    client = await getApiClient();
    sources = buildSources(userId, courses);
  } catch (err) {
    throw classifyError(err);
  }

  let sessionError = null;
  let skipped = 0;
  // One queue, at most 3 requests at a time.
  const results = await concurrentSettled(sources, async (src) => {
    if (sessionError) throw sessionError;
    try {
      const { data } = await src.load(client);
      return data
        .filter((n) => isStudipId(n?.id))
        .map((n) => mapNewsItem(n, src.source, src.sourceKey, src.courseColor));
    } catch (err) {
      const status = err?.response?.status;
      // No access to this one feed (a course without a news tool, or a closed one):
      // skip it without treating the whole fetch as failed.
      if (status === 403 || status === 404) {
        skipped += 1;
        return [];
      }
      const classified = classifyError(err);
      if (SESSION_ERRORS.has(classified.type)) sessionError = classified;
      throw classified;
    }
  }, 3);
  if (sessionError) throw sessionError;

  const fresh = [];
  const failedKeys = new Set();
  const failedTypes = new Set();
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      fresh.push(...r.value);
      return;
    }
    failedKeys.add(sources[i].sourceKey);
    failedTypes.add(r.reason?.type ?? 'UNKNOWN');
  });
  if (skipped > 0) logger.warn('News', 'No access to some news sources, skipping them', { skipped });
  if (failedKeys.size > 0) {
    logger.warn('News', 'Some news sources failed, keeping saved items', {
      failed: failedKeys.size,
      types: [...failedTypes],
    });
  }

  // Keep the saved announcements of every source that could not be refreshed (#10).
  const attempted = new Set(sources.map((src) => src.sourceKey));
  const kept = cachedNews.filter((item) => {
    const key = getSourceKey(item);
    return !attempted.has(key) || failedKeys.has(key);
  });

  const hadSuccess = failedKeys.size < results.length;
  const finalNews = normalizeNewsItems(hadSuccess ? [...fresh, ...kept] : cachedNews);

  useStore.getState().setNews(finalNews);
  if (hadSuccess) {
    // Only a real answer refreshes the cache timestamp: re-saving the old feed after a
    // total failure would make stale news look fresh.
    try { await setCache(NEWS_CACHE_KEY, finalNews); } catch {}
    useStore.getState().setOffline(false);
  } else if (failedTypes.has('NO_INTERNET')) {
    useStore.getState().setOffline(true);
  }
  await syncUnreadNewsCount(finalNews);
  return finalNews;
}
