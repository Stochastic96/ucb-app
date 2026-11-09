import { getApiClient, classifyError, readResource, studipId } from './api';
import { setCache, getCache, getStaleCacheData } from './cache';
import { CACHE_TTL } from '../constants/config';
import useStore from '../store/useStore';

// The users schema exposes username/formatted-name/family-name/given-name/email.
// It has no avatar attribute — some installs expose one in `meta`, so that is read
// optionally and the field stays null otherwise. `matriculation-number` is available
// here and is deliberately NOT read: nothing in the app needs it.
export function normalizeProfile(raw) {
  const attrs = raw.attributes ?? {};
  const firstName = attrs['given-name'] ?? (attrs['formatted-name'] ?? '').split(' ')[0] ?? '';
  const lastName = attrs['family-name'] ?? (attrs['formatted-name'] ?? '').split(' ').slice(1).join(' ');
  return {
    id: raw.id,
    fullName: attrs['formatted-name'] ?? '',
    firstName,
    lastName,
    username: attrs.username ?? '',
    email: attrs.email ?? '',
    avatarUrl: raw.meta?.['avatar-url'] ?? null,
  };
}

export async function fetchProfile(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = await getCache('profile', CACHE_TTL.PROFILE);
    if (cached) {
      useStore.getState().setUser(cached.data);
      return cached;
    }
  }

  try {
    const client = await getApiClient();
    const response = await client.get('/users/me');
    // readResource rejects the HTML login page an expired session returns.
    const data = normalizeProfile(readResource(response));
    try { await setCache('profile', data); } catch {}
    useStore.getState().setUser(data);
    useStore.getState().setOffline(false);
    return { data, isCached: false, lastUpdated: new Date() };
  } catch (err) {
    const classified = classifyError(err);
    if (classified.type === 'NO_INTERNET') {
      useStore.getState().setOffline(true);
      const stale = await getStaleCacheData('profile');
      if (stale) {
        useStore.getState().setUser(stale.data);
        return stale;
      }
    }
    throw classified;
  }
}

// Counting rows would stop at the default page size of 30. Ask for a single row and
// read the real total out of meta.page instead — one small request, exact answer.
export async function fetchProfileCourseCount(userId) {
  try {
    const client = await getApiClient();
    const response = await client.get(
      `/users/${studipId(userId)}/courses?page%5Blimit%5D=1&page%5Boffset%5D=0`
    );
    const total = Number(response?.data?.meta?.page?.total);
    if (Number.isFinite(total)) return total;
    return Array.isArray(response?.data?.data) ? response.data.data.length : null;
  } catch {
    return null;
  }
}
