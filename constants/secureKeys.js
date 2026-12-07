// Single source of truth for all expo-secure-store key strings.
// Never use raw string literals for these keys elsewhere.
export const SECURE_KEYS = {
  USERNAME: 'username',
  PASSWORD: 'password',
  SESSION_CREATED: 'ucb_session_created',
  BIOMETRIC_ENABLED: 'ucb_secure_biometric_enabled',
  // Random 256-bit key that encrypts the Stud.IP cache in AsyncStorage (services/cache.js).
  // Deleted on logout / "Delete all data", which makes any leftover cache unreadable.
  CACHE_KEY: 'ucb_secure_cache_key',
};
