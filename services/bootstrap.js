import useStore from '../store/useStore';
import { fetchProfile } from './profile';
import { fetchCourses, selectCurrentCourses, withLecturerNames } from './courses';
import { getStaleCacheData } from './cache';
import { fetchAllEvents } from './events';
import { fetchNews } from './news';
import { syncUnreadNewsCount } from './newsState';
import { loadGoingState } from './reminders';
import { drainOfflineQueue } from './offlineQueue';
import { toMillis } from '../utils/datetime';
import * as logger from './logger';

// 30 days back → 180 days ahead: covers the active semester plus next one
const WINDOW_PAST_MS = 30 * 24 * 60 * 60 * 1000;
const WINDOW_FUTURE_MS = 180 * 24 * 60 * 60 * 1000;

// Deduplication guard — concurrent callers share one in-flight bootstrap
// Protects against concurrent _runBootstrap calls that would race to write the store
let _inflightBootstrap = null;

function deriveActiveCourseIds(events) {
  const now = Date.now();
  const ids = new Set();
  events.forEach((e) => {
    const t = toMillis(e.start);
    if (t !== null && t >= now - WINDOW_PAST_MS && t <= now + WINDOW_FUTURE_MS) {
      if (e.courseId) ids.add(e.courseId);
    }
  });
  return ids;
}

// Cancelled dates (Stud.IP 6 `is-cancelled`) never reach the store and never make a
// course count as active. Then: keep the courses that have a date in the window, and
// only their dates. With no active course at all, nothing is trimmed.
function pickActive(allCourses, allEvents) {
  const held = (allEvents ?? []).filter((e) => !e?.isCancelled);
  const activeIds = deriveActiveCourseIds(held);
  if (activeIds.size === 0) return { courses: allCourses, events: held };
  return {
    courses: allCourses.filter((c) => activeIds.has(c.id)),
    events: held.filter((e) => activeIds.has(e.courseId)),
  };
}

// Each run clears the guard only if it is still the current one. Clearing it
// unconditionally let a finishing run wipe the guard of a forced refresh queued behind
// it, so a third caller started yet another run in parallel.
function track(promise) {
  const tracked = promise.finally(() => {
    if (_inflightBootstrap === tracked) _inflightBootstrap = null;
  });
  _inflightBootstrap = tracked;
  return tracked;
}

export function bootstrapSessionData(force = false) {
  // If not forcing, return in-flight promise or start new one
  if (_inflightBootstrap && !force) {
    logger.debug('Bootstrap', 'Returning in-flight bootstrap');
    return _inflightBootstrap;
  }

  // If forcing and already in-flight, queue this as the next run (sequential, not parallel)
  if (_inflightBootstrap && force) {
    logger.debug('Bootstrap', 'Queueing forced refresh after current bootstrap');
    return track(_inflightBootstrap.catch(() => {}).then(() => _runBootstrap(true)));
  }

  logger.debug('Bootstrap', `Starting new bootstrap (force=${force})`);
  return track(_runBootstrap(force));
}

async function _runBootstrap(force) {
  const store = useStore.getState();
  store.setHydrating(true);
  store.setBootstrapError(null);

  try {
    logger.info('Bootstrap', 'Starting');
    const profileResult = await fetchProfile(force);
    logger.info('Bootstrap', 'Profile loaded');
    const userId = profileResult?.data?.id ?? store.userId;
    if (!userId) {
      throw { type: 'NO_CREDENTIALS', message: 'No logged-in user was found.' };
    }

    const coursesResult = await fetchCourses(userId, force);
    const allCourses = coursesResult?.data ?? [];

    // One request for the whole calendar when the install serves /users/{id}/events,
    // otherwise one per course. Needed to determine which courses are active.
    const allEvents = (await fetchAllEvents(allCourses, force, { userId })) ?? [];

    // Keep only courses with a (non-cancelled) date in the current/upcoming window,
    // and only their dates, so the timetable stays clean.
    const { courses, events } = pickActive(allCourses, allEvents);
    store.setCourses(courses);
    store.setEvents(events);

    // News is the least-critical slice — a failure here must NOT discard the already-loaded
    // courses/events or block dataReady from being set below. Declared outside the try so
    // the return value below stays in scope even when the fetch throws.
    let news = [];
    try {
      news = await fetchNews(userId, courses, force); // also syncs the unread badge
    } catch (newsErr) {
      logger.warn('Bootstrap', 'News fetch failed (non-fatal)', { error: newsErr?.message ?? newsErr });
    }

    // Load persisted RSVP state once per bootstrap so every screen starts with it.
    // Non-critical: a failure here must not abort the bootstrap.
    try {
      const { goingEventIds, goingSportIds } = await loadGoingState();
      store.setGoingEventIds(goingEventIds);
      store.setGoingSportIds(goingSportIds);
    } catch {}

    const lastUpdated = new Date();
    store.setLastSyncAt(lastUpdated);
    store.setDataReady(true);
    // No setOffline(false) here: each service owns the flag. A run that succeeded on
    // saved data (served because the network was down) must keep the offline banner.

    // Drain any queued offline operations (notification side-effects).
    // Fire-and-forget — drain failures must not abort bootstrap.
    drainOfflineQueue().catch((err) => {
      logger.warn('Bootstrap', 'Offline queue drain failed', { error: err?.message });
    });

    logger.info('Bootstrap', 'Complete', { course_count: courses.length, event_count: events.length });

    return {
      profile: profileResult?.data ?? null,
      courses,
      events,
      news,
      lastSyncAt: lastUpdated,
    };
  } catch (error) {
    const normalized = {
      type: error?.type ?? 'UNKNOWN',
      message: error?.message ?? 'Unable to load your Stud.IP data.',
    };
    logger.error('Bootstrap', 'Failed', normalized);
    // On a first-load failure, clear any partial state so the UI shows a clean error.
    // Read through getState(): `store` is a snapshot taken before the fetches ran, so its
    // dataReady would still say false even after a successful load set it to true.
    if (!useStore.getState().dataReady) {
      store.setCourses([]);
      store.setEvents([]);
      store.setBootstrapError(normalized);
    }
    throw normalized;
  } finally {
    store.setHydrating(false);
  }
}

// Coming back from the background re-runs a normal (TTL-respecting) bootstrap, so only
// what has expired is fetched again. It is skipped when the user is logged out, nothing
// has loaded yet (the cold-start path owns that), or the last sync is recent.
export const RESUME_REFRESH_MIN_MS = 15 * 60 * 1000;

export function shouldRefreshOnResume({ isLoggedIn, dataReady, lastSyncAt }, now = Date.now()) {
  if (!isLoggedIn || !dataReady) return false;
  const last = toMillis(lastSyncAt);
  return last === null || now - last >= RESUME_REFRESH_MIN_MS;
}

export function refreshOnResume() {
  if (!shouldRefreshOnResume(useStore.getState())) return null;
  logger.info('Bootstrap', 'Refreshing after resume');
  return bootstrapSessionData(false).catch((err) => {
    logger.warn('Bootstrap', 'Resume refresh failed', { type: err?.type ?? 'UNKNOWN' });
  });
}

// Hydrates the Zustand store from stale AsyncStorage cache on cold starts.
// This allows the UI to render cached data instantly before background sync starts.
export async function hydrateStoreFromCache() {
  const store = useStore.getState();
  try {
    // Same pipeline as a live fetch, just fed from the saved lists: pick the current
    // semester, keep the courses that run in it, and show the lecturer names that are
    // already saved (cacheOnly — a cold start must not wait on the network). Then the
    // same active-course rule as a live bootstrap, so a cold start shows the same lists
    // (and no cancelled dates) as the sync that follows it.
    const semesters = await getStaleCacheData('semesters');
    const courses = await getStaleCacheData('courses');
    const savedEvents = await getStaleCacheData('events');
    const eventList = (Array.isArray(savedEvents?.data) ? savedEvents.data : [])
      .slice()
      .sort((a, b) => (toMillis(a?.start) ?? Infinity) - (toMillis(b?.start) ?? Infinity));
    let events = [];
    if (Array.isArray(courses?.data)) {
      const { current, courses: semCourses } = selectCurrentCourses(courses.data, semesters?.data);
      const named = await withLecturerNames(semCourses, { cacheOnly: true });
      const active = pickActive(named, eventList);
      events = active.events;
      store.setCurrentSemester(current);
      store.setCourses(active.courses);
      store.setEvents(events);
    } else if (eventList.length > 0) {
      events = eventList.filter((e) => !e?.isCancelled);
      store.setEvents(events);
    }

    // Load news
    const news = await getStaleCacheData('news');
    if (news?.data) {
      store.setNews(news.data);
      await syncUnreadNewsCount(news.data);
    }

    // Only mark as ready if we actually have some cached data to render
    const hasCache =
      (courses?.data && courses.data.length > 0) ||
      events.length > 0 ||
      (news?.data && news.data.length > 0);

    if (hasCache) {
      store.setDataReady(true);
      return true;
    }
    return false;
  } catch (err) {
    logger.warn('Bootstrap', 'Failed to hydrate store from cache', err);
    return false;
  }
}
