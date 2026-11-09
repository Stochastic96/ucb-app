// Fix 2a: semesters are loaded completely and the current one is picked by date.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { fetchSemesters, pickCurrentSemester, fetchCurrentSemester, fetchCourses } from '../../services/courses';
import useStore from '../../store/useStore';

const ms = (iso) => Date.parse(iso);

function semester(id, title, start, end, isCurrent = false) {
  return { type: 'semesters', id, attributes: { title, start, end, 'is-current': isCurrent } };
}

// Page 1 ends with an old semester, page 2 holds the current one — like the real /semesters.
const PAGE_1 = {
  meta: { page: { offset: 0, limit: 30, total: 3 } },
  data: [
    semester('ss26', 'SS 2026', '2026-03-01T00:00:00+01:00', '2026-08-31T23:59:59+02:00'),
    semester('ws25', 'WS 2025/26', '2025-09-01T00:00:00+02:00', '2026-02-28T23:59:59+01:00'),
  ],
};
const PAGE_2 = {
  meta: { page: { offset: 2, limit: 30, total: 3 } },
  data: [semester('ws26', 'WS 2026/27', '2026-09-01T00:00:00+02:00', '2027-02-28T23:59:59+01:00', true)],
};

function semestersClient() {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      return { data: path.includes('offset%5D=0') ? PAGE_1 : PAGE_2 };
    },
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setCurrentSemester(null);
});
afterEach(() => jest.restoreAllMocks());

describe('pickCurrentSemester', () => {
  const list = [
    { id: 'ss26', start: ms('2026-03-01T00:00:00+01:00'), end: ms('2026-08-31T00:00:00+02:00'), isCurrent: false },
    { id: 'ws26', start: ms('2026-09-01T00:00:00+02:00'), end: ms('2027-02-28T23:59:59+01:00'), isCurrent: false },
  ];

  it('picks the semester whose start/end contains now', () => {
    expect(pickCurrentSemester(list, ms('2026-10-17T12:00:00+02:00')).id).toBe('ws26');
  });

  it('uses the latest started semester when now falls in a gap', () => {
    // SS 2012 in the real data ends at 00:00 on Aug 31, leaving the rest of that day uncovered.
    expect(pickCurrentSemester(list, ms('2026-08-31T15:00:00+02:00')).id).toBe('ss26');
  });

  it('falls back to is-current when dates are missing', () => {
    const undated = [{ id: 'a', start: null, end: null, isCurrent: false }, { id: 'b', start: null, end: null, isCurrent: true }];
    expect(pickCurrentSemester(undated).id).toBe('b');
  });

  it('returns null when nothing fits', () => {
    expect(pickCurrentSemester([])).toBeNull();
  });
});

describe('fetchSemesters', () => {
  it('loads all pages and converts ISO dates to milliseconds', async () => {
    const client = semestersClient();
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const semesters = await fetchSemesters(true);
    expect(client.calls).toHaveLength(2);
    expect(semesters.map((s) => s.id)).toEqual(['ss26', 'ws25', 'ws26']);
    expect(semesters[2]).toEqual({
      id: 'ws26', title: 'WS 2026/27',
      start: ms('2026-09-01T00:00:00+02:00'), end: ms('2027-02-28T23:59:59+01:00'), isCurrent: true,
    });
  });

  it('serves the cache instead of calling Stud.IP again', async () => {
    const client = semestersClient();
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await fetchSemesters(true);
    await fetchSemesters();
    expect(client.calls).toHaveLength(2); // only the first call hit the network
  });

  it('returns stale data, or [], when Stud.IP fails', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => ({ data: { raw: '<html>' } }) });
    expect(await fetchSemesters(true)).toEqual([]);
  });
});

describe('fetchCurrentSemester', () => {
  it('stores the current semester (found on page 2)', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(ms('2026-10-17T12:00:00+02:00'));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(semestersClient());
    const current = await fetchCurrentSemester(true);
    expect(current.title).toBe('WS 2026/27');
    expect(useStore.getState().currentSemester.id).toBe('ws26');
  });
});

describe('mapCourse keeps the semester relationship ids', () => {
  it('reads start/end semester from relationships', async () => {
    const doc = {
      meta: { page: { total: 1 } },
      data: [{ type: 'course-memberships', id: 'm1', relationships: { course: { data: { type: 'courses', id: 'c1' } } } }],
      included: [{
        type: 'courses', id: 'c1', attributes: { title: 'Datenvisualisierung' },
        relationships: {
          'start-semester': { data: { type: 'semesters', id: 'ws26' } },
          'end-semester': { data: null },
        },
      }],
    };
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => ({ data: doc }) });
    const { data } = await fetchCourses('u1', true);
    expect(data[0]).toMatchObject({ id: 'c1', startSemesterId: 'ws26', endSemesterId: null });
  });
});
