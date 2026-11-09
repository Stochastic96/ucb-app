import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getISOWeekString,
  getCampusEvents,
  getSportsSchedule,
  getCampusResources,
  getMensaWeek,
  getSemesterCalendar,
  getGuideContent,
} from '../../services/contentService';

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('getISOWeekString', () => {
  it('formats the ISO week for a known date', () => {
    // 2024-01-04 falls in ISO week 01 of 2024
    expect(getISOWeekString(new Date('2024-01-04T12:00:00Z'))).toBe('2024-W01');
  });

  it('handles a mid-year week', () => {
    // 2024-03-13 is in ISO week 11
    expect(getISOWeekString(new Date('2024-03-13T12:00:00Z'))).toBe('2024-W11');
  });

  it('pads single-digit week numbers to two digits', () => {
    const wk = getISOWeekString(new Date('2024-01-04T12:00:00Z'));
    expect(wk).toMatch(/-W\d{2}$/);
  });
});

describe('bundled campus content', () => {
  it('serves campus events from the bundle in the shape the screens expect', async () => {
    const { data, isOffline } = await getCampusEvents();
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBeGreaterThan(0);
    expect(data[0]).toMatchObject({
      id: expect.any(String),
      title: expect.any(String),
      category: expect.any(String),
    });
    // Bundled content is always available, so a read is never a degraded one.
    expect(isOffline).toBe(false);
  });

  it('serves the sports schedule with day and start time', async () => {
    const { data } = await getSportsSchedule();
    expect(data.length).toBeGreaterThan(0);
    expect(data[0]).toMatchObject({
      day: expect.any(String),
      startTime: expect.any(String),
      sport: expect.any(String),
    });
  });

  it('serves campus resources', async () => {
    const { data } = await getCampusResources();
    expect(data.length).toBeGreaterThan(0);
    expect(data[0].id).toEqual(expect.any(String));
  });

  it('serves the mensa week as an object, not a list', async () => {
    const { data } = await getMensaWeek();
    expect(Array.isArray(data)).toBe(false);
    expect(data).toHaveProperty('days');
  });

  it('serves the semester calendar with a current semester and a list', async () => {
    const { data } = await getSemesterCalendar();
    expect(data).toHaveProperty('current');
    expect(Array.isArray(data.semesters)).toBe(true);
  });
});

describe('getGuideContent', () => {
  it('serves every category the Guide screen can open', async () => {
    const categories = [
      'emergency', 'checklist', 'glossary', 'phrases', 'faq', 'contacts',
      'offices', 'work', 'health', 'accommodation', 'bureaucracy', 'language',
      'rights', 'buildings',
    ];
    for (const category of categories) {
      const { data } = await getGuideContent(category);
      expect(data).toBeDefined();
    }
  });

  it('returns an empty list for an unknown category instead of throwing', async () => {
    const { data } = await getGuideContent('not_a_category');
    expect(data).toStrictEqual([]);
  });
});

describe('no remote dependency', () => {
  // The old implementation mirrored Supabase responses into ucb_remote_* keys, which
  // "Delete all data" (Object.values(STORAGE_KEYS)) never erased. Bundled content must
  // not write anything to storage at all.
  it('writes nothing to AsyncStorage', async () => {
    await Promise.all([getCampusEvents(), getSportsSchedule(), getGuideContent('faq')]);
    const keys = await AsyncStorage.getAllKeys();
    expect(keys).toStrictEqual([]);
  });

  it('exposes no write functions', () => {
    // eslint-disable-next-line global-require
    const mod = require('../../services/contentService');
    const writers = Object.keys(mod).filter((k) => /^(upsert|delete)/.test(k));
    expect(writers).toStrictEqual([]);
  });
});
