// Fix 1: responses are validated and every page is fetched.
import { getAllPages, readResource, classifyError } from '../../services/api';
import { fetchCourseFiles, fetchCourseDetail } from '../../services/courses';
import * as api from '../../services/api';

function fakeClient(pages) {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      return { data: pages(path) };
    },
  };
}

function fileRef(i) {
  return { type: 'file-refs', id: `file${i}`, attributes: { name: `f${i}.pdf` } };
}

describe('getAllPages', () => {
  it('fetches every page until meta.page.total is reached', async () => {
    const client = fakeClient((path) => {
      const offset = Number(/offset%5D=(\d+)/.exec(path)[1]);
      const count = Math.min(30, 35 - offset);
      return {
        meta: { page: { offset, limit: 30, total: 35 } },
        data: Array.from({ length: count }, (_, i) => fileRef(offset + i)),
      };
    });
    const { data } = await getAllPages(client, '/courses/c1/file-refs');
    expect(data).toHaveLength(35);
    expect(client.calls).toEqual([
      '/courses/c1/file-refs?page%5Boffset%5D=0&page%5Blimit%5D=30',
      '/courses/c1/file-refs?page%5Boffset%5D=30&page%5Blimit%5D=30',
    ]);
  });

  it('joins with & when the path already has a query string', async () => {
    const client = fakeClient(() => ({ meta: { page: { total: 0 } }, data: [] }));
    await getAllPages(client, '/users/u1/course-memberships?include=course');
    expect(client.calls[0]).toBe('/users/u1/course-memberships?include=course&page%5Boffset%5D=0&page%5Blimit%5D=30');
  });

  it('rejects an HTML body instead of treating it as an empty list', async () => {
    const client = fakeClient(() => ({ raw: '<html>Wi-Fi login</html>' }));
    await expect(getAllPages(client, '/x')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('stops at MAX_PAGES when the server never finishes', async () => {
    const client = fakeClient(() => ({ meta: { page: { total: 1e6 } }, data: [fileRef(0)] }));
    const { data } = await getAllPages(client, '/x');
    expect(client.calls).toHaveLength(20);
    expect(data).toHaveLength(20);
  });
});

describe('readResource / classifyError', () => {
  it('accepts a single resource and rejects anything else', () => {
    expect(readResource({ data: { data: { id: 'c1', type: 'courses' } } }).id).toBe('c1');
    expect(() => readResource({ data: { data: [] } })).toThrow('expected a single resource');
    expect(() => readResource({ data: null })).toThrow('expected a single resource');
  });

  it('classifies invalid responses and broken JSON', () => {
    expect(classifyError({ code: 'INVALID_RESPONSE' }).type).toBe('INVALID_RESPONSE');
    expect(classifyError(new SyntaxError('JSON Parse error')).type).toBe('INVALID_RESPONSE');
  });
});

describe('courses.js uses the helpers', () => {
  afterEach(() => jest.restoreAllMocks());

  it('fetchCourseFiles returns files from all pages', async () => {
    const client = fakeClient((path) => {
      const offset = Number(/offset%5D=(\d+)/.exec(path)[1]);
      const count = Math.min(30, 31 - offset);
      return {
        meta: { page: { total: 31 } },
        data: Array.from({ length: count }, (_, i) => fileRef(offset + i)),
      };
    });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    const result = await fetchCourseFiles('pagedCourse');
    expect(result.data).toHaveLength(31);
  });

  it('fetchCourseDetail does not cache an HTML body', async () => {
    const client = fakeClient(() => ({ raw: '<html></html>' }));
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client);
    await expect(fetchCourseDetail('htmlCourse')).rejects.toMatchObject({ type: 'INVALID_RESPONSE' });
  });
});
