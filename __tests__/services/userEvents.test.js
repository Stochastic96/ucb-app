// /users/{id}/events — the whole calendar in one request instead of one per course.
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../../services/api', () => {
  const actual = jest.requireActual('../../services/api');
  return { ...actual, getApiClient: jest.fn() };
});

import { getApiClient } from '../../services/api';
import { fetchAllEvents } from '../../services/events';
import useStore from '../../store/useStore';

const COURSES = [
  { id: 'c1', title: 'Thermodynamics', color: '#6FAE3E', lecturerName: 'Prof. A' },
  { id: 'c2', title: 'Statics', color: '#2196F3', lecturerName: 'Prof. B' },
];

function courseEvent(id, courseId, start, extra = {}) {
  return {
    type: 'course-events',
    id,
    attributes: { title: `Date ${id}`, start, end: start, location: '9205 / 101', ...extra },
    relationships: courseId ? { owner: { data: { type: 'courses', id: courseId } } } : {},
  };
}

function pagedClient(routes) {
  const calls = [];
  return {
    calls,
    pathsOnly: () => calls.map((p) => p.split('?')[0]),
    async get(path) {
      calls.push(path);
      const base = path.split('?')[0];
      const handler = routes[base];
      if (!handler) {
        const err = new Error('HTTP 404');
        err.response = { status: 404, data: null };
        throw err;
      }
      const offset = Number(/offset%5D=(\d+)/.exec(path)?.[1] ?? 0);
      const items = handler();
      return {
        data: {
          meta: { page: { offset, limit: 30, total: items.length } },
          data: items.slice(offset, offset + 30),
        },
      };
    },
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setOffline(false);
  getApiClient.mockReset();
});

describe('the whole-calendar read', () => {
  it('loads every course date in ONE request instead of one per course', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [
        courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00'),
        courseEvent('e2', 'c2', '2026-04-23T10:00:00+02:00'),
      ],
    });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });

    expect(events).toHaveLength(2);
    expect(client.pathsOnly()).toStrictEqual(['/users/u1/events']);
    // No /courses/{id}/events request was made at all.
    expect(client.calls.some((p) => p.includes('/courses/'))).toBe(false);
  });

  it('attributes each date to its course through the owner relationship', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [courseEvent('e1', 'c2', '2026-04-23T10:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(client);

    const [event] = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(event).toMatchObject({
      courseId: 'c2',
      courseTitle: 'Statics',
      courseColor: '#2196F3',
      professorName: 'Prof. B',
      room: '101',
      buildingId: '9205',
    });
  });

  it('sorts the calendar by start time', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [
        courseEvent('late', 'c1', '2026-04-23T14:00:00+02:00'),
        courseEvent('early', 'c1', '2026-04-23T08:00:00+02:00'),
      ],
    });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(events.map((e) => e.id)).toStrictEqual(['early', 'late']);
  });

  it('marks a cancelled date instead of presenting it as a normal class', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [
        courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00', { 'is-cancelled': true }),
      ],
    });
    getApiClient.mockResolvedValue(client);

    const [event] = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(event.isCancelled).toBe(true);
  });

  it('pages past the 30-item default limit', async () => {
    const many = Array.from({ length: 34 }, (_, i) =>
      courseEvent(`e${i}`, 'c1', `2026-04-23T08:${String(i).padStart(2, '0')}:00+02:00`)
    );
    const client = pagedClient({ '/users/u1/events': () => many });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(events).toHaveLength(34);
    expect(client.calls).toHaveLength(2);
  });

  it('drops dates belonging to a course outside the current semester', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [
        courseEvent('keep', 'c1', '2026-04-23T08:00:00+02:00'),
        courseEvent('old', 'c99', '2025-10-01T08:00:00+02:00'),
        courseEvent('personal', null, '2026-04-24T08:00:00+02:00'),
      ],
    });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(events.map((e) => e.id)).toStrictEqual(['keep']);
  });

  it('caches under the key the cold-start hydration reads', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(client);

    await fetchAllEvents(COURSES, false, { userId: 'u1' });
    // bootstrap's hydrateStoreFromCache() reads getStaleCacheData('events').
    expect(await AsyncStorage.getItem('ucb_events')).not.toBeNull();
  });

  it('serves the cache on the next call without a request', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(client);
    await fetchAllEvents(COURSES, false, { userId: 'u1' });
    const before = client.calls.length;

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(events).toHaveLength(1);
    expect(client.calls).toHaveLength(before);
  });

  it('bypasses the cache on a forced refresh', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(client);
    await fetchAllEvents(COURSES, false, { userId: 'u1' });
    const before = client.calls.length;

    await fetchAllEvents(COURSES, true, { userId: 'u1' });
    expect(client.calls.length).toBeGreaterThan(before);
  });
});

describe('falling back to the per-course reads', () => {
  it('falls back when the install does not serve the route (404)', async () => {
    const client = pagedClient({
      '/courses/c1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
      '/courses/c2/events': () => [courseEvent('e2', 'c2', '2026-04-23T10:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });

    expect(events).toHaveLength(2);
    expect(client.pathsOnly()).toStrictEqual([
      '/users/u1/events', '/courses/c1/events', '/courses/c2/events',
    ]);
  });

  it('falls back when the calendar holds no course dates', async () => {
    const client = pagedClient({
      '/users/u1/events': () => [],
      '/courses/c1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
      '/courses/c2/events': () => [],
    });
    getApiClient.mockResolvedValue(client);

    const events = await fetchAllEvents(COURSES, false, { userId: 'u1' });
    expect(events.map((e) => e.id)).toStrictEqual(['e1']);
  });

  it('still uses the per-course path when no userId is supplied', async () => {
    const client = pagedClient({
      '/courses/c1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
      '/courses/c2/events': () => [],
    });
    getApiClient.mockResolvedValue(client);

    await fetchAllEvents(COURSES);
    expect(client.calls.some((p) => p.includes('/users/'))).toBe(false);
  });

  it('does not fall back on a rejected session — it reports it', async () => {
    const client = {
      calls: [],
      async get(path) {
        this.calls.push(path);
        const err = new Error('HTTP 401');
        err.response = { status: 401, data: null };
        throw err;
      },
    };
    getApiClient.mockResolvedValue(client);

    await expect(fetchAllEvents(COURSES, false, { userId: 'u1' })).rejects.toMatchObject({
      type: 'AUTH_FAILED',
    });
    // One attempt, not one per course on top of it.
    expect(client.calls).toHaveLength(1);
  });

  it('serves the saved calendar when offline instead of N more requests', async () => {
    const online = pagedClient({
      '/users/u1/events': () => [courseEvent('e1', 'c1', '2026-04-23T08:00:00+02:00')],
    });
    getApiClient.mockResolvedValue(online);
    await fetchAllEvents(COURSES, false, { userId: 'u1' });

    const offline = {
      calls: [],
      async get(path) {
        this.calls.push(path);
        throw new Error('Network request failed');
      },
    };
    getApiClient.mockResolvedValue(offline);

    const events = await fetchAllEvents(COURSES, true, { userId: 'u1' });
    expect(events.map((e) => e.id)).toStrictEqual(['e1']);
    expect(offline.calls).toHaveLength(1);
    expect(useStore.getState().isOffline).toBe(true);
  });
});
