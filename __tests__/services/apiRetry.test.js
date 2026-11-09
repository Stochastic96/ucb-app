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
