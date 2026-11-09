import { getApiClient, classifyError, getAllPages, studipId } from './api';
import { getStaleCacheData, setCache } from './cache';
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
    logger.warn('News', '/studip/news unavailable, falling back to /news', {
      type: classifyError(err).type,
    });
    return getAllPages(client, '/news');
  }
}

export async function fetchNews(userId, courses = []) {
  const cachedNews = (await getStaleCacheData(NEWS_CACHE_KEY))?.data ?? useStore.getState().news;

  try {
    const client = await getApiClient();

    // Personal + global fire immediately (2 requests, not per-course)
    const [personalResult, globalResult] = await Promise.allSettled([
      getAllPages(client, `/users/${studipId(userId)}/news`),
      fetchGlobalNews(client),
    ]);

    // Course news: capped at 3 concurrent requests to avoid hammering Stud.IP
    const courseResults = await concurrentSettled(
      courses,
      (c) => getAllPages(client, `/courses/${studipId(c.id)}/news`),
      3
    );

    const sources = [
      { source: 'Personal', sourceKey: 'personal', courseColor: null, result: personalResult },
      { source: 'UCB Global', sourceKey: 'global', courseColor: null, result: globalResult },
      ...courses.map((c, i) => ({
        source: c.title ?? 'Course',
        sourceKey: `course:${c.id}`,
        courseColor: c.color,
        result: courseResults[i],
      })),
    ];

    const freshItems = [];
    const failedSourceKeys = new Set();
    let firstError = null;

    sources.forEach(({ source, sourceKey, courseColor, result }) => {
      if (result.status === 'fulfilled') {
        const payload = result.value?.data ?? [];
        freshItems.push(
          ...payload.map((item) => mapNewsItem(item, source, sourceKey, courseColor))
        );
        return;
      }
      failedSourceKeys.add(sourceKey);
      if (!firstError) firstError = result.reason;
    });

    const attemptedSourceKeys = new Set([
      'personal',
      'global',
      ...courses.map((c) => `course:${c.id}`),
    ]);

    const cachedFallbackItems = (cachedNews ?? []).filter((item) => {
      const sKey = getSourceKey(item);
      return !attemptedSourceKeys.has(sKey) || failedSourceKeys.has(sKey);
    });

    const hadSuccess = sources.some(({ result }) => result.status === 'fulfilled');
    const merged = normalizeNewsItems([...freshItems, ...cachedFallbackItems]);
    const finalNews = hadSuccess
      ? merged
      : normalizeNewsItems(cachedNews ?? []);

    useStore.getState().setNews(finalNews);
    try { await setCache(NEWS_CACHE_KEY, finalNews); } catch {}
    await syncUnreadNewsCount(finalNews);

    if (hadSuccess) {
      useStore.getState().setOffline(false);
    } else if (firstError) {
      const classified = classifyError(firstError);
      if (classified.type === 'NO_INTERNET') {
        useStore.getState().setOffline(true);
      }
    }

    return finalNews;
  } catch (err) {
    const classified = classifyError(err);
    if (classified.type === 'NO_INTERNET') {
      useStore.getState().setOffline(true);
    }

    const fallback = normalizeNewsItems(cachedNews ?? []);
    useStore.getState().setNews(fallback);
    await syncUnreadNewsCount(fallback);
    return fallback;
  }
}
