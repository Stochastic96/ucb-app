
// Fix 13: bootstrap.js — cold start shows the saved calendar (one `events` key, written
// by the whole-calendar read), the offline banner survives the
// end of a bootstrap, and two bootstraps never run at the same time.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import * as profile from '../../services/profile';
import * as courses from '../../services/courses';
import * as news from '../../services/news';
import { bootstrapSessionData, hydrateStoreFromCache } from '../../services/bootstrap';
import { setCache } from '../../services/cache';
import useStore from '../../store/useStore';
 
const DAY = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
const USER = { id: 'user1234abcd', fullName: 'Erika Muster', firstName: 'Erika', lastName: 'Muster', username: 'abcd1234', email: '' };
 
const course = (id) => ({ id, title: id, color: '#123456', startSemesterId: null, endSemesterId: null });
const event = (id, courseId, start) => ({ id, courseId, courseTitle: courseId, title: courseId, start, end: start, room: '', building: '', buildingId: null });
const ids = (list) => list.map((x) => x.id);
const flush = () => new Promise((r) => setImmediate(r));
 
beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().clearUser();
});
afterEach(() => jest.restoreAllMocks());
 
describe('hydrateStoreFromCache (cold start, no network)', () => {
  it('shows the saved events of every course, sorted by start', async () => {
    await setCache('courses', [course('courseA'), course('courseB')]);
    await setCache('events', [event('a2', 'courseA', inDays(3)), event('a1', 'courseA', inDays(1)), event('b1', 'courseB', inDays(2))]);
 
    expect(await hydrateStoreFromCache()).toBe(true);
    expect(ids(useStore.getState().events)).toEqual(['a1', 'b1', 'a2']);
  });
 
  it('applies the same "active courses" rule as the bootstrap', async () => {
    await setCache('courses', [course('active'), course('noEvents'), course('oldEvents')]);
    await setCache('events', [event('e1', 'active', inDays(1)), event('e2', 'oldEvents', inDays(-90))]);
 
    await hydrateStoreFromCache();
    expect(ids(useStore.getState().courses)).toEqual(['active']);
    expect(ids(useStore.getState().events)).toEqual(['e1']);
  });
 
  it('no saved events at all: keeps every course (same as before)', async () => {
    await setCache('courses', [course('courseA'), course('courseB')]);
    await hydrateStoreFromCache();
    expect(ids(useStore.getState().courses)).toEqual(['courseA', 'courseB']);
    expect(useStore.getState().events).toEqual([]);
  });
 
  it('never builds a storage key from an unsafe course id', async () => {
    const read = jest.spyOn(AsyncStorage, 'getItem');
    await setCache('courses', [course('courseA'), course('../evil')]);
    await hydrateStoreFromCache();
    expect(read.mock.calls.some(([key]) => key.includes('evil'))).toBe(false);
  });
});
 
describe('bootstrapSessionData: offline banner', () => {
  async function everythingSavedAndFresh() {
    await setCache('profile', USER);
    await setCache('semesters', []);
    await setCache('courses', [course('courseA')]);
    await setCache('lecturers_courseA', []);
    await setCache('events', [event('e1', 'courseA', inDays(1))]);
  }
 
  it('offline: the banner is still on after the bootstrap finished', async () => {
    await everythingSavedAndFresh();
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw new TypeError('Network request failed'); } });
 
    await bootstrapSessionData();
    expect(useStore.getState().isOffline).toBe(true);
    expect(useStore.getState().dataReady).toBe(true);
    expect(ids(useStore.getState().events)).toEqual(['e1']);
  });
 
  it('online: a banner left over from before is switched off', async () => {
    await everythingSavedAndFresh();
    useStore.getState().setOffline(true);
    const emptyList = { data: { meta: { page: { total: 0 } }, links: {}, data: [] } };
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => emptyList });
 
    await bootstrapSessionData();
    expect(useStore.getState().isOffline).toBe(false);
  });
});
 
describe('bootstrapSessionData: one run at a time', () => {
  it('a forced refresh queued behind a running bootstrap is not run twice in parallel', async () => {
    const gates = [];
    const profileCall = jest.spyOn(profile, 'fetchProfile').mockImplementation(
      () => new Promise((resolve) => gates.push(() => resolve({ data: USER }))),
    );
    jest.spyOn(courses, 'fetchCourses').mockResolvedValue({ data: [] });
    jest.spyOn(news, 'fetchNews').mockResolvedValue([]);
 
    const first = bootstrapSessionData();          // run 1 starts, waits in fetchProfile
    const forced = bootstrapSessionData(true);     // queued behind run 1
    await flush();
    expect(profileCall).toHaveBeenCalledTimes(1);
 
    gates[0]();                                    // let run 1 finish
    await first;
    await flush();                                 // run 2 (the forced one) starts
    expect(profileCall).toHaveBeenCalledTimes(2);
 
    const third = bootstrapSessionData();          // e.g. a screen opening right now
    await flush();
    expect(profileCall).toHaveBeenCalledTimes(2);  // shares run 2, no third parallel run
    expect(third).toBe(forced);
 
    gates[1]();
    await forced;
  });
});
 

describe('refresh on resume', () => {
  const { shouldRefreshOnResume, RESUME_REFRESH_MIN_MS } = require('../../services/bootstrap');
  const now = Date.parse('2026-12-06T12:00:00Z');
  const state = (over = {}) => ({ isLoggedIn: true, dataReady: true, lastSyncAt: new Date(now - RESUME_REFRESH_MIN_MS), ...over });

  it('refreshes once the last sync is at least 15 minutes old', () => {
    expect(shouldRefreshOnResume(state(), now)).toBe(true);
  });

  it('skips a recent sync, a logged-out user and a cold start that has not loaded yet', () => {
    expect(shouldRefreshOnResume(state({ lastSyncAt: new Date(now - 60_000) }), now)).toBe(false);
    expect(shouldRefreshOnResume(state({ isLoggedIn: false }), now)).toBe(false);
    expect(shouldRefreshOnResume(state({ dataReady: false }), now)).toBe(false);
  });

  it('refreshes when data came only from the saved cache (never synced this session)', () => {
    expect(shouldRefreshOnResume(state({ lastSyncAt: null }), now)).toBe(true);
  });
});
