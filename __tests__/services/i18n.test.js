import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import * as i18n from '../../services/i18n';
import en from '../../constants/translations/en';

describe('English-only i18n', () => {
  it('exposes no language switching API', () => {
    // The EN/DE toggle was removed; a stray setter would mean a screen can still
    // put the app into a language that has no string table.
    expect(Object.keys(i18n).sort()).toStrictEqual(['t', 'useTranslation']);
  });

  it('resolves a key from the English table', () => {
    const [key, value] = Object.entries(en)[0];
    expect(i18n.t(key)).toBe(value);
  });

  it('falls back to the key itself when a string is missing', () => {
    expect(i18n.t('__nonexistent_key__')).toBe('__nonexistent_key__');
  });

  it('interpolates {{param}} placeholders, including repeats', () => {
    const key = Object.keys(en).find((k) => en[k].includes('{{'));
    if (key) {
      const param = /\{\{(\w+)\}\}/.exec(en[key])[1];
      expect(i18n.t(key, { [param]: 'X' })).not.toContain('{{');
    }
    expect(i18n.t('__a_{{x}}_and_{{x}}__', { x: '1' })).toBe('__a_1_and_1__');
  });

  it('renders a missing param as an empty string rather than "undefined"', () => {
    expect(i18n.t('__v_{{x}}__', { x: undefined })).toBe('__v___');
  });

  it('useTranslation returns t', () => {
    expect(i18n.useTranslation()).toBe(i18n.t);
  });
});

describe('legacy language key', () => {
  it('is still declared, so "Delete all data" erases an upgraded install\'s value', async () => {
    // An older build persisted a choice here. Nothing writes it now, but it must not
    // outlive an erasure request (Art. 17).
    await AsyncStorage.setItem(STORAGE_KEYS.LANGUAGE, 'de');
    expect(Object.values(STORAGE_KEYS)).toContain(STORAGE_KEYS.LANGUAGE);
    await AsyncStorage.multiRemove(Object.values(STORAGE_KEYS));
    expect(await AsyncStorage.getItem(STORAGE_KEYS.LANGUAGE)).toBeNull();
  });
});
