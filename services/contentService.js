import * as logger from './logger';

// Admin-managed campus content (Mensa menu, campus events, sports schedule, campus
// resources, semester calendar, guide content).
//
// Supabase was removed on 2026-11-09. Every dataset below now ships inside the app
// bundle as JSON under data/, so a read involves no network call, no API key, no
// remote cache and no third-party processor — which is also what the legal screens
// promise. The reads stay async and keep returning `{ data }` so screens and tests
// did not have to change when the backend went away.
//
// To change this content you edit the JSON in data/ and ship a new build (or an OTA
// update). There are deliberately no write functions any more: the admin panel was
// archived, and an app that cannot write has no table to protect with RLS.

// ── ISO week helper ─────────────────────────────────────────────
export function getISOWeekString(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

// ── Bundled dataset reader ──────────────────────────────────────
// `load` is a thunk so Metro resolves the require lazily and a malformed JSON file
// takes down one dataset rather than the whole module.
function fromBundle(name, load, empty = []) {
  try {
    const data = load();
    return { data: data ?? empty, isOffline: false };
  } catch (err) {
    logger.warn('ContentService', `Bundled dataset "${name}" could not be read`, {
      error: err?.message ?? err,
    });
    return { data: empty, isOffline: false, error: err };
  }
}

// ── MENSA ───────────────────────────────────────────────────────

// `week` is accepted for call-site compatibility (and to keep the signature stable if
// a live menu source ever returns): the bundle carries a single week.
export async function getMensaWeek(week = null) {
  return fromBundle('mensa_week', () => require('../data/mensa_week.json'), {});
}

// ── CAMPUS EVENTS ───────────────────────────────────────────────

export async function getCampusEvents() {
  return fromBundle('campus_events', () => require('../data/events_campus.json'));
}

// ── SPORTS SCHEDULE ─────────────────────────────────────────────

export async function getSportsSchedule() {
  return fromBundle('sports_schedule', () => require('../data/events_sports.json'));
}

// ── CAMPUS RESOURCES ────────────────────────────────────────────

export async function getCampusResources() {
  return fromBundle('campus_resources', () => require('../data/campus_resources.json'));
}

// ── SEMESTER CALENDAR ───────────────────────────────────────────

export async function getSemesterCalendar() {
  return fromBundle(
    'semester_calendar',
    () => require('../data/semester_calendar.json'),
    { current: '', semesters: [] }
  );
}

// ── GUIDE CONTENT ───────────────────────────────────────────────

const GUIDE_DATASETS = {
  emergency: () => require('../data/guide_emergency.json'),
  checklist: () => require('../data/guide_checklist.json'),
  glossary: () => require('../data/guide_glossary.json'),
  phrases: () => require('../data/guide_phrases.json'),
  faq: () => require('../data/guide_faq.json'),
  contacts: () => require('../data/guide_contacts.json'),
  offices: () => require('../data/guide_offices.json'),
  work: () => require('../data/guide_work.json'),
  health: () => require('../data/guide_health.json'),
  accommodation: () => require('../data/guide_accommodation.json'),
  bureaucracy: () => require('../data/guide_bureaucracy.json'),
  language: () => require('../data/guide_language.json'),
  rights: () => require('../data/guide_rights.json'),
  buildings: () => require('../data/buildings.json'),
};

export async function getGuideContent(category) {
  const load = GUIDE_DATASETS[category];
  if (!load) {
    logger.warn('ContentService', 'Unknown guide category requested', { category });
    return { data: [], isOffline: false };
  }
  return fromBundle(`guide_${category}`, load);
}
