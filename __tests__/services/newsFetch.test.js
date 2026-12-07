
// Fix 11: news.js reads the real Stud.IP fields (title / content / publication-start),
// turns the HTML into plain text, loads every page, validates the reply, dedupes
// news that sit in several courses and never hides a bad login.
// Reply shape modelled on a real /courses/{id}/news reply — ids and text invented.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import * as logger from '../../services/logger';
import { fetchNews } from '../../services/news';
import { setCache, getStaleCacheData } from '../../services/cache';
import useStore from '../../store/useStore';
 
const USER = 'user1234abcd';
const COURSE_A = { id: 'courseAaaa1111', title: 'Course A', color: '#111111' };
const COURSE_B = { id: 'courseBbbb2222', title: 'Course B', color: '#222222' };
 
function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, data: null };
  return err;
}
const offline = () => new TypeError('Network request failed');
const HTML = { data: { raw: '<html>Wi-Fi login</html>' } };
 
function rawNews(id, overrides = {}) {
  return {
    type: 'news',
    id,
    attributes: {
      title: 'Zugang zur Veranstaltung',
      content: '<!--HTML--><p>Liebe Studierende,<br /><br />Zugangscode:&nbsp;<strong>ABC123</strong></p>',
      mkdate: '2026-08-10T13:20:50+02:00',
      chdate: '2026-08-10T13:20:50+02:00',
      'publication-start': '2026-08-10T00:00:00+02:00',
      'publication-end': '2027-02-28T23:59:00+01:00',
      'comments-allowed': false,
      ...overrides,
    },
  };
}
 
function list(items, total = items.length) {
  return { data: { meta: { page: { offset: 0, limit: 30, total } }, links: {}, data: items } };
}
 
// routes: path prefix → () => reply (or throws)
function fakeClient(routes) {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      const key = Object.keys(routes).find((p) => path.startsWith(p));
      if (!key) return list([]);
      return routes[key](path);
    },
  };
}
 
beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setNews([]);
  useStore.getState().setOffline(false);
});
afterEach(() => jest.restoreAllMocks());
 
describe('fetchNews: field mapping', () => {
  it('reads title, content and publication-start and turns HTML into plain text', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => list([rawNews('news1111')]),
    }));
    const [item] = await fetchNews(USER, [COURSE_A]);
    expect(item.title).toBe('Zugang zur Veranstaltung');
    expect(item.body).toBe('Liebe Studierende,\n\nZugangscode: ABC123');
    expect(item.body).not.toMatch(/<|&nbsp;/);
    expect(item.date).toBe('2026-08-10T00:00:00+02:00');
    expect(item.source).toBe('Course A');
    expect(item.courseColor).toBe('#111111');
    expect(item.uniqueKey).toBe(`course:${COURSE_A.id}:news1111`);
  });
 
  it('still reads the old topic/body/date names', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      '/studip/news': () => list([{ id: 'old1', attributes: { topic: 'Old', body: 'Text', date: 1700000000 } }]),
    }));
    const [item] = await fetchNews(USER, []);
    expect(item).toMatchObject({ title: 'Old', body: 'Text', date: 1700000000, source: 'UCB Global' });
  });
});
 
describe('fetchNews: pagination, validation, ids', () => {
  it('follows pagination instead of stopping at 30', async () => {
    const all = Array.from({ length: 34 }, (_, i) => rawNews(`news${i}`));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: (path) => {
        const offset = Number(/page%5Boffset%5D=(\d+)/.exec(path)[1]);
        return { data: { meta: { page: { total: 34 } }, links: {}, data: all.slice(offset, offset + 30) } };
      },
    }));
    expect(await fetchNews(USER, [COURSE_A])).toHaveLength(34);
  });
 
  it('keeps saved items of a source that answers with HTML and does not cache over them', async () => {
    const saved = [{ id: 'saved1', title: 'Saved', body: '', date: '2026-09-01T00:00:00Z', sourceKey: `course:${COURSE_A.id}`, source: 'Course A' }];
    await setCache('news', saved);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => HTML,
    }));
    const news = await fetchNews(USER, [COURSE_A]);
    expect(news.map((n) => n.id)).toEqual(['saved1']);
    expect((await getStaleCacheData('news')).data.map((n) => n.id)).toEqual(['saved1']);
  });
 
  it('drops news with unsafe ids and never requests a course with an unsafe id', async () => {
    const client = fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => list([rawNews('ok1'), rawNews('../bad'), { attributes: {} }]),
    });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const news = await fetchNews(USER, [COURSE_A, { id: '../evil', title: 'Evil' }]);
    expect(news.map((n) => n.id)).toEqual(['ok1']);
    expect(client.calls.some((p) => p.includes('evil'))).toBe(false);
  });
 
  it('throws INVALID_ID for an unsafe user id without any request', async () => {
    const client = fakeClient({});
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchNews('../me', [COURSE_A])).rejects.toMatchObject({ type: 'INVALID_ID' });
    expect(client.calls).toHaveLength(0);
  });
 
  it('shows a news item posted to two courses only once', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => list([rawNews('shared1')]),
      [`/courses/${COURSE_B.id}/news`]: () => list([rawNews('shared1')]),
    }));
    const news = await fetchNews(USER, [COURSE_A, COURSE_B]);
    expect(news).toHaveLength(1);
  });
});
 
describe('fetchNews: error rule', () => {
  it('skips a course without news access (403/404) and keeps the rest', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => { throw httpError(403); },
      [`/courses/${COURSE_B.id}/news`]: () => list([rawNews('newsB')]),
    }));
    const news = await fetchNews(USER, [COURSE_A, COURSE_B]);
    expect(news.map((n) => n.id)).toEqual(['newsB']);
  });
 
  it('throws AUTH_FAILED on 401 and stops further requests', async () => {
    const client = fakeClient({ '/': () => { throw httpError(401); } });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const courses = Array.from({ length: 6 }, (_, i) => ({ id: `course${i}`, title: `C${i}` }));
    await expect(fetchNews(USER, courses)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
    expect(client.calls.length).toBeLessThanOrEqual(3);
  });
 
  it('throws NO_CREDENTIALS when there is no login', async () => {
    const err = new Error('No stored Stud.IP credentials');
    err.code = 'NO_CREDENTIALS';
    jest.spyOn(api, 'getApiClient').mockRejectedValue(err);
    await expect(fetchNews(USER, [])).rejects.toMatchObject({ type: 'NO_CREDENTIALS' });
  });
 
  it('offline: returns saved news, sets the offline flag, never throws', async () => {
    await setCache('news', [{ id: 'saved1', title: 'Saved', date: '2026-09-01T00:00:00Z', sourceKey: 'global' }]);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({ '/': () => { throw offline(); } }));
    const news = await fetchNews(USER, [COURSE_A], true);
    expect(news.map((n) => n.id)).toEqual(['saved1']);
    expect(useStore.getState().isOffline).toBe(true);
  });
 
  it('offline with nothing saved: returns [] instead of breaking the bootstrap', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({ '/': () => { throw offline(); } }));
    await expect(fetchNews(USER, [COURSE_A])).resolves.toEqual([]);
  });
 
  it('logs failures as counts and types only, never paths or ids', async () => {
    const warn = jest.spyOn(logger, 'warn');
    jest.spyOn(api, 'getApiClient').mockResolvedValue(fakeClient({
      [`/courses/${COURSE_A.id}/news`]: () => { throw httpError(503); },
      [`/courses/${COURSE_B.id}/news`]: () => { throw httpError(404); },
    }));
    await fetchNews(USER, [COURSE_A, COURSE_B]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('SERVER_DOWN');
    expect(logged).not.toContain(COURSE_A.id);
    expect(logged).not.toContain(USER);
    expect(logged).not.toContain('/courses');
  });
});
 

describe('fetchNews: 1-hour TTL', () => {
  it('reuses news saved less than an hour ago without any request', async () => {
    await setCache('news', [{ id: 'saved1', title: 'Saved', date: '2026-09-01T00:00:00Z', sourceKey: 'global' }]);
    const client = fakeClient({});
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const news = await fetchNews(USER, [COURSE_A]);
    expect(news.map((n) => n.id)).toEqual(['saved1']);
    expect(client.calls).toHaveLength(0);
  });

  it('asks Stud.IP again once the saved news is older than an hour', async () => {
    await setCache('news', [{ id: 'saved1', title: 'Saved', date: '2026-09-01T00:00:00Z', sourceKey: 'global' }]);
    const realNow = Date.now;
    Date.now = () => realNow() + 61 * 60 * 1000;
    try {
      const client = fakeClient({ [`/courses/${COURSE_A.id}/news`]: () => list([rawNews('news1111')]) });
      jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
      await fetchNews(USER, [COURSE_A]);
      expect(client.calls.length).toBeGreaterThan(0);
    } finally {
      Date.now = realNow;
    }
  });

  it('force (pull-to-refresh) always asks Stud.IP', async () => {
    await setCache('news', [{ id: 'saved1', title: 'Saved', date: '2026-09-01T00:00:00Z', sourceKey: 'global' }]);
    const client = fakeClient({});
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await fetchNews(USER, [COURSE_A], true);
    expect(client.calls.length).toBeGreaterThan(0);
  });
});
