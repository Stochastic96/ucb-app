// Fix 2b: courses are filtered by the current semester and get a semester name.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { selectCurrentCourses, fetchCourses } from '../../services/courses';
import { hydrateStoreFromCache } from '../../services/bootstrap';
import { setCache } from '../../services/cache';
import useStore from '../../store/useStore';

const ms = (iso) => Date.parse(iso);
const NOW = ms('2026-10-17T12:00:00+02:00');

// Same shape fetchSemesters() returns (already converted to milliseconds).
const SEMESTERS = [
  { id: 'ws25', title: 'WS 2025/26', start: ms('2025-09-01T00:00:00+02:00'), end: ms('2026-02-28T23:59:59+01:00'), isCurrent: false },
  { id: 'ss26', title: 'SS 2026', start: ms('2026-03-01T00:00:00+01:00'), end: ms('2026-08-31T23:59:59+02:00'), isCurrent: false },
  { id: 'ws26', title: 'WS 2026/27', start: ms('2026-09-01T00:00:00+02:00'), end: ms('2027-02-28T23:59:59+01:00'), isCurrent: true },
  { id: 'ss27', title: 'SS 2027', start: ms('2027-03-01T00:00:00+01:00'), end: ms('2027-08-31T23:59:59+02:00'), isCurrent: false },
];

const course = (id, startSemesterId, endSemesterId = startSemesterId) => ({ id, title: id, semester: '', startSemesterId, endSemesterId });
const ids = (list) => list.map((c) => c.id);

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setCourses([]);
  useStore.getState().setCurrentSemester(null);
});
afterEach(() => jest.restoreAllMocks());

describe('selectCurrentCourses', () => {
  it('keeps only courses running in the current semester and adds the semester name', () => {
    const { current, courses } = selectCurrentCourses(
      [course('now', 'ws26'), course('old', 'ws25'), course('lastSummer', 'ss26')],
      SEMESTERS, NOW,
    );
    expect(current.id).toBe('ws26');
    expect(ids(courses)).toEqual(['now']);
    expect(courses[0].semester).toBe('WS 2026/27');
  });

  it('keeps a course that started earlier and is still running', () => {
    const { courses } = selectCurrentCourses([course('twoSemesters', 'ss26', 'ws26')], SEMESTERS, NOW);
    expect(ids(courses)).toEqual(['twoSemesters']);
  });

  it('keeps a course with no end semester (runs indefinitely)', () => {
    const { courses } = selectCurrentCourses([course('forever', 'ws25', null)], SEMESTERS, NOW);
    expect(ids(courses)).toEqual(['forever']);
  });

  it('hides a course that only starts next semester', () => {
    const { courses } = selectCurrentCourses([course('next', 'ss27')], SEMESTERS, NOW);
    expect(courses).toEqual([]);
  });

  it('keeps a course whose semester it cannot judge (never hide by accident)', () => {
    const { courses } = selectCurrentCourses([course('unknownSem', 'nope'), course('noIds', null, null)], SEMESTERS, NOW);
    expect(ids(courses)).toEqual(['unknownSem', 'noIds']);
  });

  it('shows everything when no semester list is available', () => {
    const { current, courses } = selectCurrentCourses([course('a', 'ws26'), course('b', 'ws25')], [], NOW);
    expect(current).toBeNull();
    expect(ids(courses)).toEqual(['a', 'b']);
  });

  it('no longer cuts the list at 10 (the original bug)', () => {
    const fourteen = Array.from({ length: 14 }, (_, i) => course(`c${i}`, 'ws26'));
    expect(selectCurrentCourses(fourteen, SEMESTERS, NOW).courses).toHaveLength(14);
  });

  it('survives bad input', () => {
    expect(selectCurrentCourses(undefined, undefined, NOW)).toEqual({ current: null, courses: [] });
  });
});

describe('fetchCourses uses the semester filter', () => {
  it('stores only current courses, with names, and the current semester', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    await setCache('semesters', SEMESTERS);
    const doc = {
      meta: { page: { total: 2 } },
      data: [
        { type: 'course-memberships', id: 'm1', relationships: { course: { data: { type: 'courses', id: 'c-now' } } } },
        { type: 'course-memberships', id: 'm2', relationships: { course: { data: { type: 'courses', id: 'c-old' } } } },
      ],
      included: [
        { type: 'courses', id: 'c-now', attributes: { title: 'Datenvisualisierung' },
          relationships: { 'start-semester': { data: { type: 'semesters', id: 'ws26' } }, 'end-semester': { data: { type: 'semesters', id: 'ws26' } } } },
        { type: 'courses', id: 'c-old', attributes: { title: 'Natural Language Processing' },
          relationships: { 'start-semester': { data: { type: 'semesters', id: 'ws25' } }, 'end-semester': { data: { type: 'semesters', id: 'ws25' } } } },
      ],
    };
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => ({ data: doc }) });

    const { data } = await fetchCourses('u1', true);

    expect(ids(data)).toEqual(['c-now']);
    expect(data[0].semester).toBe('WS 2026/27');
    expect(ids(useStore.getState().courses)).toEqual(['c-now']);
    expect(useStore.getState().currentSemester.id).toBe('ws26');
  });
});

describe('hydrateStoreFromCache', () => {
  it('filters cached courses by the cached semester list on cold start', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    await setCache('semesters', SEMESTERS);
    await setCache('courses', [course('now', 'ws26'), course('old', 'ws25')]);

    await hydrateStoreFromCache();

    expect(ids(useStore.getState().courses)).toEqual(['now']);
    expect(useStore.getState().currentSemester.id).toBe('ws26');
  });
});
