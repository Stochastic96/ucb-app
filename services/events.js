import { getApiClient, classifyError, getAllPages, isStudipId, studipId, staleOrThrow } from './api';
import { setCache, getCache } from './cache';
import { CACHE_TTL } from '../constants/config';
import { concurrentSettled } from '../utils/concurrentMap';
import { toMillis } from '../utils/datetime';
import * as logger from './logger';

// A bad password or a missing credential is about the session, not about one course:
// the moment one course reports it, stop asking for the rest.
const SESSION_ERRORS = new Set(['AUTH_FAILED', 'NO_CREDENTIALS']);

function parseLocation(location) {
  if (!location) return { room: '', building: '', buildingId: null };

  const normalized = String(location).replace(/\s+/g, ' ').trim();

  const buildingRoomMatch = normalized.match(/\b(\d{4})\s*[-/]\s*([A-Za-z0-9.-]+)\b/);
  if (buildingRoomMatch) {
    return {
      building: buildingRoomMatch[1],
      room: buildingRoomMatch[2],
      buildingId: buildingRoomMatch[1],
    };
  }

  const buildingOnlyMatch = normalized.match(/\b(\d{4})\b/);
  const roomMatch =
    normalized.match(/\b(?:room|raum)\s*[:.-]?\s*([A-Za-z0-9.-]+)\b/i) ??
    normalized.match(/\b([A-Za-z]{0,3}\d{1,3}[A-Za-z]?)\b/);

  if (buildingOnlyMatch) {
    return {
      building: buildingOnlyMatch[1],
      room: roomMatch?.[1] ?? normalized,
      buildingId: buildingOnlyMatch[1],
    };
  }

  return { room: normalized, building: '', buildingId: null };
}

// course-events attributes: title, description, start, end, categories, location
// (plus is-cancelled on Stud.IP 6). The event itself carries no lecturer name, so the
// professor comes from the course.
function mapEvent(raw, course) {
  const attrs = raw.attributes ?? {};
  const loc = parseLocation(attrs.location ?? attrs.room ?? '');
  return {
    id: raw.id,
    courseId: course.id,
    courseTitle: course.title,
    courseColor: course.color,
    title: attrs.title ?? attrs.description ?? course.title,
    start: attrs.start ?? attrs['start-time'] ?? null,
    end: attrs.end ?? attrs['end-time'] ?? null,
    room: loc.room,
    building: loc.building,
    buildingId: loc.buildingId,
    isCancelled: attrs['is-cancelled'] === true,
    professorName: course.lecturerName ?? '',
  };
}

function errorType(err) {
  return err?.type ?? classifyError(err).type;
}

async function fetchEventsForCourse(course, client, forceRefresh = false) {
  const id = studipId(course?.id);
  const cacheKey = `events_${id}`;
  if (!forceRefresh) {
    const cached = await getCache(cacheKey, CACHE_TTL.EVENTS);
    if (Array.isArray(cached?.data)) return cached.data;
  }

  try {
    const { data: raw } = await getAllPages(client, `/courses/${id}/events`);
    const data = raw.filter((e) => isStudipId(e?.id)).map((e) => mapEvent(e, course));
    try { await setCache(cacheKey, data); } catch {}
    return data;
  } catch (err) {
    // A course whose dates the student may not read is a normal state, not a failure.
    if (err?.response?.status === 403) {
      logger.warn('Events', 'No access to the events of one course, skipping it');
      return [];
    }
    const stale = await staleOrThrow(err, cacheKey, 'fetchEventsForCourse', 'Events');
    return Array.isArray(stale.data) ? stale.data : [];
  }
}

// Returns the flattened, time-sorted events of every course. Does NOT write the store:
// bootstrap trims the list to the active courses first and sets it once.
export async function fetchAllEvents(courses, forceRefresh = false) {
  if (!Array.isArray(courses) || courses.length === 0) return [];

  let client;
  try {
    client = await getApiClient();
  } catch (err) {
    throw classifyError(err);
  }

  let sessionError = null;
  const results = await concurrentSettled(
    courses,
    async (c) => {
      if (sessionError) throw sessionError;
      try {
        return await fetchEventsForCourse(c, client, forceRefresh);
      } catch (err) {
        if (SESSION_ERRORS.has(errorType(err))) sessionError = err;
        throw err;
      }
    },
    3
  );
  if (sessionError) throw sessionError;

  const failed = results.filter((r) => r.status === 'rejected');
  // Every course failing is a real outage — report it rather than render an empty
  // timetable that looks like "you have no classes".
  if (failed.length === results.length) throw failed[0].reason;
  if (failed.length > 0) {
    logger.warn('Events', 'Some courses were skipped', {
      skipped: failed.length,
      types: [...new Set(failed.map((r) => errorType(r.reason)))],
    });
  }

  return results
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value)
    .sort((a, b) => (toMillis(a.start) ?? Infinity) - (toMillis(b.start) ?? Infinity));
}
