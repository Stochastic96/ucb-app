// Fix 7: when a session ends, the Stud.IP cache goes with it.
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
    getItemAsync: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    setItemAsync: jest.fn(async (key, value) => { store.set(key, value); }),
    deleteItemAsync: jest.fn(async (key) => { store.delete(key); }),
    __store: store,
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as api from '../../services/api';
import { checkExistingSession } from '../../services/auth';
import { setCache, getStaleCacheData } from '../../services/cache';
import { SECURE_KEYS } from '../../constants/secureKeys';
import { STORAGE_KEYS } from '../../constants/storageKeys';

const DAY = 24 * 60 * 60 * 1000;
const PROFILE = { id: 'userA', fullName: 'Student A' };

function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, data: null };
  return err;
}

async function loggedInAs(createdAt = Date.now()) {
  await SecureStore.setItemAsync(SECURE_KEYS.USERNAME, 'studentA');
  await SecureStore.setItemAsync(SECURE_KEYS.PASSWORD, 'secret');
  await SecureStore.setItemAsync(SECURE_KEYS.SESSION_CREATED, String(createdAt));
}

async function previousSessionLeftovers() {
  await setCache('profile', PROFILE);
  await setCache('courses', [{ id: 'courseOfA', title: 'A only' }]);
  await setCache('files_courseOfA', [{ id: 'f1', name: 'A.pdf' }]);
  await AsyncStorage.setItem(STORAGE_KEYS.DEADLINES, JSON.stringify([{ id: 'd1' }]));
}

beforeEach(async () => {
  await AsyncStorage.clear();
  SecureStore.__store.clear();
  await previousSessionLeftovers();
});
afterEach(() => jest.restoreAllMocks());

describe('checkExistingSession clears the cache when the session is over', () => {
  it('session older than 7 days → cache cleared, user-owned data kept', async () => {
    await loggedInAs(Date.now() - 8 * DAY);
    const result = await checkExistingSession();
    expect(result.error.type).toBe('SESSION_EXPIRED');
    expect(await getStaleCacheData('courses')).toBeNull();
    expect(await getStaleCacheData('files_courseOfA')).toBeNull();
    expect(await AsyncStorage.getItem(STORAGE_KEYS.DEADLINES)).not.toBeNull();
  });

  it('password no longer accepted (401) → cache cleared', async () => {
    await loggedInAs();
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw httpError(401); } });
    const result = await checkExistingSession();
    expect(result.error.type).toBe('AUTH_FAILED');
    expect(await getStaleCacheData('courses')).toBeNull();
    expect(await getStaleCacheData('profile')).toBeNull();
  });
});

describe('checkExistingSession keeps the cache while the session is valid', () => {
  it('offline → cache kept, so the user can keep working with saved data', async () => {
    await loggedInAs();
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => { throw new TypeError('Network request failed'); } });
    const result = await checkExistingSession();
    expect(result).toMatchObject({ valid: true, isOffline: true });
    expect(result.user.id).toBe('userA');
    expect((await getStaleCacheData('courses')).data[0].id).toBe('courseOfA');
  });

  it('login still valid → cache kept', async () => {
    await loggedInAs();
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ get: async () => ({ data: { data: { id: 'userA', attributes: {} } } }) });
    const result = await checkExistingSession();
    expect(result.valid).toBe(true);
    expect(await getStaleCacheData('courses')).not.toBeNull();
  });
});
