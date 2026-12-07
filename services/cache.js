import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { Buffer } from 'buffer';
import { STORAGE_KEYS } from '../constants/storageKeys';
import { SECURE_KEYS } from '../constants/secureKeys';

const PREFIX = 'ucb_';

// ── Encryption at rest ──────────────────────────────────────────
// Stud.IP data (profile, courses, calendar, news, files lists) is cached in
// AsyncStorage, which is a plain file on the device. Every entry written through this
// module is sealed with XChaCha20-Poly1305 under a random 256-bit key that lives in
// expo-secure-store (Keychain / Keystore, this device only). The cache key name is the
// associated data, so an entry cannot be swapped under another name. Logout deletes the
// key, which leaves any ciphertext that survived the wipe unreadable.
//
// User-owned data (deadlines, exam plans, settings, …) is NOT written through here and
// stays as it was.
const ENC_PREFIX = 'enc1:';
const NONCE_BYTES = 24;
// UTF-8 via the buffer polyfill (pure JS): Hermes is not guaranteed to ship TextDecoder,
// which @noble/ciphers' own text helpers rely on.
const toBytes = (str) => new Uint8Array(Buffer.from(str, 'utf8'));
const fromBytes = (bytes) => Buffer.from(bytes).toString('utf8');

const SECURE_OPTS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

let _keyPromise = null;

async function loadOrCreateKey() {
  const stored = await SecureStore.getItemAsync(SECURE_KEYS.CACHE_KEY);
  if (typeof stored === 'string' && /^[0-9a-f]{64}$/.test(stored)) {
    return new Uint8Array(Buffer.from(stored, 'hex'));
  }
  const key = new Uint8Array(Crypto.getRandomBytes(32));
  await SecureStore.setItemAsync(SECURE_KEYS.CACHE_KEY, Buffer.from(key).toString('hex'), SECURE_OPTS);
  return key;
}

function getKey() {
  if (!_keyPromise) {
    _keyPromise = loadOrCreateKey().catch((err) => {
      _keyPromise = null; // let the next call try again
      throw err;
    });
  }
  return _keyPromise;
}

// Drop the in-memory key (logout deletes the stored one).
export function forgetCacheKey() {
  _keyPromise = null;
}

async function seal(name, value) {
  const key = await getKey();
  const nonce = new Uint8Array(Crypto.getRandomBytes(NONCE_BYTES));
  const sealed = xchacha20poly1305(key, nonce, toBytes(name)).encrypt(toBytes(value));
  return ENC_PREFIX + Buffer.concat([Buffer.from(nonce), Buffer.from(sealed)]).toString('base64');
}

async function open(name, raw) {
  const bytes = new Uint8Array(Buffer.from(raw.slice(ENC_PREFIX.length), 'base64'));
  const key = await getKey();
  const nonce = bytes.subarray(0, NONCE_BYTES);
  const sealed = bytes.subarray(NONCE_BYTES);
  return fromBytes(xchacha20poly1305(key, nonce, toBytes(name)).decrypt(sealed));
}

// Returns the parsed `{ data, timestamp }` entry, or null. An entry that does not
// decrypt (key deleted or replaced, tampered file) is a cache miss. A plaintext entry
// left by an older build is re-written encrypted on first read.
async function readEntry(key) {
  const name = PREFIX + key;
  const raw = await AsyncStorage.getItem(name);
  if (!raw) return null;
  if (raw.startsWith(ENC_PREFIX)) return JSON.parse(await open(name, raw));
  const entry = JSON.parse(raw);
  try {
    await AsyncStorage.setItem(name, await seal(name, raw));
  } catch {
    await AsyncStorage.removeItem(name).catch(() => {});
  }
  return entry;
}

// Keys that must never be wiped by clearAllCache — user-owned personal data and preferences.
// Clearing these without explicit consent would violate DSGVO Art. 5(1)(f) (integrity principle).
export const NON_CACHE_KEYS = new Set([
  STORAGE_KEYS.SETTINGS,           // app preferences (notifications, biometric lock)
  STORAGE_KEYS.NEWS_LAST_SEEN,     // reading position — user preference, not Stud.IP cache
  STORAGE_KEYS.DEADLINES,          // user-created deadline data
  STORAGE_KEYS.EXAM_REGISTRATIONS, // user-set exam registration status
  STORAGE_KEYS.EXAM_PLANS,         // user-created exam detail plans
  STORAGE_KEYS.GOING_STATE,        // user RSVP state for events and sports
  STORAGE_KEYS.FACT_STATE,         // daily fact-of-the-day reveal counter + seen list
  STORAGE_KEYS.OFFLINE_QUEUE,      // pending notification side-effects — user-intent data
  STORAGE_KEYS.GUIDE_CHECKLIST,    // user's ticked guide-checklist items — must survive cache clear
  STORAGE_KEYS.ONBOARDED,          // first-run onboarding completion — must survive cache clear
  STORAGE_KEYS.FIRST_STEPS,        // "Getting started" checklist progress — user-owned
  STORAGE_KEYS.LOGS,               // centralized diagnostic logs — must survive cache clear to enable log tracking
]);

export async function setCache(key, data) {
  const name = PREFIX + key;
  const entry = JSON.stringify({ data, timestamp: Date.now() });
  await AsyncStorage.setItem(name, await seal(name, entry));
}

export async function getCache(key, ttlMs) {
  try {
    const entry = await readEntry(key);
    if (!entry) return null;
    const { data, timestamp } = entry;
    if (Date.now() - timestamp > ttlMs) return null;
    return { data, isCached: true, lastUpdated: new Date(timestamp) };
  } catch {
    return null;
  }
}

export async function clearCache(key) {
  await AsyncStorage.removeItem(PREFIX + key);
}

export async function clearAllCache() {
  const keys = await AsyncStorage.getAllKeys();
  const ucbKeys = keys.filter((k) => k.startsWith(PREFIX) && !NON_CACHE_KEYS.has(k));
  await AsyncStorage.multiRemove(ucbKeys);
}

export async function getCacheTimestamp(key) {
  try {
    const entry = await readEntry(key);
    return entry ? new Date(entry.timestamp) : null;
  } catch {
    return null;
  }
}

// Like getCache but ignores TTL — returns stale data when offline
export async function getStaleCacheData(key) {
  try {
    const entry = await readEntry(key);
    if (!entry) return null;
    const { data, timestamp } = entry;
    return { data, isCached: true, isStale: true, lastUpdated: new Date(timestamp) };
  } catch {
    return null;
  }
}
