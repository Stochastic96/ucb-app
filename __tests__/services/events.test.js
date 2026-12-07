// Fix 10: events.js loads every page, validates the reply, follows the shared
// staleOrThrow rule, skips forbidden courses and never hides a bad login.
// Response shape modelled on a real /courses/{id}/events reply (34 events,
// 30 per page, links.last wrong) — all ids, titles and rooms are invented.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import * as logger from '../../services/logger';
import { fetchAllEvents } from '../../services/events';
import { setCache, getStaleCacheData } from '../../services/cache';
import useStore from '../../store/useStore';

const COURSE_A = { id: 'courseAaaa1111', title: 'Course A', color: '#111111', lecturerName: '' };
const COURSE_B = { id: 'courseBbbb2222', title: 'Course B', color: '#222222', lecturerName: '' };

function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, data: null };
  return err;
}
const offline = () => new TypeError('Network request failed');
const HTML = { data: { raw: '<html>Wi-Fi login</html>' } };

function rawEvent(courseId, i) {
  const day = String(1 + (i % 28)).padStart(2, '0');
  return {
    type: 'course-events',
    id: `${courseId}ev${i}`,
    attributes: {
      title: 'Lecture: Test Course',
      description: '',
      start: `2026-11-${day}T09:00:00+01:00`,
      end: `2026-11-${day}T10:30:00+01:00`,
      categories: 'Vorlesung',
      location: 'Room 1',
      'is-cancelled': false,
    },
    relationships: { owner: { data: { type: 'courses', id: courseId } } },
  };
}

// Serves `count` events per course, 30 per page, like Stud.IP. links.last is
// deliberately wrong (always offset 0), exactly as in the real reply.
function pagedClient(counts, overrides = {}) {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      const courseId = path.split('/')[2];
      if (overrides[courseId]) return overrides[courseId]();
      const total = counts[courseId] ?? 0;
      const offset = Number(/page%5Boffset%5D=(\d+)/.exec(path)?.[1] ?? 0);
      const limit = Number(/page%5Blimit%5D=(\d+)/.exec(path)?.[1] ?? 30);
      const data = [];
      for (let i = offset; i < Math.min(offset + limit, total); i += 1) data.push(rawEvent(courseId, i));
      return {
        data: {
          meta: { page: { offset, limit, total } },
          links: { last: `/courses/${courseId}/events?page%5Boffset%5D=0&page%5Blimit%5D=30` },
          data,
        },
      };
    },
  };
}

const SAVED_A = [{ id: 'savedEvent1', courseId: COURSE_A.id, start: '2026-11-02T09:00:00+01:00' }];

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setEvents([]);
  useStore.getState().setOffline(false);
});
afterEach(() => jest.restoreAllMocks());

describe('fetchAllEvents: pagination', () => {
  it('loads all 34 events over two pages instead of stopping at 30', async () => {
    const client = pagedClient({ [COURSE_A.id]: 34 });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const events = await fetchAllEvents([COURSE_A], true);
    expect(events).toHaveLength(34);
    expect(client.calls).toEqual([
      `/courses/${COURSE_A.id}/events?page%5Boffset%5D=0&page%5Blimit%5D=30`,
      `/courses/${COURSE_A.id}/events?page%5Boffset%5D=30&page%5Blimit%5D=30`,
    ]);
  });

  it('caches the complete list under events_<courseId>', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(pagedClient({ [COURSE_A.id]: 34 }));
    await fetchAllEvents([COURSE_A], true);
    expect((await getStaleCacheData(`events_${COURSE_A.id}`)).data).toHaveLength(34);
  });

  it('sorts the events of all courses by start time', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(pagedClient({ [COURSE_A.id]: 3, [COURSE_B.id]: 3 }));
    const events = await fetchAllEvents([COURSE_A, COURSE_B], true);
    const starts = events.map((e) => Date.parse(e.start));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });
});

describe('fetchAllEvents: invalid replies never overwrite saved events', () => {
  it('HTML reply → saved events are returned and the cache is untouched', async () => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => HTML });
    const events = await fetchAllEvents([COURSE_A], true);
    expect(events.map((e) => e.id)).toEqual(['savedEvent1']);
    expect((await getStaleCacheData(`events_${COURSE_A.id}`)).data).toEqual(SAVED_A);
  });

  it('HTML reply and nothing saved → that course is skipped, the others still load', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(
      pagedClient({ [COURSE_B.id]: 2 }, { [COURSE_A.id]: async () => HTML })
    );
    const events = await fetchAllEvents([COURSE_A, COURSE_B], true);
    expect(events.map((e) => e.courseId)).toEqual([COURSE_B.id, COURSE_B.id]);
  });

  it('drops events without a safe id', async () => {
    const reply = { data: { meta: { page: { total: 3 } }, data: [
      rawEvent(COURSE_A.id, 1),
      { ...rawEvent(COURSE_A.id, 2), id: '../bad' },
      { ...rawEvent(COURSE_A.id, 3), id: undefined },
    ] } };
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => reply });
    const events = await fetchAllEvents([COURSE_A], true);
    expect(events.map((e) => e.id)).toEqual([`${COURSE_A.id}ev1`]);
  });
});

describe('fetchAllEvents: shared error rule (staleOrThrow)', () => {
  it.each([[500, 'SERVER_DOWN'], [429, 'RATE_LIMITED']])('HTTP %i → saved events', async (status) => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw httpError(status); } });
    expect((await fetchAllEvents([COURSE_A], true)).map((e) => e.id)).toEqual(['savedEvent1']);
    expect(useStore.getState().isOffline).toBe(false);
  });

  it('offline → saved events and the offline flag is set', async () => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw offline(); } });
    expect((await fetchAllEvents([COURSE_A], true)).map((e) => e.id)).toEqual(['savedEvent1']);
    expect(useStore.getState().isOffline).toBe(true);
  });

  it('every course failed and nothing saved → the error is reported, not an empty timetable', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw httpError(500); } });
    await expect(fetchAllEvents([COURSE_A, COURSE_B], true)).rejects.toMatchObject({ type: 'SERVER_DOWN' });
  });

  it('logs failures with type and message only — no ids, no paths', async () => {
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getApiClient').mockResolvedValue(
      pagedClient({ [COURSE_B.id]: 1 }, { [COURSE_A.id]: async () => { throw httpError(500); } })
    );
    await fetchAllEvents([COURSE_A, COURSE_B], true);
    expect(warn).toHaveBeenCalledWith('Events', 'fetchEventsForCourse failed', expect.objectContaining({ type: 'SERVER_DOWN' }));
    expect(warn).toHaveBeenCalledWith('Events', 'Some courses were skipped', { skipped: 1, types: ['SERVER_DOWN'] });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(COURSE_A.id);
    expect(logged).not.toContain('/courses/');
  });
});

describe('fetchAllEvents: login problems are never hidden', () => {
  it('401 → AUTH_FAILED even when events are saved', async () => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw httpError(401); } });
    await expect(fetchAllEvents([COURSE_A], true)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
  });

  it('401 → no further courses are requested (no hammering with a bad password)', async () => {
    const courses = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id) => ({ ...COURSE_A, id }));
    const calls = [];
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get(p) { calls.push(p); throw httpError(401); } });
    await expect(fetchAllEvents(courses, true)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
    // 3 run in parallel; once the first 401 is back nobody starts c4–c6
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(calls.some((p) => /\/courses\/c[456]\//.test(p))).toBe(false);
  });

  it('no stored credentials → NO_CREDENTIALS', async () => {
    const err = new Error('No stored Stud.IP credentials');
    err.code = 'NO_CREDENTIALS';
    jest.spyOn(api, 'getApiClient').mockRejectedValue(err);
    // classified, so bootstrap reports NO_CREDENTIALS instead of UNKNOWN
    await expect(fetchAllEvents([COURSE_A], true)).rejects.toMatchObject({ type: 'NO_CREDENTIALS' });
  });
});

describe('fetchAllEvents: 403 on one course only skips that course', () => {
  it('returns the other courses and does not throw', async () => {
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getApiClient').mockResolvedValue(
      pagedClient({ [COURSE_B.id]: 2 }, { [COURSE_A.id]: async () => { throw httpError(403); } })
    );
    const events = await fetchAllEvents([COURSE_A, COURSE_B], true);
    expect(events.map((e) => e.courseId)).toEqual([COURSE_B.id, COURSE_B.id]);
    expect(warn).toHaveBeenCalledWith('Events', expect.stringContaining('skipping'));
  });

  it('does not touch saved events of the forbidden course', async () => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw httpError(403); } });
    expect(await fetchAllEvents([COURSE_A], true)).toEqual([]);
    expect((await getStaleCacheData(`events_${COURSE_A.id}`)).data).toEqual(SAVED_A);
  });
});

describe('fetchAllEvents: ids and cache', () => {
  it('sends no request for a course with an unsafe id and still loads the rest', async () => {
    const client = pagedClient({ [COURSE_B.id]: 1 });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const events = await fetchAllEvents([{ ...COURSE_A, id: '../x?y' }, COURSE_B], true);
    expect(events).toHaveLength(1);
    expect(client.calls.every((p) => p.startsWith(`/courses/${COURSE_B.id}/events?`))).toBe(true);
  });

  it('uses fresh saved events without a request', async () => {
    await setCache(`events_${COURSE_A.id}`, SAVED_A);
    const client = pagedClient({ [COURSE_A.id]: 5 });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    expect((await fetchAllEvents([COURSE_A])).map((e) => e.id)).toEqual(['savedEvent1']);
    expect(client.calls).toHaveLength(0);
  });

  it('ignores a saved entry that is not a list and loads again', async () => {
    await setCache(`events_${COURSE_A.id}`, { not: 'a list' });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(pagedClient({ [COURSE_A.id]: 2 }));
    expect(await fetchAllEvents([COURSE_A])).toHaveLength(2);
  });

  it('does not write the store (bootstrap sets the trimmed list)', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(pagedClient({ [COURSE_A.id]: 2 }));
    await fetchAllEvents([COURSE_A], true);
    expect(useStore.getState().events).toEqual([]);
  });

  it('saves the per-course result under the events key the cold start reads', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(pagedClient({ [COURSE_A.id]: 2, [COURSE_B.id]: 1 }));
    const events = await fetchAllEvents([COURSE_A, COURSE_B], true);
    expect((await getStaleCacheData('events')).data).toEqual(events);
  });

  it('returns [] for no courses without creating a client', async () => {
    const spy = jest.spyOn(api, 'getApiClient');
    expect(await fetchAllEvents([], true)).toEqual([]);
    expect(await fetchAllEvents(null, true)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('staleOrThrow (shared, services/api.js)', () => {
  it('logs under the module name it is given', async () => {
    const warn = jest.spyOn(logger, 'warn');
    await expect(api.staleOrThrow(httpError(401), 'x', 'someAction', 'Events')).rejects.toMatchObject({ type: 'AUTH_FAILED' });
    expect(warn).toHaveBeenCalledWith('Events', 'someAction failed', expect.objectContaining({ type: 'AUTH_FAILED' }));
  });

  it('never returns saved data for AUTH_FAILED, INVALID_ID or UNKNOWN', async () => {
    await setCache('k', ['saved']);
    for (const err of [httpError(401), Object.assign(new Error('x'), { code: 'INVALID_ID' }), new Error('boom')]) {
      await expect(api.staleOrThrow(err, 'k', 'a', 'Events')).rejects.toHaveProperty('type');
    }
  });
});
