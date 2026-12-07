import * as SecureStore from 'expo-secure-store';
import { Buffer } from 'buffer';
import { BASE_URL } from '../constants/config';
import { SECURE_KEYS } from '../constants/secureKeys';
import { getStaleCacheData } from './cache';
import useStore from '../store/useStore';
import * as logger from './logger';

// In-memory credential cache — avoids concurrent SecureStore races
let _cachedUsername = null;
let _cachedPassword = null;

export function setCachedCredentials(username, password) {
  _cachedUsername = username;
  _cachedPassword = password;
}

export function clearCachedCredentials() {
  _cachedUsername = null;
  _cachedPassword = null;
}

export function createBasicAuthHeader(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

export async function getStoredCredentials() {
  if (_cachedUsername && _cachedPassword) {
    return { username: _cachedUsername, password: _cachedPassword };
  }

  const username = await SecureStore.getItemAsync(SECURE_KEYS.USERNAME);
  const password = await SecureStore.getItemAsync(SECURE_KEYS.PASSWORD);

  if (!username || !password) {
    const err = new Error('No stored Stud.IP credentials');
    err.code = 'NO_CREDENTIALS';
    throw err;
  }

  _cachedUsername = username;
  _cachedPassword = password;
  return { username, password };
}

const REQUEST_TIMEOUT_MS = 10000;
// Stud.IP answers a burst with 429 and a Retry-After header. One polite retry is
// enough for the fan-out this app does; beyond that the error reaches the screen.
const MAX_RETRY_WAIT_MS = 5000;

function retryAfterMs(response) {
  const header = response.headers?.get?.('retry-after');
  if (!header) return null;

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
  }

  const until = Date.parse(header); // Retry-After may also be an HTTP date
  if (!Number.isNaN(until)) {
    return Math.min(Math.max(until - Date.now(), 0), MAX_RETRY_WAIT_MS);
  }
  return null;
}

async function requestJson(path, { username, password, method = 'GET' }) {
  const fullUrl = `${BASE_URL}${path}`;

  const attempt = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      logger.debug('API', `${method} ${path}`);
      const response = await fetch(fullUrl, {
        method,
        headers: {
          Accept: 'application/vnd.api+json',
          Authorization: createBasicAuthHeader(username, password),
        },
        signal: controller.signal,
        // Basic Auth only: a Studip_Session cookie kept by the OS must not ride along.
        credentials: 'omit',
      });
      logger.debug('API', `Response ${response.status} for ${path}`);

      const contentType = response.headers.get('content-type') ?? '';
      let data = null;

      if (contentType.includes('json')) {
        data = await response.json();
      } else {
        const text = await response.text();
        data = text ? { raw: text } : null;
      }

      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.response = { status: response.status, data };
        error.retryAfterMs = response.status === 429 ? retryAfterMs(response) : null;
        throw error;
      }

      return { data };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  try {
    try {
      return await attempt();
    } catch (error) {
      if (error.response?.status !== 429) throw error;
      const wait = error.retryAfterMs ?? 1000;
      logger.warn('API', 'Rate limited, retrying once', { waitMs: wait });
      await new Promise((resolve) => setTimeout(resolve, wait));
      return await attempt();
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      error.code = 'ECONNABORTED';
      logger.error('API', `Request timeout for ${path}`);
    } else {
      logger.error('API', `Request failed for ${path}`, error);
    }
    throw error;
  }
}

export function createApiClient({ username, password }) {
  return {
    get(path) {
      return requestJson(path, { username, password, method: 'GET' });
    },
  };
}

export async function getApiClient() {
  const { username, password } = await getStoredCredentials();
  return createApiClient({ username, password });
}

// ── Resource ids ────────────────────────────────────────────────
// Stud.IP ids are hex/base64-ish strings. Validating before interpolation keeps a
// malformed or hostile id (e.g. "../users/me") out of the request path.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isStudipId(value) {
  return typeof value === 'string' && SAFE_ID.test(value);
}

export function studipId(value) {
  if (!isStudipId(value)) {
    const err = new Error('Invalid Stud.IP id');
    err.code = 'INVALID_ID';
    err.type = 'INVALID_ID';
    throw err;
  }
  return encodeURIComponent(value);
}

// ── Response shape guards ───────────────────────────────────────
// An expired session answers with the HTML login page, not JSON:API. Without these
// guards that HTML is treated as "no results" and cached as if it were real data.

function invalidResponse(reason) {
  const err = new Error(`Unexpected Stud.IP response: ${reason}`);
  err.code = 'INVALID_RESPONSE';
  return err;
}

// For endpoints that return a list. Returns the whole document, since callers also
// need `included` and `meta`.
export function readCollection(response) {
  const doc = response?.data;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.data)) {
    throw invalidResponse('expected a list of resources');
  }
  return doc;
}

// For endpoints that return a single resource, e.g. /courses/{id}.
export function readResource(response) {
  const resource = response?.data?.data;
  if (
    !resource ||
    typeof resource !== 'object' ||
    Array.isArray(resource) ||
    typeof resource.id !== 'string'
  ) {
    throw invalidResponse('expected a single resource');
  }
  return resource;
}

// ── Pagination ──────────────────────────────────────────────────
// The Stud.IP JSON:API pages every collection with page[offset]/page[limit] and a
// DEFAULT LIMIT OF 30. An unpaginated read therefore silently truncates: a student
// with more than 30 course memberships, a course with more than 30 dates or files,
// would simply lose the rest. MAX_PAGES caps the walk so a server that never reports
// completion cannot spin forever.
export const PAGE_LIMIT = 30;
export const MAX_PAGES = 20;

export async function getAllPages(client, path) {
  const data = [];
  const included = [];
  // Memberships already carry ?include=course, so page params must be appended with &.
  const separator = path.includes('?') ? '&' : '?';
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    // %5B / %5D are the encoded brackets of page[offset] / page[limit].
    const pagePath = `${path}${separator}page%5Boffset%5D=${offset}&page%5Blimit%5D=${PAGE_LIMIT}`;
    const doc = readCollection(await client.get(pagePath));

    data.push(...doc.data);
    if (Array.isArray(doc.included)) included.push(...doc.included);
    offset += doc.data.length;

    const total = Number(doc.meta?.page?.total);
    // meta.page.total is authoritative when present, so it is checked first: a page
    // can legitimately come back short of the limit while more rows remain.
    // With no total, a short page ends the walk, and an absent `links.next` only ends
    // it when the document actually has a `links` object. Treating a MISSING links
    // object as "no next page" was the bug: an install that emits neither total nor
    // links would stop after one FULL page — the exact 30-item truncation this
    // function exists to prevent.
    const done =
      doc.data.length === 0 ||
      (Number.isFinite(total)
        ? offset >= total
        : doc.data.length < PAGE_LIMIT ||
          (!!doc.links && typeof doc.links === 'object' && !doc.links.next));
    if (done) return { data, included };
  }

  logger.warn('API', 'Pagination stopped at MAX_PAGES', { pages: MAX_PAGES });
  return { data, included };
}

// ── Error classification ────────────────────────────────────────

export function classifyError(err) {
  if (err.code === 'NO_CREDENTIALS') {
    return { type: 'NO_CREDENTIALS', message: 'No stored credentials. Please log in.' };
  }
  if (err.code === 'INVALID_ID') {
    return { type: 'INVALID_ID', message: 'This item could not be found.' };
  }
  // A truncated or non-JSON body makes response.json() throw a SyntaxError. Checked
  // before the network branch below so a broken body is never read as "offline".
  if (err.code === 'INVALID_RESPONSE' || err.name === 'SyntaxError') {
    return {
      type: 'INVALID_RESPONSE',
      message: 'Stud.IP sent an unexpected response. Please try again in a moment.',
    };
  }
  if (err.response?.status === 401) {
    return { type: 'AUTH_FAILED', message: 'Session expired. Please log in again.' };
  }
  if (err.response?.status === 403) {
    return { type: 'AUTH_FAILED', message: 'Access denied. Please verify your credentials.' };
  }
  if (err.response?.status === 429) {
    return { type: 'RATE_LIMITED', message: 'Too many requests to Stud.IP. Wait a moment before refreshing.' };
  }
  if (err.response?.status >= 500) {
    return { type: 'SERVER_DOWN', message: 'Stud.IP is currently unavailable. Try again later.' };
  }
  // Only classify as NO_INTERNET when it is clearly a network/fetch failure
  if (
    err.code === 'ECONNABORTED' ||
    err.code === 'ERR_NETWORK' ||
    err.name === 'AbortError' ||
    err.message === 'Network request failed' ||
    err.message === 'Network Error' ||
    (err.message?.toLowerCase().includes('network') && !err.response)
  ) {
    return {
      type: 'NO_INTERNET',
      message: 'Could not reach Stud.IP. Check your internet connection.',
    };
  }
  return { type: 'UNKNOWN', message: err.message || 'Something went wrong.' };
}

// Error types where showing saved data beats showing an error screen. AUTH_FAILED and
// INVALID_ID are deliberately absent: a wrong password or a bad id must not be papered
// over with another user's cached data.
export const STALE_OK = new Set(['NO_INTERNET', 'SERVER_DOWN', 'RATE_LIMITED', 'INVALID_RESPONSE']);

// Shared tail for every read: log the failure without ids or paths, flag offline, and
// return stale cache when that is the kinder answer. Throws the classified error if not.
export async function staleOrThrow(err, cacheKey, source, module) {
  const classified = classifyError(err);
  logger.warn(module, `${source} failed`, { type: classified.type, message: classified.message });

  if (classified.type === 'NO_INTERNET') useStore.getState().setOffline(true);

  if (STALE_OK.has(classified.type)) {
    const stale = await getStaleCacheData(cacheKey);
    if (stale) return stale;
  }
  throw classified;
}
