import * as SecureStore from 'expo-secure-store';
import {
  getApiClient,
  classifyError,
  setCachedCredentials,
  clearCachedCredentials,
  isStudipId,
  STALE_OK,
} from './api';
import { clearAllCache, getStaleCacheData, forgetCacheKey } from './cache';
import { loadMe } from './profile';
import { SESSION_MAX_AGE } from '../constants/config';
import { SECURE_KEYS } from '../constants/secureKeys';
import useStore from '../store/useStore';
import * as logger from './logger';

// Credentials are device-only and cannot be restored from iCloud backup to another device
const SECURE_OPTS = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function saveCredentials(username, password) {
  await SecureStore.setItemAsync(SECURE_KEYS.USERNAME, username, SECURE_OPTS);
  await SecureStore.setItemAsync(SECURE_KEYS.PASSWORD, password, SECURE_OPTS);
  await SecureStore.setItemAsync(SECURE_KEYS.SESSION_CREATED, String(Date.now()), SECURE_OPTS);
}

export async function checkExistingSession() {
  const username = await SecureStore.getItemAsync(SECURE_KEYS.USERNAME);
  const password = await SecureStore.getItemAsync(SECURE_KEYS.PASSWORD);
  if (!username || !password) return { valid: false, user: null, error: null };

  // Expire sessions older than SESSION_MAX_AGE (7 days) — forces re-login
  const createdAt = await SecureStore.getItemAsync(SECURE_KEYS.SESSION_CREATED);
  if (createdAt && Date.now() - Number(createdAt) > SESSION_MAX_AGE) {
    await _deleteCredentials();
    // The cached courses/events/news belong to the session that just ended.
    await clearAllCache();
    return { valid: false, user: null, error: { type: 'SESSION_EXPIRED', message: 'Your session has expired. Please log in again.' } };
  }

  // Prime the in-memory cache before any screens try to call getApiClient()
  setCachedCredentials(username, password);

  try {
    const client = await getApiClient();
    const user = await loadMe(client);
    return { valid: true, user, error: null };
  } catch (err) {
    const classified = classifyError(err);
    logger.warn('Auth', 'Session check failed', { type: classified.type });
    if (classified.type === 'AUTH_FAILED') {
      await _deleteCredentials();
      clearCachedCredentials();
      // Same reasoning as above: credentials rejected means this cache is not ours.
      await clearAllCache();
      return { valid: false, user: null, error: classified };
    }
    // Stay logged in on the saved profile whenever saved data beats an error screen:
    // offline, 5xx, rate limited, or a captive portal answering with HTML. Only a
    // missing network counts as "offline".
    if (STALE_OK.has(classified.type)) {
      try {
        const cachedProfile = await getStaleCacheData('profile');
        if (isStudipId(cachedProfile?.data?.id)) {
          return { valid: true, user: cachedProfile.data, error: null, isOffline: classified.type === 'NO_INTERNET' };
        }
      } catch {}
    }
    return { valid: false, user: null, error: classified };
  }
}

async function _deleteCredentials() {
  await SecureStore.deleteItemAsync(SECURE_KEYS.USERNAME);
  await SecureStore.deleteItemAsync(SECURE_KEYS.PASSWORD);
  await SecureStore.deleteItemAsync(SECURE_KEYS.SESSION_CREATED);
  await SecureStore.deleteItemAsync(SECURE_KEYS.BIOMETRIC_ENABLED);
  // Without its key, any cache entry that outlives the wipe is unreadable.
  await SecureStore.deleteItemAsync(SECURE_KEYS.CACHE_KEY);
  forgetCacheKey();
}

export async function logout() {
  clearCachedCredentials();
  await _deleteCredentials();
  await clearAllCache();
  useStore.getState().clearUser();
}
