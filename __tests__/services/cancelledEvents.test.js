
// Fix 14: Stud.IP marks cancelled lecture dates with "is-cancelled": true.
// events.js keeps the flag, bootstrap never shows cancelled dates and does not count them as "active".
// Reply shape modelled on a real /courses/{id}/events reply — ids invented.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { fetchAllEvents } from '../../services/events';
import { hydrateStoreFromCache } from '../../services/bootstrap';
import { setCache } from '../../services/cache';
import useStore from '../../store/useStore';
 
const DAY = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
const ids = (list) => list.map((x) => x.id);
 
function rawEvent(id, start, cancelled) {
  return {
    type: 'course-events',
    id,
    attributes: {
      title: 'Lecture: Grundlagen der Medienkommunikation | GRUMEKO',
      description: '',
      start,
      end: start,
      type: cancelled ? 1 : 7,
      categories: cancelled ? 'Sitzung' : 'Vorlesung',
      location: '',
      'is-cancelled': cancelled,
      recurrence: 'Thu. 09:00 - 10:30',
    },
  };
}
 
const course = (id) => ({ id, title: id, color: '#123456', startSemesterId: null, endSemesterId: null });
const saved = (id, courseId, start, isCancelled) => ({ id, courseId, title: courseId, start, end: start, isCancelled });
 
beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().clearUser();
});
afterEach(() => jest.restoreAllMocks());
 
it('events.js keeps the is-cancelled flag as isCancelled (true/false only)', async () => {
  const reply = { data: { meta: { page: { total: 3 } }, links: {}, data: [
    rawEvent('held1', inDays(1), false),
    rawEvent('xmas1', inDays(2), true),
    { ...rawEvent('odd1', inDays(3), false), attributes: { start: inDays(3), 'is-cancelled': 'yes' } },
  ] } };
  jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => reply });
 
  const events = await fetchAllEvents([course('courseA')], true);
  const flags = Object.fromEntries(events.map((e) => [e.id, e.isCancelled]));
  expect(flags).toEqual({ held1: false, xmas1: true, odd1: false });
});
 
it('cold start: cancelled dates are not shown', async () => {
  await setCache('courses', [course('courseA')]);
  await setCache('events', [
    saved('held1', 'courseA', inDays(1), false),
    saved('xmas1', 'courseA', inDays(2), true),
  ]);
  await hydrateStoreFromCache();
  expect(ids(useStore.getState().events)).toEqual(['held1']);
});
 
it('a course whose only dates in the window are cancelled does not count as active', async () => {
  await setCache('courses', [course('running'), course('allCancelled')]);
  await setCache('events', [saved('r1', 'running', inDays(1), false), saved('c1', 'allCancelled', inDays(1), true)]);
  await hydrateStoreFromCache();
  expect(ids(useStore.getState().courses)).toEqual(['running']);
});
 
it('events saved before this fix (no flag) are still shown', async () => {
  await setCache('courses', [course('courseA')]);
  await setCache('events', [{ id: 'old1', courseId: 'courseA', start: inDays(1), end: inDays(1) }]);
  await hydrateStoreFromCache();
  expect(ids(useStore.getState().events)).toEqual(['old1']);
});
 
