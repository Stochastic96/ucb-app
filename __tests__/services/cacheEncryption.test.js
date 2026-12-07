// The Stud.IP cache is encrypted at rest (services/cache.js): AsyncStorage only ever
// holds ciphertext, the key lives in expo-secure-store, and logout destroys the key.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { setCache, getCache, getStaleCacheData, getCacheTimestamp, forgetCacheKey } from '../../services/cache';
import { logout } from '../../services/auth';
import { SECURE_KEYS } from '../../constants/secureKeys';

const COURSES = [{ id: 'c1', title: 'Thermodynamik für Anfänger', lecturerName: 'Prof. Müller' }];

beforeEach(async () => {
  await AsyncStorage.clear();
  SecureStore.__store.clear();
  forgetCacheKey();
});

it('round-trips data, including non-ASCII text', async () => {
  await setCache('courses', COURSES);
  expect((await getCache('courses', 60_000)).data).toEqual(COURSES);
  expect((await getStaleCacheData('courses')).data).toEqual(COURSES);
  expect(await getCacheTimestamp('courses')).toBeInstanceOf(Date);
});

it('stores only ciphertext on disk, and the key only in the secure store', async () => {
  await setCache('courses', COURSES);
  const raw = await AsyncStorage.getItem('ucb_courses');
  expect(raw.startsWith('enc1:')).toBe(true);
  expect(raw).not.toMatch(/Thermodynamik|Müller|lecturerName/);
  expect(SecureStore.__store.get(SECURE_KEYS.CACHE_KEY)).toMatch(/^[0-9a-f]{64}$/);
});

it('uses a fresh nonce for every write', async () => {
  await setCache('courses', COURSES);
  const first = await AsyncStorage.getItem('ucb_courses');
  await setCache('courses', COURSES);
  expect(await AsyncStorage.getItem('ucb_courses')).not.toBe(first);
});

it('an entry copied under another name does not decrypt', async () => {
  await setCache('courses', COURSES);
  await AsyncStorage.setItem('ucb_news', await AsyncStorage.getItem('ucb_courses'));
  expect(await getStaleCacheData('news')).toBeNull();
});

it('a tampered entry is a cache miss, not a crash', async () => {
  await setCache('courses', COURSES);
  const raw = await AsyncStorage.getItem('ucb_courses');
  const flipped = raw.slice(0, -4) + (raw.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
  await AsyncStorage.setItem('ucb_courses', flipped);
  expect(await getStaleCacheData('courses')).toBeNull();
});

it('migrates a plaintext entry left by an older build and stops storing it in clear', async () => {
  await AsyncStorage.setItem('ucb_courses', JSON.stringify({ data: COURSES, timestamp: Date.now() }));
  expect((await getStaleCacheData('courses')).data).toEqual(COURSES);
  expect((await AsyncStorage.getItem('ucb_courses')).startsWith('enc1:')).toBe(true);
  expect((await getStaleCacheData('courses')).data).toEqual(COURSES);
});

it('after logout the key is gone, so anything left behind cannot be read', async () => {
  await setCache('courses', COURSES);
  const leftover = await AsyncStorage.getItem('ucb_courses');

  await logout();
  expect(SecureStore.__store.has(SECURE_KEYS.CACHE_KEY)).toBe(false);

  await AsyncStorage.setItem('ucb_courses', leftover); // e.g. survived the wipe
  expect(await getStaleCacheData('courses')).toBeNull();
});
