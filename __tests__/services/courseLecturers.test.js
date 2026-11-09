// Fix 9: lecturer names come from the course's lecturer memberships — and nothing else is kept.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import * as logger from '../../services/logger';
import { fetchCourseLecturers, withLecturerNames, fetchCourses } from '../../services/courses';
import { hydrateStoreFromCache } from '../../services/bootstrap';
import { setCache, getStaleCacheData } from '../../services/cache';
import useStore from '../../store/useStore';

// Non-empty so fetchSemesters serves it from cache without a request, but undatable
// and not current, so pickCurrentSemester() returns null and no course is filtered.
const NO_FILTER_SEMESTERS = [{ id: 'sem-test', title: '', start: null, end: null, isCurrent: false }];

const COURSE_ID = '188ff2b774debf1686e0b6977d67d018';
const LECTURER_1 = '8fed10c09cf445f05568e83b5138d7d1';
const LECTURER_2 = '7bbf921bfbc273e192984b32d775f281';

// Same shape as the real /courses/{id}/memberships?filter[permission]=dozent&include=user
// response. Names and contact details replaced with made-up ones.
function membership(userId, position, permission = 'dozent') {
  return {
    type: 'course-memberships',
    id: `${COURSE_ID}_${userId}`,
    attributes: { permission, position, group: 0, label: '' },
    relationships: { user: { data: { type: 'users', id: userId } } },
  };
}
function user(id, formattedName) {
  return {
    type: 'users', id,
    attributes: { username: 'someone', 'formatted-name': formattedName, email: 'someone@example.org', phone: null },
  };
}
const LECTURERS_DOC = {
  meta: { page: { offset: 0, limit: 30, total: 2 } },
  // listed out of order on purpose: position decides
  data: [membership(LECTURER_2, 1), membership(LECTURER_1, 0)],
  included: [user(LECTURER_1, 'Prof. Dr. Anna Example'), user(LECTURER_2, 'Ben Sample')],
};

function recordingClient(answer) {
  const calls = [];
  return { calls, async get(path) { calls.push(path); return { data: answer(path) }; } };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setCache('semesters', NO_FILTER_SEMESTERS);
  useStore.getState().setCourses([]);
});
afterEach(() => jest.restoreAllMocks());

describe('fetchCourseLecturers', () => {
  it('asks Stud.IP for lecturers only, in one request', async () => {
    const client = recordingClient(() => LECTURERS_DOC);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await fetchCourseLecturers(COURSE_ID);
    expect(client.calls).toEqual([
      `/courses/${COURSE_ID}/memberships?filter%5Bpermission%5D=dozent&include=user&page%5Blimit%5D=30`,
    ]);
  });

  it('returns the names in Stud.IP order (position), and stores nothing but the names', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(recordingClient(() => LECTURERS_DOC));
    const { data } = await fetchCourseLecturers(COURSE_ID);
    expect(data).toEqual(['Prof. Dr. Anna Example', 'Ben Sample']);
    const saved = await getStaleCacheData(`lecturers_${COURSE_ID}`);
    expect(saved.data).toEqual(['Prof. Dr. Anna Example', 'Ben Sample']);
    expect(JSON.stringify(saved.data)).not.toMatch(/@|someone/);
  });

  it('serves the cache on the next call', async () => {
    const client = recordingClient(() => LECTURERS_DOC);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await fetchCourseLecturers(COURSE_ID);
    await fetchCourseLecturers(COURSE_ID);
    expect(client.calls).toHaveLength(1);
  });

  it('keeps no names at all if Stud.IP ignores the filter and sends students', async () => {
    const warn = jest.spyOn(logger, 'warn');
    const unfiltered = {
      meta: { page: { total: 71 } },
      data: [membership(LECTURER_1, 0), membership('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 5, 'autor')],
      included: [user(LECTURER_1, 'Prof. Dr. Anna Example'), user('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'A Student')],
    };
    const client = recordingClient(() => unfiltered);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const { data } = await fetchCourseLecturers(COURSE_ID);
    expect(data).toEqual([]);
    expect(warn).toHaveBeenCalledWith('Courses', expect.stringContaining('not supported'));
    // and it does not ask again on every refresh
    await fetchCourseLecturers(COURSE_ID);
    expect(client.calls).toHaveLength(1);
  });

  it('refuses a bad course id without a request', async () => {
    const client = recordingClient(() => LECTURERS_DOC);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchCourseLecturers('../x')).rejects.toMatchObject({ type: 'INVALID_ID' });
    expect(client.calls).toEqual([]);
  });
});

describe('withLecturerNames', () => {
  it('joins several lecturers with a comma', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(recordingClient(() => LECTURERS_DOC));
    const [course] = await withLecturerNames([{ id: COURSE_ID, title: 'Datenvisualisierung' }]);
    expect(course.lecturerName).toBe('Prof. Dr. Anna Example, Ben Sample');
  });

  it('a failing lecturer request leaves the name empty but never breaks the course', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { const e = new Error('HTTP 500'); e.response = { status: 500 }; throw e; } });
    const [course] = await withLecturerNames([{ id: COURSE_ID, title: 'Datenvisualisierung' }]);
    expect(course).toMatchObject({ id: COURSE_ID, title: 'Datenvisualisierung', lecturerName: '' });
  });

  it('cacheOnly never sends a request', async () => {
    await setCache(`lecturers_${COURSE_ID}`, ['Saved Name']);
    const client = recordingClient(() => LECTURERS_DOC);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const [course] = await withLecturerNames([{ id: COURSE_ID }], { cacheOnly: true });
    expect(course.lecturerName).toBe('Saved Name');
    expect(client.calls).toEqual([]);
  });
});

describe('fetchCourses and cold start show lecturer names', () => {
  const MEMBERSHIPS = {
    meta: { page: { total: 1 } },
    data: [{ type: 'course-memberships', id: 'm1', relationships: { course: { data: { type: 'courses', id: COURSE_ID } } } }],
    included: [{ type: 'courses', id: COURSE_ID, attributes: { title: 'Datenvisualisierung' } }],
  };

  it('fetchCourses fills lecturerName for every course in the store', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(recordingClient((p) => (p.includes('/memberships?filter') ? LECTURERS_DOC : MEMBERSHIPS)));
    const { data } = await fetchCourses('u1', true);
    expect(data[0].lecturerName).toBe('Prof. Dr. Anna Example, Ben Sample');
    expect(useStore.getState().courses[0].lecturerName).toBe('Prof. Dr. Anna Example, Ben Sample');
  });

  it('offline: names come from the saved list, with no lecturer requests', async () => {
    await setCache('courses', [{ id: COURSE_ID, title: 'Datenvisualisierung', startSemesterId: null, endSemesterId: null }]);
    await setCache(`lecturers_${COURSE_ID}`, ['Saved Name']);
    const client = { calls: [], async get(p) { this.calls.push(p); throw new TypeError('Network request failed'); } };
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const { data } = await fetchCourses('u1', true);
    expect(data[0].lecturerName).toBe('Saved Name');
    expect(client.calls.some((p) => p.includes('filter'))).toBe(false);
  });

  it('cold start (hydrateStoreFromCache) shows saved names right away', async () => {
    await setCache('courses', [{ id: COURSE_ID, title: 'Datenvisualisierung', startSemesterId: null, endSemesterId: null }]);
    await setCache(`lecturers_${COURSE_ID}`, ['Saved Name']);
    await hydrateStoreFromCache();
    expect(useStore.getState().courses[0].lecturerName).toBe('Saved Name');
  });
});
