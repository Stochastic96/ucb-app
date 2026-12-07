// Regression tests for audit issue #10 (partial news fetch hides course announcements)
// and #14 (bootstrap error shown too late / cold start waits on the network).
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../../services/api', () => {
  const actual = jest.requireActual('../../services/api');
  return { ...actual, getApiClient: jest.fn() };
});
jest.mock('../../services/profile', () => ({ fetchProfile: jest.fn() }));

import { getApiClient } from '../../services/api';
import { fetchProfile } from '../../services/profile';
import { setCache } from '../../services/cache';
import { fetchNews } from '../../services/news';
import { bootstrapSessionData, hydrateStoreFromCache } from '../../services/bootstrap';
import useStore from '../../store/useStore';

const COURSES = [
  { id: 'c1', title: 'Thermodynamics', color: '#6FAE3E' },
  { id: 'c2', title: 'Statics', color: '#2196F3' },
];

function newsItem(id, publicationStart) {
  return { type: 'news', id, attributes: { title: `News ${id}`, content: 'Body', 'publication-start': publicationStart } };
}

function cachedNews(id, sourceKey, date) {
  return { id, title: `Cached ${id}`, body: '', date, source: sourceKey, sourceKey, uniqueKey: `${sourceKey}:${id}`, courseColor: null };
}

// Routes map a path to a list of news items, or to 'fail' to answer with a 500.
function newsClient(routes) {
  return {
    async get(path) {
      const base = path.split('?')[0];
      const handler = routes[base];
      if (handler === undefined || handler === 'fail') {
        const status = handler === 'fail' ? 500 : 404;
        const err = new Error(`HTTP ${status}`);
        err.response = { status, data: null };
        throw err;
      }
      return { data: { meta: { page: { offset: 0, limit: 30, total: handler.length } }, data: handler } };
    },
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  getApiClient.mockReset();
  fetchProfile.mockReset();
  useStore.getState().clearUser();
  useStore.getState().setOffline(false);
});

describe('#10 partial news fetch keeps the announcements it could not refresh', () => {
  it('keeps a failed course\'s cached announcements while refreshing the rest', async () => {
    await setCache('news', [
      cachedNews('n-old1', 'course:c1', '2026-11-01T10:00:00+01:00'),
      cachedNews('n-c2', 'course:c2', '2026-11-02T10:00:00+01:00'),
    ]);
    getApiClient.mockResolvedValue(newsClient({
      '/users/u1/news': [],
      '/studip/news': [],
      '/courses/c1/news': [newsItem('n-new1', '2026-11-03T10:00:00+01:00')],
      '/courses/c2/news': 'fail',
    }));

    const ids = (await fetchNews('u1', COURSES, true)).map((n) => n.id).sort();

    // c1 answered: its fresh list replaces the old one. c2 failed: its cache survives.
    expect(ids).toEqual(['n-c2', 'n-new1']);
  });

  it('returns the whole cached feed when every source fails', async () => {
    await setCache('news', [cachedNews('n1', 'personal', '2026-11-01T10:00:00+01:00')]);
    getApiClient.mockResolvedValue(newsClient({
      '/users/u1/news': 'fail',
      '/studip/news': 'fail',
      '/news': 'fail',
      '/courses/c1/news': 'fail',
      '/courses/c2/news': 'fail',
    }));

    const news = await fetchNews('u1', COURSES, true);

    expect(news.map((n) => n.id)).toEqual(['n1']);
  });
});

describe('#14 cold start renders from cache and background failures stay quiet', () => {
  it('hydrates the store, marks data ready and restores the unread badge', async () => {
    await setCache('courses', [{ id: 'c1', title: 'Thermodynamics' }]);
    await setCache('events', [{ id: 'e1', courseId: 'c1', start: '2026-12-07T08:00:00+01:00' }]);
    await setCache('news', [cachedNews('n1', 'personal', '2026-12-01T10:00:00+01:00')]);

    await expect(hydrateStoreFromCache()).resolves.toBe(true);

    const s = useStore.getState();
    expect(s.dataReady).toBe(true);
    expect(s.courses.map((c) => c.id)).toEqual(['c1']);
    expect(s.events).toHaveLength(1);
    expect(s.news).toHaveLength(1);
    expect(s.unreadNewsCount).toBe(1);
  });

  it('reports no cache, and leaves data not ready, on a first launch', async () => {
    await expect(hydrateStoreFromCache()).resolves.toBe(false);
    expect(useStore.getState().dataReady).toBe(false);
  });

  it('does not raise the blocking error overlay when a background sync fails over cached data', async () => {
    await setCache('courses', [{ id: 'c1', title: 'Thermodynamics' }]);
    await hydrateStoreFromCache();
    fetchProfile.mockRejectedValue({ type: 'SERVER_DOWN', message: 'down' });

    await expect(bootstrapSessionData(true)).rejects.toMatchObject({ type: 'SERVER_DOWN' });

    const s = useStore.getState();
    expect(s.bootstrapError).toBeNull();
    expect(s.courses.map((c) => c.id)).toEqual(['c1']);
  });

  it('does raise the error overlay when the first load fails with nothing cached', async () => {
    fetchProfile.mockRejectedValue({ type: 'SERVER_DOWN', message: 'down' });

    await expect(bootstrapSessionData(true)).rejects.toMatchObject({ type: 'SERVER_DOWN' });

    expect(useStore.getState().bootstrapError).toMatchObject({ type: 'SERVER_DOWN' });
  });
});
