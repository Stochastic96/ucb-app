import { createApiClient, classifyError } from '../../services/api';

function jsonResponse(status, body, extraHeaders = {}) {
  const headers = new Map(
    Object.entries({ 'content-type': 'application/vnd.api+json', ...extraHeaders })
      .map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const client = () => createApiClient({ username: 'u', password: 'p' });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('429 handling (Stud.IP answers a burst with Retry-After)', () => {
  it('retries once and succeeds, so a burst does not surface as an error', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(jsonResponse(429, { errors: [] }, { 'retry-after': '0' }))
      .mockResolvedValueOnce(jsonResponse(200, { data: [{ id: 'c1' }] }));
    global.fetch = fetchMock;

    const { data } = await client().get('/courses/c1/events');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(data.data).toHaveLength(1);
  });

  it('gives up after one retry and reports RATE_LIMITED', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(429, { errors: [] }, { 'retry-after': '0' })
    );
    global.fetch = fetchMock;

    await expect(client().get('/news')).rejects.toMatchObject({
      response: { status: 429 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const err = await client().get('/news').catch((e) => e);
    expect(classifyError(err).type).toBe('RATE_LIMITED');
  });

  it('accepts an HTTP-date Retry-After without waiting for it in the past', async () => {
    const past = new Date(Date.now() - 60000).toUTCString();
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(jsonResponse(429, {}, { 'retry-after': past }))
      .mockResolvedValueOnce(jsonResponse(200, { data: [] }));
    global.fetch = fetchMock;

    await client().get('/semesters');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry anything other than 429', async () => {
    for (const status of [401, 403, 404, 500]) {
      const fetchMock = jest.fn().mockResolvedValue(jsonResponse(status, { errors: [] }));
      global.fetch = fetchMock;
      await expect(client().get('/users/me')).rejects.toMatchObject({ response: { status } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});

describe('non-JSON bodies', () => {
  it('surfaces an HTML login page as a failed request, not as empty data', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => 'text/html' },
      text: async () => '<html>Login</html>',
    });

    const err = await client().get('/users/me').catch((e) => e);
    expect(err.response.data).toEqual({ raw: '<html>Login</html>' });
    expect(classifyError(err).type).toBe('AUTH_FAILED');
  });
});

describe('pagination completion signals', () => {
  function pager(pages) {
    const calls = [];
    return {
      calls,
      async get(path) {
        calls.push(path);
        const offset = Number(/offset%5D=(\d+)/.exec(path)[1]);
        return { data: pages(offset) };
      },
    };
  }

  const row = (i) => ({ type: 'file-refs', id: `f${i}` });

  it('ends on a short page when the install reports no total and no next link', async () => {
    const { getAllPages } = require('../../services/api');
    const client = pager((offset) => ({ data: offset === 0 ? Array.from({ length: 12 }, (_, i) => row(i)) : [] }));

    const { data } = await getAllPages(client, '/courses/c1/file-refs');
    expect(data).toHaveLength(12);
    // Without the short-page signal this would have taken a second request.
    expect(client.calls).toHaveLength(1);
  });

  it('keeps walking a FULL page when nothing reports completion', async () => {
    const { getAllPages } = require('../../services/api');
    const all = Array.from({ length: 42 }, (_, i) => row(i));
    const client = pager((offset) => ({ data: all.slice(offset, offset + 30) }));

    const { data } = await getAllPages(client, '/courses/c1/file-refs');
    // The original bug: a full first page with no total/next read as "the end" at 30.
    expect(data).toHaveLength(42);
  });

  it('trusts meta.page.total over a short page', async () => {
    const { getAllPages } = require('../../services/api');
    // Page 1 comes back short (rows the student may not see were filtered out) while
    // total still says there are more.
    const client = pager((offset) => ({
      meta: { page: { offset, limit: 30, total: 35 } },
      data: offset === 0 ? Array.from({ length: 25 }, (_, i) => row(i))
                         : Array.from({ length: 10 }, (_, i) => row(25 + i)),
    }));

    const { data } = await getAllPages(client, '/courses/c1/file-refs');
    expect(data).toHaveLength(35);
    expect(client.calls).toHaveLength(2);
  });
});
