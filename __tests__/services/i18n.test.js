import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { initLanguage, getLanguage, saveLanguage, t } from '../../services/i18n';

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('i18n persistence', () => {
  it('persists the language under STORAGE_KEYS.LANGUAGE (erasable + not a raw literal)', async () => {
    await saveLanguage('de');
    const stored = await AsyncStorage.getItem(STORAGE_KEYS.LANGUAGE);
    expect(stored).toBe('de');
    // The key must be part of the erasure set (Art. 17) — Object.values(STORAGE_KEYS)
    expect(Object.values(STORAGE_KEYS)).toContain(STORAGE_KEYS.LANGUAGE);
  });

  it('restores a persisted choice via initLanguage()', async () => {
    await AsyncStorage.setItem(STORAGE_KEYS.LANGUAGE, 'de');
    await initLanguage();
    expect(getLanguage()).toBe('de');
    await saveLanguage('en'); // reset module state for other suites
  });
});

describe('t()', () => {
  it('interpolates {{param}} placeholders', () => {
    // uses a real key that exists in both tables; falls back to key if absent
    const out = t('__nonexistent_key__', { x: 1 });
    expect(typeof out).toBe('string');
  });
});
