// Fix 4: ids are checked before they go into a URL or a cache key.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { isStudipId, studipId, classifyError } from '../../services/api';
import { fetchCourses, fetchCourseDetail, fetchCourseFiles, fetchCourseAnnouncements } from '../../services/courses';
import { setCache } from '../../services/cache';

// Non-empty so fetchSemesters serves it from cache without a request, but undatable
// and not current, so pickCurrentSemester() returns null and no course is filtered.
const NO_FILTER_SEMESTERS = [{ id: 'sem-test', title: '', start: null, end: null, isCurrent: false }];

const REAL_COURSE_ID = '188ff2b774debf1686e0b6977d67d018'; // shape of a real Stud.IP id

function recordingClient(answer = () => ({ meta: { page: { total: 0 } }, data: [] })) {
  const calls = [];
  return { calls, async get(path) { calls.push(path); return { data: answer(path) }; } };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setCache('semesters', NO_FILTER_SEMESTERS);
});
afterEach(() => jest.restoreAllMocks());

describe('isStudipId / studipId', () => {
  it('accepts real Stud.IP ids and simple test ids', () => {
    expect(isStudipId(REAL_COURSE_ID)).toBe(true);
    expect(isStudipId('u1')).toBe(true);
    expect(studipId(REAL_COURSE_ID)).toBe(REAL_COURSE_ID);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 123],
    ['an empty string', ''],
    ['path traversal', '../users/me'],
    ['a slash', 'abc/def'],
    ['a query string', 'abc?include=secret'],
    ['a fragment', 'abc#x'],
    ['an encoded slash', 'abc%2Fdef'],
    ['a space', 'abc def'],
    ['something absurdly long', 'a'.repeat(200)],
  ])('rejects %s', (_label, value) => {
    expect(isStudipId(value)).toBe(false);
    expect(() => studipId(value)).toThrow('Invalid Stud.IP id');
  });

  it('throws an error that is already classified', () => {
    let err;
    try { studipId('../x'); } catch (e) { err = e; }
    expect(err.type).toBe('INVALID_ID');
    expect(classifyError(err)).toEqual({ type: 'INVALID_ID', message: 'This item could not be found.' });
  });
});

describe('course detail functions refuse bad ids before doing anything', () => {
  it.each([
    ['fetchCourseDetail', fetchCourseDetail, 'course_'],
    ['fetchCourseFiles', fetchCourseFiles, 'files_'],
    ['fetchCourseAnnouncements', fetchCourseAnnouncements, 'announce_'],
  ])('%s(undefined) sends no request and ignores a junk cache entry', async (_name, fn, prefix) => {
    await setCache(`${prefix}undefined`, 'junk that was cached by the old code');
    const client = recordingClient();
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fn(undefined)).rejects.toMatchObject({ type: 'INVALID_ID' });
    expect(client.calls).toEqual([]);
  });

  it('a real id still works', async () => {
    const client = recordingClient(() => ({ data: { type: 'courses', id: REAL_COURSE_ID, attributes: {} } }));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const { data } = await fetchCourseDetail(REAL_COURSE_ID);
    expect(data.id).toBe(REAL_COURSE_ID);
    expect(client.calls).toEqual([`/courses/${REAL_COURSE_ID}`]);
  });
});

describe('fetchCourses', () => {
  it('refuses a bad user id without sending a request', async () => {
    const client = recordingClient();
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchCourses('../users/me', true)).rejects.toMatchObject({ type: 'INVALID_ID' });
    expect(client.calls).toEqual([]);
  });

  it('drops courses whose id is unsafe', async () => {
    const membership = (courseId) => ({
      type: 'course-memberships', id: `m-${courseId}`,
      relationships: { course: { data: { type: 'courses', id: courseId } } },
    });
    const doc = {
      meta: { page: { total: 2 } },
      data: [membership(REAL_COURSE_ID), membership('../evil')],
      included: [
        { type: 'courses', id: REAL_COURSE_ID, attributes: { title: 'Good' } },
        { type: 'courses', id: '../evil', attributes: { title: 'Unsafe' } },
      ],
    };
    jest.spyOn(api, 'getApiClient').mockResolvedValue(recordingClient(() => doc));
    const { data } = await fetchCourses('u1', true);
    expect(data.map((c) => c.id)).toEqual([REAL_COURSE_ID]);
  });

  it('drops fallback courses with unsafe ids', async () => {
    const client = {
      calls: [],
      async get(path) {
        this.calls.push(path);
        if (path.includes('course-memberships')) {
          const err = new Error('HTTP 404'); err.response = { status: 404 }; throw err;
        }
        return { data: { meta: { page: { total: 3 } }, data: [
          { type: 'courses', id: REAL_COURSE_ID, attributes: { title: 'Good' } },
          { type: 'courses', id: '../evil', attributes: { title: 'Unsafe' } },
          { type: 'courses', attributes: { title: 'No id' } },
        ] } };
      },
    };
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const { data } = await fetchCourses('u1', true);
    expect(data.map((c) => c.id)).toEqual([REAL_COURSE_ID]);
  });
});
