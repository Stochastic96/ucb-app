// Regression tests for the defects the code review found in the Stud.IP pass.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { fetchSemesters, fetchCourses, fetchCourseFiles } from '../../services/courses';
import { setCache } from '../../services/cache';
import { toPlainText } from '../../utils/text';
import useStore from '../../store/useStore';

function countingClient(routes) {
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
      return { data: { meta: { page: { offset: 0, limit: 30, total: handler().length } }, data: handler() } };
    },
  };
}

const semester = (id, start, end) => ({
  type: 'semesters',
  id,
  attributes: { title: id, start, end },
});

beforeEach(async () => {
  await AsyncStorage.clear();
  useStore.getState().setCourses([]);
  useStore.getState().setCurrentSemester(null);
});
afterEach(() => jest.restoreAllMocks());

describe('an empty semester list is never cached (7-day blind spot)', () => {
  it('asks again instead of serving an empty cached list', async () => {
    // An install that answers /semesters with {"data":[]} once used to pin [] into the
    // cache for a week, leaving every course unfiltered until the TTL expired.
    const empty = countingClient({ '/semesters': () => [] });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(empty);
    expect(await fetchSemesters()).toStrictEqual([]);

    const populated = countingClient({
      '/semesters': () => [semester('ws2026', '2026-10-01T00:00:00+02:00', '2027-03-31T00:00:00+02:00')],
    });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(populated);

    const semesters = await fetchSemesters();
    expect(semesters).toHaveLength(1);
    expect(populated.calls).toHaveLength(1);
  });

  it('does not write the empty list to the cache at all', async () => {
    const empty = countingClient({ '/semesters': () => [] });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(empty);
    await fetchSemesters();
    expect(await AsyncStorage.getItem('ucb_semesters')).toBeNull();
  });

  it('ignores an empty list already saved by an older build', async () => {
    await setCache('semesters', []);
    const populated = countingClient({
      '/semesters': () => [semester('ws2026', '2026-10-01T00:00:00+02:00', '2027-03-31T00:00:00+02:00')],
    });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(populated);

    expect(await fetchSemesters()).toHaveLength(1);
  });

  it('still serves a non-empty cached list without a request', async () => {
    await setCache('semesters', [{ id: 'ws2026', title: 'WS 2026/27', start: 1, end: 2, isCurrent: true }]);
    const client = countingClient({ '/semesters': () => [] });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);

    expect(await fetchSemesters()).toHaveLength(1);
    expect(client.calls).toHaveLength(0);
  });
});

describe('a courses cache hit renders without a lecturer fan-out', () => {
  it('sends no request when the courses cache is warm', async () => {
    await setCache('semesters', [{ id: 's1', title: '', start: null, end: null, isCurrent: false }]);
    await setCache('courses', [
      { id: 'c1', title: 'A', startSemesterId: null, endSemesterId: null },
      { id: 'c2', title: 'B', startSemesterId: null, endSemesterId: null },
      { id: 'c3', title: 'C', startSemesterId: null, endSemesterId: null },
    ]);
    const client = countingClient({});
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);

    const { data } = await fetchCourses('u1', false);

    expect(data).toHaveLength(3);
    // Previously this issued one /courses/{id}/memberships request per course, blocking
    // the render on a fan-out for data that was already cached.
    expect(client.calls).toHaveLength(0);
  });

  it('shows the lecturer names that are already saved', async () => {
    await setCache('semesters', [{ id: 's1', title: '', start: null, end: null, isCurrent: false }]);
    await setCache('courses', [{ id: 'c1', title: 'A', startSemesterId: null, endSemesterId: null }]);
    await setCache('lecturers_c1', ['Prof. Dr. Weber']);
    const client = countingClient({});
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);

    const { data } = await fetchCourses('u1', false);
    expect(data[0].lecturerName).toBe('Prof. Dr. Weber');
    expect(client.calls).toHaveLength(0);
  });
});

describe('file download links across Stud.IP versions', () => {
  const fileWith = (extra) => ({
    type: 'file-refs',
    id: 'f1',
    attributes: { name: 'slides.pdf', filesize: 1024, 'is-downloadable': true },
    ...extra,
  });

  function filesClient(ref) {
    return {
      async get() {
        return { data: { meta: { page: { offset: 0, limit: 30, total: 1 } }, data: [ref] } };
      },
    };
  }

  it.each([
    ['meta download-url', { meta: { 'download-url': '/sendfile.php?file_id=1' } }],
    ['meta download-link', { meta: { 'download-link': '/sendfile.php?file_id=1' } }],
    ['links content-url', { links: { 'content-url': '/sendfile.php?file_id=1' } }],
    ['attributes download-url', { attributes: { name: 'slides.pdf', filesize: 1, 'download-url': '/sendfile.php?file_id=1' } }],
  ])('finds the link in %s', async (_label, extra) => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(filesClient(fileWith(extra)));
    const { data } = await fetchCourseFiles('c1');
    expect(data[0].downloadUrl).toBe('https://studip.hochschule-trier.de/sendfile.php?file_id=1');
  });

  it('still refuses an untrusted link rather than inventing one', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(
      filesClient(fileWith({ meta: { 'download-url': 'javascript:alert(1)' } }))
    );
    const { data } = await fetchCourseFiles('c1');
    expect(data[0].downloadUrl).toBeNull();
  });
});

describe('toPlainText only strips real tags', () => {
  it('keeps comparison signs in prose', () => {
    // "<  30 und >" is not markup — deleting the span between them silently dropped
    // half the sentence.
    expect(toPlainText('Übung für Gruppen < 30 und > 10 Teilnehmer')).toBe(
      'Übung für Gruppen < 30 und > 10 Teilnehmer'
    );
  });

  it('still strips tags, including closing and attributed ones', () => {
    expect(toPlainText('<p class="x">Room <b>9205</b></p>')).toBe('Room 9205');
  });
});
