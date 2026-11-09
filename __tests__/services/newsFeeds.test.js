import AsyncStorage from '@react-native-async-storage/async-storage';

// Keep the real getAllPages/studipId/classifyError — only the authenticated client
// is replaced, so the pagination and id guards are exercised for real.
jest.mock('../../services/api', () => {
  const actual = jest.requireActual('../../services/api');
  return { ...actual, getApiClient: jest.fn() };
});

import { getApiClient } from '../../services/api';
import { fetchNews } from '../../services/news';
import useStore from '../../store/useStore';

function newsResource(id, overrides = {}) {
  return {
    type: 'news',
    id,
    attributes: {
      title: `Announcement ${id}`,
      content: '<p>Room <b>changed</b> to&nbsp;9205.</p>',
      'publication-start': '2026-04-23T12:10:26+02:00',
      ...overrides,
    },
  };
}

// Routes are matched on the path before the page[...] parameters getAllPages appends.
function clientFor(routes) {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      const base = path.split('?')[0];
      const query = path.includes('include=') ? path.split('?')[1].split('&')[0] : '';
      const key = query ? `${base}?${query}` : base;
      const handler = routes[key] ?? routes[base];
      if (!handler) {
        const err = new Error('HTTP 404');
        err.response = { status: 404, data: null };
        throw err;
      }
      const offset = Number(/offset%5D=(\d+)/.exec(path)?.[1] ?? 0);
      return { data: handler(offset) };
    },
  };
}

function page(items, offset, total) {
  return {
    meta: { page: { offset, limit: 30, total: total ?? items.length } },
    data: items.slice(offset, offset + 30),
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setNews([]);
  getApiClient.mockReset();
});

describe('news field mapping', () => {
  it('reads title/content/publication-start and flattens the HTML body', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([newsResource('n1')], o),
      '/studip/news': (o) => page([], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', []);

    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({
      id: 'n1',
      title: 'Announcement n1',
      body: 'Room changed to 9205.',
      date: '2026-04-23T12:10:26+02:00',
    });
  });

  it('still understands the older topic/body/date field names', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([
        { type: 'news', id: 'old1', attributes: { topic: 'Legacy', body: 'Plain body', date: 1700000000 } },
      ], o),
      '/studip/news': (o) => page([], o),
    });
    getApiClient.mockResolvedValue(client);

    const [item] = await fetchNews('u1', []);
    expect(item).toMatchObject({ title: 'Legacy', body: 'Plain body', date: 1700000000 });
  });
});

describe('duplicate announcements across feeds', () => {
  it('shows one announcement once, labelled with the course it belongs to', async () => {
    const shared = newsResource('n1');
    const client = clientFor({
      '/users/u1/news': (o) => page([shared], o),
      '/studip/news': (o) => page([shared], o),
      '/courses/c1/news': (o) => page([shared], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', [{ id: 'c1', title: 'Thermodynamics', color: '#6FAE3E' }]);

    // Three feeds carried it; the reader must see it once.
    expect(news).toHaveLength(1);
    expect(news[0].source).toBe('Thermodynamics');
    expect(news[0].courseColor).toBe('#6FAE3E');
    // The unread badge counts entries, so the collapse is what keeps it honest.
    expect(useStore.getState().news).toHaveLength(1);
  });

  it('keeps genuinely different announcements apart', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([newsResource('n1')], o),
      '/studip/news': (o) => page([newsResource('n2')], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', []);
    expect(news.map((n) => n.id).sort()).toStrictEqual(['n1', 'n2']);
  });
});

describe('global feed route', () => {
  it('uses /studip/news for the system-wide feed', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([], o),
      '/studip/news': (o) => page([newsResource('g1')], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', []);
    expect(news[0].sourceKey).toBe('global');
    expect(client.calls.some((p) => p.startsWith('/studip/news'))).toBe(true);
    expect(client.calls.some((p) => p.startsWith('/news'))).toBe(false);
  });

  it('falls back to /news on an install without the /studip route', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([], o),
      '/news': (o) => page([newsResource('g1')], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', []);
    expect(news.map((n) => n.id)).toStrictEqual(['g1']);
    expect(client.calls.some((p) => p.startsWith('/news'))).toBe(true);
  });
});

describe('pagination', () => {
  it('loads a feed longer than the 30-item default page size', async () => {
    const many = Array.from({ length: 35 }, (_, i) => newsResource(`n${i}`));
    const client = clientFor({
      '/users/u1/news': (o) => page(many, o, 35),
      '/studip/news': (o) => page([], o),
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', []);
    expect(news).toHaveLength(35);
  });
});

describe('failure handling', () => {
  it('keeps the feeds that worked when one course feed fails', async () => {
    const client = clientFor({
      '/users/u1/news': (o) => page([newsResource('n1')], o),
      '/studip/news': (o) => page([], o),
      // /courses/c1/news is absent -> 404
    });
    getApiClient.mockResolvedValue(client);

    const news = await fetchNews('u1', [{ id: 'c1', title: 'Course', color: '#000000' }]);
    expect(news.map((n) => n.id)).toStrictEqual(['n1']);
  });
});
