import { getApiClient, classifyError, readResource, isStudipId, staleOrThrow } from './api';
import { setCache, getCache } from './cache';
import { CACHE_TTL } from '../constants/config';
import useStore from '../store/useStore';

const PROFILE_CACHE_KEY = 'profile';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// The users schema exposes username/formatted-name/family-name/given-name/email.
// Only what the app shows is kept: no avatar, no matriculation number. A reply without
// a safe user id is not a user — it is rejected as INVALID_RESPONSE rather than cached.
export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object' || !isStudipId(raw.id)) {
    const err = new Error('Unexpected Stud.IP response: expected a user');
    err.code = 'INVALID_RESPONSE';
    throw err;
  }
  const attrs = raw.attributes ?? {};
  const fullName = text(attrs['formatted-name']);
  const parts = fullName.split(/\s+/).filter(Boolean);
  return {
    id: raw.id,
    fullName,
    firstName: text(attrs['given-name']) || parts[0] || '',
    lastName: text(attrs['family-name']) || parts.slice(1).join(' '),
    username: text(attrs.username),
    email: text(attrs.email),
  };
}

// One validated /users/me read that also saves the profile, so the bootstrap that
// follows a session check finds it in the cache instead of asking again.
export async function loadMe(client) {
  const user = normalizeProfile(readResource(await client.get('/users/me')));
  try { await setCache(PROFILE_CACHE_KEY, user); } catch {}
  return user;
}

export async function fetchProfile(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = await getCache(PROFILE_CACHE_KEY, CACHE_TTL.PROFILE);
    if (isStudipId(cached?.data?.id)) {
      useStore.getState().setProfile(cached.data);
      return cached;
    }
  }

  try {
    const client = await getApiClient();
    const data = await loadMe(client);
    useStore.getState().setProfile(data);
    useStore.getState().setOffline(false);
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    const stale = await staleOrThrow(err, PROFILE_CACHE_KEY, 'fetchProfile', 'Profile');
    if (!isStudipId(stale?.data?.id)) throw classifyError(err);
    useStore.getState().setProfile(stale.data);
    return stale;
  }
}
