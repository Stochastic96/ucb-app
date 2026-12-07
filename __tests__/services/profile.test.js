
// Fix 12: profile.js validates /users/me, keeps only the fields the app shows,
// follows the shared staleOrThrow rule and never "logs in" by itself;
// auth.js reuses it and keeps a valid session alive on a bad reply (captive portal, 429, 5xx).
// Reply shape modelled on a real /users/me reply — name, id and email invented.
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
import { normalizeProfile, fetchProfile } from '../../services/profile';
import { checkExistingSession } from '../../services/auth';
import { setCache, getStaleCacheData } from '../../services/cache';
import { SECURE_KEYS } from '../../constants/secureKeys';
import useStore from '../../store/useStore';
 
const ME = {
  type: 'users',
  id: 'user1234abcd',
  attributes: {
    username: 'abcd1234',
    'formatted-name': 'Erika Muster',
    'family-name': 'Muster',
    'given-name': 'Erika',
    'name-prefix': '',
    'name-suffix': '',
    permission: 'autor',
    email: 'abcd1234@umwelt-campus.de',
    phone: null,
    homepage: null,
    address: null,
  },
  meta: { avatar: { customized: false, normal: 'https://studip.hochschule-trier.de/assets/images/avatars/user/nobody_normal.webp' } },
};
const SAVED = { id: 'user1234abcd', fullName: 'Saved Name', firstName: 'Saved', lastName: 'Name', username: 'abcd1234', email: '' };
 
function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, data: null };
  return err;
}
const offline = () => new TypeError('Network request failed');
const HTML = { data: { raw: '<html>Wi-Fi login</html>' } };
 
function client(reply) {
  const calls = [];
  return { calls, async get(path) { calls.push(path); return typeof reply === 'function' ? reply() : reply; } };
}
 
async function loggedIn() {
  await SecureStore.setItemAsync(SECURE_KEYS.USERNAME, 'abcd1234');
  await SecureStore.setItemAsync(SECURE_KEYS.PASSWORD, 'secret');
  await SecureStore.setItemAsync(SECURE_KEYS.SESSION_CREATED, String(Date.now()));
}
 
beforeEach(async () => {
  await AsyncStorage.clear();
  SecureStore.__store.clear();
  useStore.getState().clearUser();
});
afterEach(() => jest.restoreAllMocks());
 
describe('normalizeProfile', () => {
  it('maps a real /users/me reply to the fields the app shows, nothing else', () => {
    expect(normalizeProfile(ME)).toStrictEqual({
      id: 'user1234abcd',
      fullName: 'Erika Muster',
      firstName: 'Erika',
      lastName: 'Muster',
      username: 'abcd1234',
      email: 'abcd1234@umwelt-campus.de',
    });
  });
 
  it('splits formatted-name when given/family name are missing or empty', () => {
    const p = normalizeProfile({ id: 'u1', attributes: { 'formatted-name': ' Anna  Maria Beispiel ', 'given-name': '' } });
    expect(p).toMatchObject({ firstName: 'Anna', lastName: 'Maria Beispiel', fullName: 'Anna  Maria Beispiel' });
  });
 
  it.each([undefined, null, [], { attributes: {} }, { id: '../me' }, { id: 42 }])(
    'throws INVALID_RESPONSE for %p',
    (raw) => {
      expect(() => normalizeProfile(raw)).toThrow(expect.objectContaining({ code: 'INVALID_RESPONSE' }));
    },
  );
});
 
describe('fetchProfile', () => {
  it('fresh: saves the profile and shows it, but does NOT log the user in', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client({ data: { data: ME } }));
    const result = await fetchProfile(true);
    expect(result.data.id).toBe('user1234abcd');
    expect(useStore.getState().user.firstName).toBe('Erika');
    expect(useStore.getState().userId).toBe('user1234abcd');
    expect(useStore.getState().isLoggedIn).toBe(false);
    expect((await getStaleCacheData('profile')).data.email).toBe('abcd1234@umwelt-campus.de');
  });
 
  it('uses the saved profile while it is fresh, without a request', async () => {
    await setCache('profile', SAVED);
    const c = client({ data: { data: ME } });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(c);
    const result = await fetchProfile();
    expect(result.data.fullName).toBe('Saved Name');
    expect(c.calls).toHaveLength(0);
  });
 
  it('HTML reply: returns the saved profile and does not overwrite it', async () => {
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(HTML));
    const result = await fetchProfile(true);
    expect(result.data.fullName).toBe('Saved Name');
    expect((await getStaleCacheData('profile')).data.fullName).toBe('Saved Name');
  });
 
  it('server down: saved profile, offline flag stays off', async () => {
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(() => { throw httpError(503); }));
    expect((await fetchProfile(true)).data.id).toBe('user1234abcd');
    expect(useStore.getState().isOffline).toBe(false);
  });
 
  it('no internet: saved profile and offline flag on', async () => {
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(() => { throw offline(); }));
    expect((await fetchProfile(true)).data.id).toBe('user1234abcd');
    expect(useStore.getState().isOffline).toBe(true);
  });
 
  it('401: throws AUTH_FAILED even when a profile is saved', async () => {
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(() => { throw httpError(401); }));
    await expect(fetchProfile(true)).rejects.toMatchObject({ type: 'AUTH_FAILED' });
  });
 
  it('offline with nothing saved (or a broken saved profile): throws NO_INTERNET', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(() => { throw offline(); }));
    await expect(fetchProfile(true)).rejects.toMatchObject({ type: 'NO_INTERNET' });
    await setCache('profile', { fullName: 'no id' });
    await expect(fetchProfile(true)).rejects.toMatchObject({ type: 'NO_INTERNET' });
  });
});
 
describe('checkExistingSession (auth.js) uses the same validated profile', () => {
  it('valid login: saves the profile, so the bootstrap right after needs no second /users/me', async () => {
    await loggedIn();
    const c = client({ data: { data: ME } });
    jest.spyOn(api, 'getApiClient').mockResolvedValue(c);
    const session = await checkExistingSession();
    expect(session).toMatchObject({ valid: true, user: { id: 'user1234abcd' } });
    await fetchProfile();
    expect(c.calls).toEqual(['/users/me']);
  });
 
  it('captive portal (HTML) with a saved profile: stays logged in, not marked offline, password kept', async () => {
    await loggedIn();
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(HTML));
    const session = await checkExistingSession();
    expect(session).toMatchObject({ valid: true, user: { id: 'user1234abcd' } });
    expect(session.isOffline).toBe(false);
    expect(await SecureStore.getItemAsync(SECURE_KEYS.PASSWORD)).toBe('secret');
  });
 
  it('rate limited (429) with a saved profile: stays logged in', async () => {
    await loggedIn();
    await setCache('profile', SAVED);
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(() => { throw httpError(429); }));
    expect((await checkExistingSession()).valid).toBe(true);
  });
 
  it('bad reply and nothing saved: not valid, but the password is NOT deleted', async () => {
    await loggedIn();
    jest.spyOn(api, 'getApiClient').mockResolvedValue(client(HTML));
    const session = await checkExistingSession();
    expect(session).toMatchObject({ valid: false, error: { type: 'INVALID_RESPONSE' } });
    expect(await SecureStore.getItemAsync(SECURE_KEYS.PASSWORD)).toBe('secret');
  });
});
 
