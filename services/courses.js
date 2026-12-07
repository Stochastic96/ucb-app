import {
  getApiClient,
  classifyError,
  getAllPages,
  readCollection,
  readResource,
  isStudipId,
  studipId,
  PAGE_LIMIT,
  staleOrThrow as sharedStaleOrThrow,
} from './api';
import { setCache, getCache, getStaleCacheData } from './cache';
import { CACHE_TTL, STUDIP_ORIGIN } from '../constants/config';
import { COURSE_COLORS } from '../constants/colors';
import { concurrentSettled } from '../utils/concurrentMap';
import useStore from '../store/useStore';
import { toMillis } from '../utils/datetime';
import * as logger from './logger';

const staleOrThrow = (err, cacheKey, source) => sharedStaleOrThrow(err, cacheKey, source, 'Courses');

function relationshipId(raw, name) {
  const id = raw?.relationships?.[name]?.data?.id;
  return typeof id === 'string' ? id : null;
}

// Stud.IP hands back nulls, numbers and padded strings for the same field across
// installs, so every text attribute goes through here.
function cleanText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

// ── Courses ─────────────────────────────────────────────────────

// `start-semester` and `end-semester` are RELATIONSHIPS on the courses schema, not
// attributes — reading them as attributes is what left course.semester permanently
// empty. The semester title is resolved later from the /semesters list.
function mapCourse(raw) {
  const attrs = raw.attributes ?? {};
  return {
    id: raw.id,
    title: cleanText(attrs.title) || cleanText(attrs['course-number']) || 'Untitled Course',
    description: cleanText(attrs.description),
    semester: '',
    lecturerName: '',
    courseNumber: cleanText(attrs['course-number']),
    startSemesterId: relationshipId(raw, 'start-semester'),
    endSemesterId: relationshipId(raw, 'end-semester'),
  };
}

function getIncludedCourses(document) {
  const included = document?.included ?? [];
  const map = new Map();
  included
    .filter((item) => item.type === 'courses')
    .forEach((item) => map.set(item.id, item));
  return map;
}

async function fetchStudentCourses(client, userId) {
  const { data: memberships, included } = await getAllPages(
    client,
    `/users/${studipId(userId)}/course-memberships?include=course`
  );
  const includedCourses = getIncludedCourses({ included });

  return memberships
    .map((membership) => {
      const courseId = membership.relationships?.course?.data?.id;
      const course = courseId ? includedCourses.get(courseId) : null;
      return course ? mapCourse(course) : null;
    })
    .filter((c) => c && isStudipId(c.id));
}

// ── Semesters ───────────────────────────────────────────────────

// The semesters schema exposes title/description/start/end — not `begin`, and the
// timestamps are ISO 8601, not unix seconds. Both mistakes meant the old
// fetchCurrentSemester() could never find a current semester.
function mapSemester(raw) {
  const attrs = raw.attributes ?? {};
  return {
    id: raw.id,
    title: typeof attrs.title === 'string' ? attrs.title : '',
    start: toMillis(attrs.start),
    end: toMillis(attrs.end),
    isCurrent: attrs['is-current'] === true,
  };
}

// Never throws: a missing semester list must degrade the course filter, not break
// fetchCourses() outright.
export async function fetchSemesters(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = await getCache('semesters', CACHE_TTL.SEMESTERS);
    // An empty list is never a usable answer, so it must not short-circuit the fetch.
    // Caching one for the 7-day TTL would leave every course unfiltered for a week.
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
  }

  try {
    const client = await getApiClient();
    const { data: raw } = await getAllPages(client, '/semesters');
    const semesters = raw.filter((s) => typeof s?.id === 'string').map(mapSemester);
    if (semesters.length > 0) {
      try { await setCache('semesters', semesters); } catch {}
    } else {
      logger.warn('Courses', '/semesters returned nothing — not caching the empty list');
    }
    return semesters;
  } catch (err) {
    const { type, message } = classifyError(err);
    logger.warn('Courses', 'fetchSemesters failed, using saved list', { type, message });
    const stale = await getStaleCacheData('semesters');
    return Array.isArray(stale?.data) && stale.data.length > 0 ? stale.data : [];
  }
}

export function pickCurrentSemester(semesters, now = Date.now()) {
  const dated = semesters.filter((s) => s.start !== null && s.end !== null);

  const running = dated.find((s) => s.start <= now && now <= s.end);
  if (running) return running;

  // Between semesters (the break): the one that started most recently is still the
  // one a student thinks of as "current".
  const latestStarted = dated.filter((s) => s.start <= now).sort((a, b) => b.start - a.start)[0];
  if (latestStarted) return latestStarted;

  return semesters.find((s) => s.isCurrent) ?? null;
}

export async function fetchCurrentSemester(forceRefresh = false) {
  const semesters = await fetchSemesters(forceRefresh);
  const current = pickCurrentSemester(semesters);
  useStore.getState().setCurrentSemester(current);
  return current;
}

function withSemesterTitles(courses, semesters) {
  const byId = new Map(semesters.map((s) => [s.id, s]));
  // map() copies, so the cached (unfiltered, untitled) course list stays intact.
  return courses.map((c) => ({ ...c, semester: byId.get(c.startSemesterId)?.title ?? '' }));
}

// Bias is deliberate: when the semester cannot be judged, keep the course. One course
// too many is clutter; one missing course is a missed deadline.
function runsInSemester(course, current, byId) {
  const start = byId.get(course.startSemesterId);
  if (!start || start.start === null) return true;
  if (start.start > current.start) return false;      // starts next semester
  if (!course.endSemesterId) return true;             // runs indefinitely
  const end = byId.get(course.endSemesterId);
  if (!end || end.start === null) return true;
  return end.start >= current.start;
}

// ── Course colours ──────────────────────────────────────────────

// FNV-1a over the course id. Colours were previously assigned by array index, so they
// reshuffled whenever Stud.IP returned the courses in a different order — the
// timetable repainted itself between refreshes. Hashing the id pins a colour to a
// course for good.
function hashId(id) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function assignCourseColors(courses) {
  const count = COURSE_COLORS.length;
  const used = new Set();
  const colorById = new Map();
  // Sort by id so collision resolution is order-independent too.
  const byId = [...courses].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  byId.forEach((course) => {
    let slot = hashId(course.id) % count;
    // Walk to the next free slot so two courses only share a colour once all 12 are taken.
    for (let tries = 0; tries < count && used.has(slot); tries += 1) {
      slot = (slot + 1) % count;
    }
    used.add(slot);
    colorById.set(course.id, COURSE_COLORS[slot]);
  });

  return courses.map((course) => ({ ...course, color: colorById.get(course.id) }));
}

// Pure: takes the full course list plus the semester list and returns the current
// semester with the courses that run in it, titled and coloured.
export function selectCurrentCourses(courses, semesters, now = Date.now()) {
  const list = Array.isArray(courses) ? courses : [];
  const known = Array.isArray(semesters) ? semesters : [];
  const current = pickCurrentSemester(known, now);
  const titled = withSemesterTitles(list, known);

  if (!current || current.start === null) {
    // No usable semester list: every course is returned rather than guessing which
    // term a course belongs to. The backstop is bootstrap's event window
    // (deriveActiveCourseIds, 30 days back / 180 ahead), which drops courses with no
    // recent dates before the store is written. A screen calling fetchCourses()
    // directly in this state does see the full enrolment history.
    return { current, courses: assignCourseColors(titled) };
  }

  const byId = new Map(known.map((s) => [s.id, s]));
  return {
    current,
    courses: assignCourseColors(titled.filter((c) => runsInSemester(c, current, byId))),
  };
}

// ── Lecturers ───────────────────────────────────────────────────

// Courses carry no lecturer name (the courses schema has no formatted-name), so the
// name comes from the course memberships with permission "dozent".
function mapLecturerNames(doc) {
  const users = new Map(
    (doc.included ?? [])
      .filter((item) => item?.type === 'users' && isStudipId(item.id))
      .map((user) => [user.id, user])
  );
  return doc.data
    .filter((m) => m?.attributes?.permission === 'dozent')
    .sort((a, b) => (Number(a.attributes?.position) || 0) - (Number(b.attributes?.position) || 0))
    .map((m) => cleanText(users.get(m.relationships?.user?.data?.id)?.attributes?.['formatted-name']))
    .filter(Boolean);
}

export async function fetchCourseLecturers(courseId) {
  const id = studipId(courseId);
  const cacheKey = `lecturers_${id}`;
  const cached = await getCache(cacheKey, CACHE_TTL.LECTURERS);
  if (cached) return cached;

  try {
    const client = await getApiClient();
    const path = `/courses/${id}/memberships?filter%5Bpermission%5D=dozent&include=user&page%5Blimit%5D=${PAGE_LIMIT}`;
    const doc = readCollection(await client.get(path));
    // If the install ignores filter[permission] we would be holding the first 30
    // participants — students included. Keep no names rather than wrong ones.
    const filterWorked = doc.data.every((m) => m?.attributes?.permission === 'dozent');
    if (!filterWorked) {
      logger.warn('Courses', 'Lecturer filter not supported by Stud.IP, skipping names');
    }
    const data = filterWorked ? mapLecturerNames(doc) : [];
    try { await setCache(cacheKey, data); } catch {}
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    return staleOrThrow(err, cacheKey, 'fetchCourseLecturers');
  }
}

async function lecturerNamesFor(courseId, cacheOnly) {
  if (!isStudipId(courseId)) return []; // never build a cache key from an unsafe id
  if (cacheOnly) {
    const saved = await getStaleCacheData(`lecturers_${courseId}`);
    return Array.isArray(saved?.data) ? saved.data : [];
  }
  return (await fetchCourseLecturers(courseId)).data;
}

// Names are cached for a week, so this only costs requests on the first load after an
// install or a cache clear. A failure leaves one name blank, never breaks the list.
export async function withLecturerNames(courses, { cacheOnly = false } = {}) {
  const results = await concurrentSettled(courses, (c) => lecturerNamesFor(c.id, cacheOnly), 3);
  return courses.map((course, i) => {
    const names =
      results[i]?.status === 'fulfilled' && Array.isArray(results[i].value) ? results[i].value : [];
    return { ...course, lecturerName: names.join(', ') };
  });
}

// ── Reads ───────────────────────────────────────────────────────

export async function fetchCourses(userId, forceRefresh = false) {
  const semesters = await fetchSemesters();

  // One place that turns a raw course list into what the store should hold.
  const show = async (list, { cacheOnly = false } = {}) => {
    const { current, courses } = selectCurrentCourses(list, semesters);
    const named = await withLecturerNames(courses, { cacheOnly });
    useStore.getState().setCurrentSemester(current);
    useStore.getState().setCourses(named);
    return named;
  };

  if (!forceRefresh) {
    const cached = await getCache('courses', CACHE_TTL.COURSES);
    if (cached) {
      // The cache holds ALL courses unfiltered, so the semester filter runs on read.
      // cacheOnly: a courses cache hit should render immediately — it must not block
      // on one lecturer request per course. The fresh path below fills that cache
      // (7-day TTL), and a failed lecturer read is not cached, so without this a
      // rate-limited or offline fan-out would repeat on every single bootstrap.
      return { ...cached, data: await show(cached.data, { cacheOnly: true }) };
    }
  }

  try {
    const client = await getApiClient();
    let data = [];

    try {
      data = await fetchStudentCourses(client, userId);
    } catch (err) {
      // Only a missing route justifies the fallback below. A 401 or 429 must
      // propagate instead of quietly triggering a second request.
      if (err.response?.status !== 404) throw err;
      data = [];
    }

    if (data.length === 0) {
      const { data: raw } = await getAllPages(client, `/users/${studipId(userId)}/courses`);
      data = raw.filter((item) => isStudipId(item?.id)).map((item) => mapCourse(item));
    }

    try { await setCache('courses', data); } catch {}

    const filtered = await show(data);
    useStore.getState().setOffline(false);
    return { data: filtered, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    const stale = await staleOrThrow(err, 'courses', 'fetchCourses');
    return { ...stale, data: await show(stale.data, { cacheOnly: true }) };
  }
}

export async function fetchCourseDetail(courseId) {
  const id = studipId(courseId);
  const cacheKey = `course_${id}`;
  const cached = await getCache(cacheKey, CACHE_TTL.COURSES);
  if (cached) return cached;

  try {
    const client = await getApiClient();
    // readResource first: an HTML login page used to be cached as "the course" for 24 h.
    const data = readResource(await client.get(`/courses/${id}`));
    try { await setCache(cacheKey, data); } catch {}
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    return staleOrThrow(err, cacheKey, 'fetchCourseDetail');
  }
}

// ── Files ───────────────────────────────────────────────────────

// Only ever hand the browser a link that points at Stud.IP itself.
function toDownloadUrl(value) {
  if (typeof value !== 'string') return null;
  if (value.startsWith(`${STUDIP_ORIGIN}/`)) return value;
  if (value.startsWith('/')) return `${STUDIP_ORIGIN}${value}`;
  return null;
}

// Where the download link sits varies between Stud.IP versions and their docs: `meta`
// carries it on current installs (spelled download-url, or download-link in the German
// docs), and older shapes put it in links['content-url'] or an attribute. Try each, so
// one install's spelling does not leave every row dead.
//
// If none of them yields a link we trust, the answer is null and the row renders
// disabled. Deliberately NOT falling back to the GET /file-refs/{id}/content route:
// that needs Basic Auth in whatever browser we hand it to, and a tested refusal
// (javascript:, another host, plain http, schemeless) must stay a refusal.
function fileDownloadUrl(f) {
  const attrs = f.attributes ?? {};
  if (attrs['is-downloadable'] === false) return null;

  const candidates = [
    f.meta?.['download-url'],
    f.meta?.['download-link'],
    f.links?.['content-url'],
    attrs['download-url'],
  ];
  for (const candidate of candidates) {
    const url = toDownloadUrl(candidate);
    if (url) return url;
  }
  return null;
}

// file-refs expose `filesize`, not `size`.
function mapFile(f) {
  const attrs = f.attributes ?? {};
  const size = Number(attrs.filesize);
  return {
    id: f.id,
    name: cleanText(attrs.name) || 'File',
    size: Number.isFinite(size) && size >= 0 ? size : 0,
    mimeType: cleanText(attrs['mime-type']),
    downloadUrl: fileDownloadUrl(f),
  };
}

export async function fetchCourseFiles(courseId) {
  const id = studipId(courseId);
  const cacheKey = `files_${id}`;
  const cached = await getCache(cacheKey, CACHE_TTL.FILES);
  if (cached) return cached;

  try {
    const client = await getApiClient();
    const { data: refs } = await getAllPages(client, `/courses/${id}/file-refs`);
    const data = refs.filter((f) => isStudipId(f?.id)).map(mapFile);
    try { await setCache(cacheKey, data); } catch {}
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    return staleOrThrow(err, cacheKey, 'fetchCourseFiles');
  }
}

// ── Announcements ───────────────────────────────────────────────

// The news schema uses title/content/publication-start. The old topic/body/date names
// are kept as fallbacks for older Stud.IP installs.
function mapAnnouncement(n) {
  const attrs = n.attributes ?? {};
  return {
    id: n.id,
    title: cleanText(attrs.title) || cleanText(attrs.topic) || 'Announcement',
    body: cleanText(attrs.content) || cleanText(attrs.body),
    date: attrs['publication-start'] ?? attrs.mkdate ?? attrs.date ?? null,
  };
}

export async function fetchCourseAnnouncements(courseId) {
  const id = studipId(courseId);
  const cacheKey = `announce_${id}`;
  const cached = await getCache(cacheKey, CACHE_TTL.ANNOUNCEMENTS);
  if (cached) return cached;

  try {
    const client = await getApiClient();
    const { data: items } = await getAllPages(client, `/courses/${id}/news`);
    const data = items
      .filter((n) => isStudipId(n?.id))
      .map(mapAnnouncement)
      .sort((a, b) => (toMillis(b.date) ?? -Infinity) - (toMillis(a.date) ?? -Infinity));
    try { await setCache(cacheKey, data); } catch {}
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    return staleOrThrow(err, cacheKey, 'fetchCourseAnnouncements');
  }
}
