// Fix 3: errors are not swallowed, and saved data is shown whenever that is the right answer.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import * as logger from '../../services/logger';
import { fetchCourses, fetchCourseFiles, fetchSemesters } from '../../services/courses';
import { setCache } from '../../services/cache';
import useStore from '../../store/useStore';

// Non-empty so fetchSemesters serves it from cache without a request, but undatable
// and not current, so pickCurrentSemester() returns null and no course is filtered.
const NO_FILTER_SEMESTERS = [{ id: 'sem-test', title: '', start: null, end: null, isCurrent: false }];

// Same error shapes requestJson() in services/api.js produces.
function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, data: null };
  return err;
}
const offline = () => new TypeError('Network request failed');

// A client that fails every request with the given error, and counts calls.
function failingClient(makeError) {
  const calls = [];
  return { calls, async get(path) { calls.push(path); throw makeError(); } };
}

const SAVED = [{ id: 'saved1', title: 'Saved course', startSemesterId: null, endSemesterId: null }];

beforeEach(async () => {
  await AsyncStorage.clear();
  await setCache('semesters', NO_FILTER_SEMESTERS); // no semester filter in these tests
  useStore.getState().setCourses([]);
  useStore.getState().setOffline(false);
});
afterEach(() => jest.restoreAllMocks());

describe('fetchCourses: no more swallowed errors', () => {
  it('does not send a second request after 401, and reports AUTH_FAILED', async () => {
    const client = failingClient(() => httpError(401));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchCourses('u1', true)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
    expect(client.calls).toHaveLength(1);
  });

  it('does not send a second request after 429', async () => {
    const client = failingClient(() => httpError(429));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchCourses('u1', true)).rejects.toMatchObject({ type: 'RATE_LIMITED' });
    expect(client.calls).toHaveLength(1);
  });

  it('uses the fallback endpoint only when memberships returns 404', async () => {
    const calls = [];
    const client = {
      async get(path) {
        calls.push(path);
        if (path.includes('course-memberships')) throw httpError(404);
        return { data: { meta: { page: { total: 1 } }, data: [{ type: 'courses', id: 'c1', attributes: { title: 'Fallback' } }] } };
      },
    };
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const { data } = await fetchCourses('u1', true);
    expect(calls[1]).toMatch(/^\/users\/u1\/courses\?/);
    expect(data.map((c) => c.id)).toEqual(['c1']);
  });
});

describe('fetchCourses: saved data instead of an error', () => {
  it.each([
    ['SERVER_DOWN', () => httpError(503)],
    ['RATE_LIMITED', () => httpError(429)],
    ['INVALID_RESPONSE', () => Object.assign(new Error('x'), { code: 'INVALID_RESPONSE' })],
  ])('serves saved courses on %s without claiming to be offline', async (_type, makeError) => {
    await setCache('courses', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(makeError));
    const result = await fetchCourses('u1', true);
    expect(result.isStale).toBe(true);
    expect(result.data.map((c) => c.id)).toEqual(['saved1']);
    expect(useStore.getState().courses.map((c) => c.id)).toEqual(['saved1']);
    expect(useStore.getState().isOffline).toBe(false);
  });

  it('serves saved courses and sets offline on NO_INTERNET', async () => {
    await setCache('courses', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(offline));
    const result = await fetchCourses('u1', true);
    expect(result.data.map((c) => c.id)).toEqual(['saved1']);
    expect(useStore.getState().isOffline).toBe(true);
  });

  it('never serves saved data after AUTH_FAILED', async () => {
    await setCache('courses', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(() => httpError(401)));
    await expect(fetchCourses('u1', true)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
  });

  it('still throws when there is nothing saved', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(() => httpError(503)));
    await expect(fetchCourses('u1', true)).rejects.toMatchObject({ type: 'SERVER_DOWN' });
  });
});

describe('course detail functions share the same rules', () => {
  it('fetchCourseFiles serves saved files when Stud.IP is down', async () => {
    await setCache('files_c1', [{ id: 'f1', name: 'saved.pdf' }]);
    // make the fresh cache look expired so the network is tried
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 13 * 60 * 60 * 1000);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(() => httpError(500)));
    const result = await fetchCourseFiles('c1');
    expect(result.isStale).toBe(true);
    expect(result.data[0].name).toBe('saved.pdf');
  });
});

describe('failures are logged, not hidden', () => {
  it('fetchSemesters logs why it fell back', async () => {
    await AsyncStorage.clear();
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(() => httpError(500)));
    expect(await fetchSemesters(true)).toEqual([]);
    expect(warn).toHaveBeenCalledWith('Courses', 'fetchSemesters failed, using saved list', expect.objectContaining({ type: 'SERVER_DOWN' }));
  });

  it('a programming error inside fetchSemesters is logged with its message', async () => {
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getAllPages').mockImplementation(() => { throw new TypeError('raw.filer is not a function'); });
    jest.spyOn(api, 'getApiClient').mockResolvedValue({});
    await fetchSemesters(true);
    expect(warn).toHaveBeenCalledWith('Courses', expect.any(String), expect.objectContaining({ type: 'UNKNOWN', message: 'raw.filer is not a function' }));
  });

  it('fetchCourses logs the error type', async () => {
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getApiClient').mockResolvedValue(failingClient(() => httpError(503)));
    await expect(fetchCourses('u1', true)).rejects.toBeTruthy();
    expect(warn).toHaveBeenCalledWith('Courses', 'fetchCourses failed', expect.objectContaining({ type: 'SERVER_DOWN' }));
  });
});
