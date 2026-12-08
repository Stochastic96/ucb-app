# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## About

UCB Navigator is an Expo 54 / React Native app for international students at Hochschule Trier (Germany). It integrates with **Stud.IP** (the university's LMS) via its JSON:API. Admin-managed campus content (Mensa, events, sports, resources, calendar, guide) ships **inside the app bundle** as JSON in `data/`, so the app has no backend of its own at all. **The UI ships in English only** (the EN/DE toggle was removed 2026-11-09; the German legal screens stay German because the law requires it). **The app contains no analytics, tracking or advertising code of any kind — this is a hard product decision (2026-07-27); never reintroduce tracking.** The app slug is `ucb-navigator`; the actual university is Hochschule Trier, not UC Berkeley — the name is historical.

## Commands

```bash
# Development (Expo Go — no native build needed)
npm start             # expo start --go

# Web (browser, limited native features)
npm run web           # expo start --web

# Native builds (requires Dev Client APK installed on device)
npm run android       # expo run:android
npm run ios           # expo run:ios

# Tests (Jest + jest-expo)
npm test              # run the whole suite once
npm run test:watch    # watch mode
npm run test:coverage # with coverage report
npx jest __tests__/services/news.test.js        # a single test file
npx jest -t "syncUnreadNewsCount"               # tests matching a name

# CORS proxy for Stud.IP in local dev (if needed)
npm run proxy         # node scripts/studip-proxy.js  (port 3001)

# EAS cloud builds  (three profiles: development, preview, production)
eas build --platform android --profile development
eas build --platform android --profile preview
eas build --platform android --profile production
```

**`npm install` in this repo needs `--legacy-peer-deps`** — a pre-existing Babel 7/8 ERESOLVE conflict between the `@babel/plugin-transform-*` devDependencies and `babel-preset-expo`. This is the first thing a fresh clone hits.

The three EAS profiles differ in output, not just versioning: `development` builds the Dev Client (`developmentClient: true`, internal distribution); **`preview` is the installable Android APK** (`buildType: "apk"`, internal distribution) — this is the profile to use for hand-distributed test builds; **`production` builds a Play Store AAB** (`buildType: "app-bundle"`, `distribution: "store"`, `autoIncrement: true`) and is *not* directly installable. `eas.json` also declares `cli.appVersionSource: "remote"` (version codes live on EAS, not in `app.json`) and a `submit.production.android` block pointing at `./pc-api-key.json` — the Google Play service-account key, gitignored and never committed. All three profiles share the single `EXPO_PUBLIC_STUDIP_BASE_URL` env var defined in `eas.json`.

There is a Jest test suite of **43 suites / 447 tests** (config inline in `package.json`, `preset: jest-expo`, global setup in `jest.setup.js`) covering `utils/`, `services/`, `theme/`, `components/`, `constants/colors.js`, and a handful of `screens/` render/behaviour tests. The Stud.IP layer is the most heavily covered part: `api`/`apiRetry`, `courses`, `courseSemesters`, `courseLecturers`, `courseColors`, `courseFields`, `courseIds`, `courseErrors`, `semesters`, `events`, `newsFeeds`, `sessionCache` — see the `__tests__/` tree (mirrors the source layout). Coverage is collected from `utils/`, `services/`, `theme/`, `components/`, `constants/colors.js` (`collectCoverageFrom`) — screens are tested but not counted. No linter is configured. `jest.setup.js` mocks AsyncStorage (in-memory), `expo-secure-store` (in-memory; a suite's own `jest.mock` still wins) and `expo-crypto` (`getRandomBytes` from Node's `crypto`), stubs `@expo/vector-icons` with Text-based icons (it's bundler-provided and unresolvable under Jest), and silences `console`. When adding modules, prefer pure/testable helpers and add a matching test under `__tests__/`.

The codebase is plain JavaScript (`.js` files throughout); `tsconfig.json` and TypeScript dev dependencies are present but only for editor type-checking support — do not create `.ts`/`.tsx` files.

## Local Development Setup

1. Clone the repo and run `npm install --legacy-peer-deps`
2. Create a `.env` file in the project root (see Environment Variables section below)
3. Run `npm start` to launch Expo Go
4. Scan the QR code with Expo Go on your device (iOS/Android)

**Expo Go limitations**: WebView (Mensa screen), and navigation-heavy features work in Expo Go, but standalone builds require the Dev Client APK installed on the device (`expo-dev-client` is a dependency). The Mensa WebView is the one feature that genuinely needs a Dev Client / EAS build — it degrades to "Open in Browser" rather than crashing. The app uses `newArchEnabled: true` (React Native New Architecture) — ensure your Expo CLI version matches `expo@~54.0.35` or higher.

**Native project folders are generated, not tracked**: `/ios` and `/android` are gitignored (see `.gitignore`). An `ios/` prebuild may exist locally — `expo prebuild` / `npm run ios` regenerates it from `app.json`, so never hand-edit files there and expect them to survive. **The iOS 27 SDK refuses to launch an app without the UIScene life cycle**: `app.json`'s `ios.infoPlist.UIApplicationSceneManifest` names `SceneDelegate`, and `plugins/withLocalIosBuild.js` generates `ios/UCB/SceneDelegate.swift` (adds it to the Xcode project and removes AppDelegate's own window). Without the generated class a Release build opens to a black screen. A **Debug** build on the device crashes at launch (`expo-dev-launcher` looks for a window in `didFinishLaunching`, before the scene exists), so run Release from Xcode; `prebuild --clean` resets the scheme to Debug.

**Navigation is React Navigation v6** (`@react-navigation/native@^6`, `bottom-tabs@^6`, `native-stack@^6`) — not v7. Check v6 docs before using APIs from newer examples.

**Debugging**: Enable remote debugging in Expo Go settings, or check logs via `npm start` terminal. Error logs are persisted to AsyncStorage (`ucb_logs`) and queryable via the logger service; device logs are accessible via `adb logcat` (Android) or Xcode (iOS).

## Environment Variables

All env vars are prefixed `EXPO_PUBLIC_` and embedded at EAS build time via `eas.json`. For local dev, create a `.env` file:

```
EXPO_PUBLIC_STUDIP_BASE_URL=https://studip.hochschule-trier.de/jsonapi.php/v1
```

That is the only env var the app reads. No personal Stud.IP login is stored in code or config; the login screen ships empty.

The Stud.IP base URL can also be swapped to `http://localhost:3001` when running the local proxy.

## Architecture

### Auth & Session Flow

1. `App.js` → on mount, loads persisted settings from AsyncStorage (`ucb_settings`) and calls `services/auth.checkExistingSession()`.
2. `checkExistingSession` reads credentials from `expo-secure-store`, calls Stud.IP `/users/me` through `profile.loadMe()` (validated with `readResource`, and saved to the `profile` cache so the bootstrap that follows does not ask again), and returns the user profile. Sessions older than `SESSION_MAX_AGE` (7 days, `constants/config.js`) require re-login. On `AUTH_FAILED` it deletes credentials and returns `{ valid: false }`; on any `STALE_OK` type (`NO_INTERNET`, `SERVER_DOWN`, `RATE_LIMITED`, `INVALID_RESPONSE` — e.g. a captive portal answering with HTML) it falls back to a stale cached `profile` with a safe id and returns `{ valid: true }` so the user stays logged in; `isOffline` is `true` only for `NO_INTERNET`.
3. On success, `bootstrapSessionData()` (`services/bootstrap.js`) runs a filtering pipeline: fetch profile → fetch all courses → fetch all events for those courses → drop **cancelled** dates (`isCancelled`, from Stud.IP 6 `is-cancelled`) → derive `activeCourseIds` (events within 30 days past / 180 days future) → filter both courses and events to active only (`pickActive`) → fetch news. `hydrateStoreFromCache()` applies the same `pickActive` rule to the saved `events` list on a cold start. **The news step is non-fatal** — a failure there is logged and swallowed so the already-loaded courses/events survive and `dataReady` is still set. Stores results in the Zustand store. It does **not** clear `isOffline` itself — each service owns that flag, so a run that succeeded on saved data keeps the offline banner. Concurrent callers share one in-flight bootstrap via a `_inflightBootstrap` deduplication guard — only one `_runBootstrap` runs at a time; each run clears the guard only if it is still the current one (`track()`), so a forced refresh queued behind a finishing run can never be joined by a parallel third run.
4. `RootNavigator` gates on `useStore.isLoggedIn` — renders `LoginScreen` or `MainTabs`.

Credentials (username / password) are stored in `expo-secure-store` with `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` (prevents iCloud backup/restore to other devices) and also cached in-memory (`services/api.js` `_cachedUsername/_cachedPassword`) to avoid concurrent SecureStore races. Session age is tracked via the `ucb_session_created` SecureStore key.

### State Management

Single Zustand store in `store/useStore.js`. Key slices:
- **Auth**: `isLoggedIn`, `user`, `userId`. `setUser` is the only setter that logs in; services refresh the profile with `setProfile` (user + userId, never `isLoggedIn`), so a background refresh cannot log a user back in or skip the login gate.
- **Data**: `courses`, `events`, `news`, `unreadNewsCount`
- **Session hydration**: `isHydrating`, `dataReady`, `bootstrapError`, `lastSyncAt`
- **Tools**: `deadlines`, `examRegistrations`, `examPlans` (each persisted to a separate AsyncStorage key)
- **Events RSVP**: `goingEventIds`, `goingSportIds`
- **Deep-link**: `pendingMapBuilding` (Timetable → Map navigation)
- **Sidebar**: `sidebarOpen` (global overlay `<Sidebar />` rendered in `App.js`)
- **Offline**: `isOffline` — set to `false` on successful bootstrap, read by `<OfflineBanner />` (shown globally when `true`); `offlineQueueSize` mirrors the offline queue length for UI visibility
- **Onboarding**: `onboarded` — first-run welcome flow completed (persisted at `STORAGE_KEYS.ONBOARDED`, resolved in `App.js` before first render)
- **Current semester**: `currentSemester` — set from Stud.IP `/semesters` during bootstrap; `null` until hydrated.
- **Settings**: `settings: { notificationsEnabled, biometricLockEnabled, themePreference }` — booleans default `false` (opt-in); `themePreference` defaults `'light'`. Persisted to AsyncStorage `ucb_settings` on change in `SettingsScreen.js`; loaded back in `App.js` on mount. `clearUser()` resets the data slices (`deadlines`, `examRegistrations`, `examPlans`, `goingEventIds`, `goingSportIds`) along with auth/session state.

### Navigation Structure

```
RootNavigator (NativeStack — navigation/RootNavigator.js)
├── Onboarding / Login (unauthenticated branch — Onboarding first, Login once `store.onboarded`)
└── Main → MainTabs (BottomTabs, lazy=false)
    ├── Home
    ├── Tools → ToolsStack (NativeStack)
    │   ├── ToolsHome, Timetable (`screens/timetable/`), Mensa (`screens/mensa/` — WebView loading mensa.campus-company.eu; falls back to "Open in Browser" in Expo Go), SemesterCalendar (`screens/calendar/`)
    │   ├── CampusResources, PlannerList, AddDeadline
    │   ├── ExamTracker, ExamPlanner
    │   ├── CampusPlatforms  (screens/collaboration/CampusPlatformsScreen.js)
    │   └── WasteGuide  (screens/waste/)
    ├── Guide → GuideStack (NativeStack)
    │   ├── GuideHome, GuideDetail
    └── Map
    + RootNavigator also owns: Profile, Settings, NewsFeed,
      CoursesList, CourseDetail (registered directly — no separate stack),
      EventsList → EventsStack (navigation/EventsStack.js),
      FactOfTheDay (screens/facts/FactScreen.js), WelcomeTour (OnboardingScreen in replay mode), Impressum, Datenschutz,
      PrivacyPolicy (screens/legal/PrivacyPolicyScreen.js), LegalNotice (screens/legal/LegalScreen.js)
```

`screens/debug/DebugScreen.js` exists for log/cache inspection but is **not** wired into any navigator — reach it only by temporarily registering a route or via a dev shortcut.

**Important**: `lazy={false}` on `MainTabs` pre-renders all tabs so nested stacks are initialised before programmatic navigation. Tab press listeners always reset to the root screen of each stack (`ToolsHome`, `GuideHome`) so users can never get stranded.

`navigation/navigationRef.js` exports a `navigationRef` that is passed to `NavigationContainer` in `App.js`, enabling programmatic navigation outside React components. Currently used by the `pendingMapBuilding` deep-link flow (Timetable → Map).

**Navigation Patterns — useNavigation() vs navigationRef**:
- **Never call `useNavigation()` in overlays or components rendered outside the navigator tree** (e.g., modals in `App.js`). The hook throws `"Couldn't find a navigation object"` when the navigation context has not fully initialized, causing the app to crash on cold start (especially in standalone builds where context initialization is slower than in Expo Go).
- For components rendered at the root level (e.g. overlays in `App.js`), accept a callback prop and use `navigationRef.current?.navigate(...)` from the parent instead of `useNavigation()`.

### Data Layer

**Stud.IP (LMS)** — `services/api.js`
- Raw `fetch`-based client with Basic Auth, 10 s timeout, JSON:API `Accept` header. Basic Auth is supported by Stud.IP core, but note that Shibboleth/MFA installs can disable it.
- **`getAllPages(client, path)` — use this for every collection read.** The Stud.IP JSON:API pages everything with `page[offset]`/`page[limit]` and a **default limit of 30**, so an unpaginated read silently truncates. It prefers `meta.page.total`; with no total, a page shorter than `PAGE_LIMIT` ends the walk and an absent `links.next` only counts when the document actually has a `links` object (treating a *missing* `links` as "done" truncated at 30 again). Stops at `MAX_PAGES` (20).
- **`readCollection(response)` / `readResource(response)` — use these instead of `response.data.data ?? []`.** An expired session answers with the HTML login page; without a shape guard that HTML reads as "no results" and gets cached as real data.
- `studipId(value)` / `isStudipId(value)` — validate an id before interpolating it into a request path.
- `classifyError()` maps HTTP/network errors to typed objects: `AUTH_FAILED` (401/403), `RATE_LIMITED` (429), `SERVER_DOWN` (5xx), `NO_INTERNET` (network/abort), `NO_CREDENTIALS`, `INVALID_RESPONSE` (non-JSON:API body or `SyntaxError`), `INVALID_ID`, `UNKNOWN`.
- A 429 carries `Retry-After`; `requestJson` honours it for **one** retry (seconds or HTTP date, capped at 5 s) before the error reaches the caller.
- `staleOrThrow(err, cacheKey, source, module)` — the shared read tail. Logs without ids or paths, flags offline, and serves stale cache for the `STALE_OK` types (`NO_INTERNET`, `SERVER_DOWN`, `RATE_LIMITED`, `INVALID_RESPONSE`). **`AUTH_FAILED` and `INVALID_ID` are deliberately excluded** — a rejected password must never be papered over with the previous user's cache.
- `services/courses.js`, `services/events.js`, `services/news.js`, `services/profile.js` each wrap `getApiClient()`.
- `services/courses.js` exports:
  - `fetchCourses(userId, force)` — paginates `/users/{id}/course-memberships?include=course` (falling back to `/users/{id}/courses` **only on 404**), caches ALL courses unfiltered, then applies the semester filter, colours and lecturer names on read.
  - `fetchSemesters(force)` / `pickCurrentSemester(semesters, now)` / `fetchCurrentSemester(force)` — **an empty semester list is never cached or served** (it would leave every course unfiltered for the 7-day TTL). When no semester list can be obtained at all, `selectCurrentCourses` returns every course and the only backstop is bootstrap's event window (`deriveActiveCourseIds`). Otherwise: `/semesters` exposes `title`/`description`/`start`/`end` as **ISO 8601** (there is no `begin` attribute). `pickCurrentSemester` takes the running semester, else the most recently started one (so the term break still resolves), else `is-current`.
  - `selectCurrentCourses(courses, semesters, now)` — **pure**; returns `{ current, courses }`. On the courses schema `start-semester`/`end-semester` are **relationships, not attributes**, so the semester title is resolved from the semester list. `runsInSemester` is biased towards keeping a course it cannot judge: one course too many is clutter, one missing course is a missed deadline.
  - `assignCourseColors(courses)` — colour per course from an FNV-1a hash of its id, **not** the array index, so the timetable does not repaint when Stud.IP changes the order.
  - `fetchCourseLecturers(courseId)` / `withLecturerNames(courses, { cacheOnly })` — courses and events carry **no** `formatted-name`, so lecturer names come from `/courses/{id}/memberships?filter[permission]=dozent&include=user`, ordered by `position` and cached for 7 days. If an install ignores the filter, **no** names are kept rather than participant names.
  - `fetchCourseDetail(courseId)`, `fetchCourseFiles(courseId)`, `fetchCourseAnnouncements(courseId)` — used by `CourseDetailScreen`. `file-refs` expose **`filesize`** (not `size`); the download link is looked for in `meta['download-url']`, `meta['download-link']`, `links['content-url']` and `attributes['download-url']` (the spelling varies by version) and is resolved only against `STUDIP_ORIGIN`. `is-downloadable: false`, or no trusted candidate, renders a disabled row — do **not** "fix" that by constructing a `/file-refs/{id}/content` URL, which needs Basic Auth in an external browser.
- `services/news.js` — four feeds: `/users/{id}/news` (personal), **`/studip/news`** (system-wide; `/news` is the user's OWN feed and is only a fallback when `/studip/news` answers **404**), and `/courses/{id}/news` per course. The news schema exposes **`title`/`content`/`publication-start`** (`topic`/`body`/`date` are legacy fallbacks). `normalizeNewsItems` collapses duplicates **on the Stud.IP news id** and keeps the most specific feed — keying on `sourceKey:id` let one announcement appear three times and inflated the unread badge. `fetchNews` runs all sources in one queue (max 3 parallel), skips a source answering 403/404, drops items without a safe id, keeps the saved announcements of every source it could not refresh, writes the cache only when at least one source answered, and otherwise never throws — **except** on `AUTH_FAILED`/`NO_CREDENTIALS`, where it stops asking the remaining sources and throws.
- `services/events.js` — `/courses/{id}/events`; `course-events` expose `title`/`description`/`start`/`end`/`categories`/`location` plus **`is-cancelled`** on Stud.IP 6. `fetchAllEvents` stops asking the remaining courses once one reports `AUTH_FAILED`/`NO_CREDENTIALS`, skips a single 403 course, throws when *every* course failed, and does **not** write the store (bootstrap trims first). `fetchAllEvents(courses, force, { userId })` prefers **`/users/{id}/events`** — the whole calendar in ONE request — attributing each date to its course through the `owner` relationship, and falls back to the per-course fan-out only when that route 404s or holds no course dates. Both paths save the result under the `events` key, which is the only key `hydrateStoreFromCache()` reads (the per-course path also keeps its `events_<id>` keys for per-course TTL and stale fallback); a test guards that the fallback writes `events` too, otherwise a cold start on an install without `/users/{id}/events` shows an empty timetable. Dates whose owner is not in `courses` are dropped (a course outside the semester, or a personal calendar entry).
- `services/auth.js` exports `logout()` — clears in-memory credential cache, deletes all three SecureStore keys, wipes the async cache, and calls `useStore.getState().clearUser()`. Called from Profile, Settings, and Sidebar screens.

**Caching** — `services/cache.js`
- AsyncStorage with `ucb_` prefix, TTL-based (`constants/config.js` `CACHE_TTL`).
- **Encrypted at rest.** Every `setCache` entry is sealed with XChaCha20-Poly1305 (`@noble/ciphers`, pure JS) under a random 256-bit key kept in `expo-secure-store` as `SECURE_KEYS.CACHE_KEY`; the cache key name is the associated data, and each write uses a fresh 24-byte nonce from `expo-crypto`. On disk an entry is `enc1:<base64(nonce‖ciphertext)>`. An entry that fails to decrypt is a cache miss; a plaintext entry from an older build is re-written encrypted on first read. `logout()` deletes the key (`forgetCacheKey()` drops the in-memory copy), so any ciphertext that survives is unreadable. UTF-8 goes through the `buffer` polyfill, not `TextEncoder`/`TextDecoder` (Hermes is not guaranteed to have `TextDecoder`). **Only the Stud.IP cache is encrypted** — user-owned keys (deadlines, exam plans, settings, logs) are written directly and stay plaintext, which is what the legal screens say.
- `getStaleCacheData()` returns expired data for offline fallback (ignores TTL).
- `clearAllCache()` wipes all `ucb_*` keys **except** the `NON_CACHE_KEYS` set (the authoritative list lives in `cache.js`): `SETTINGS`, `NEWS_LAST_SEEN`, `DEADLINES`, `EXAM_REGISTRATIONS`, `EXAM_PLANS`, `GOING_STATE`, `FACT_STATE`, `OFFLINE_QUEUE` (`ucb_offline_q`), `GUIDE_CHECKLIST`, `ONBOARDED`, `FIRST_STEPS`, `LOGS` (`ucb_logs`). These are user-owned/diagnostic data that must not be silently deleted (DSGVO Art. 5(1)(f)). `NON_CACHE_KEYS` is exported so tests can assert against it. **When adding a new user-owned AsyncStorage key, declare it in `STORAGE_KEYS` and add it to `NON_CACHE_KEYS` too** — otherwise a cache clear silently deletes it, and (if it is not in `STORAGE_KEYS`) "Delete all data" silently *fails* to delete it. Both directions are guarded by the erasure tests in `__tests__/screens/LegalScreens.test.js`.

**Bundled campus content** — `services/contentService.js`
- Admin-managed content (Mensa menu, campus events, sports schedule, campus resources, semester calendar, guide content) ships **inside the app** as JSON in `data/`. There is no remote content database, no API key and no remote cache.
- Reads are `getMensaWeek(week)`, `getCampusEvents()`, `getSportsSchedule()`, `getCampusResources()`, `getSemesterCalendar()`, `getGuideContent(category)`. They are `async` and return `{ data, isOffline: false }`; only `getCampusEvents`/`getSportsSchedule` currently have callers (Home, Events).
- **There are no write functions.** To change this content, edit the JSON in `data/` and ship a build or OTA update. A test asserts that no `upsert`/`delete` export reappears and that a read writes nothing to AsyncStorage.
- **Updating campus events / sports hall times**: edit `data/events_campus.json` or `data/events_sports.json` (and the `events_sports_note` validity date in `constants/translations/en.js`), run `npm test`, then ship an OTA update (`eas update`) or a new build.

### Content & Guide Data

Guide content lives in `data/guide_*.json` files (14 categories: accommodation, bureaucracy, buildings, checklist, contacts, emergency, faq, glossary, health, language, offices, phrases, rights, work) and is read through `contentService.getGuideContent(category)`. Buildings data (`data/buildings.json`) drives both the Guide buildings section and the Map screen. Checklist tick state persists to `STORAGE_KEYS.GUIDE_CHECKLIST` (in `NON_CACHE_KEYS`) from `GuideDetailScreen`.

`utils/campusContent.js` — campus event and sports schedule helpers:
- `normalizeDayName(value)` — maps German day names (montag, dienstag …) to English equivalents and vice versa.
- `isCampusEventRecurring(event)` — true when `isRecurring` or `recurringDay` is set (weekly events vs. one-time dates).
- `isCampusEventActiveOnDate(event, date)`, `isCampusEventPast(event, date)` — date-range checks respecting the recurring/one-time distinction.
- `getTodayCampusEvents(events, date)`, `getUpcomingCampusEvents(events, count, date)` — filtered + sorted lists for the Home screen.
- `getSportsForDate(entries, date)`, `groupSportsByDay(entries)` — filter and group sports schedule entries by day name.
- `buildCampusEventSections(events)` — returns `[{ title, data }]` sections grouped by calendar month (for SectionList).
- `DAY_ORDER` — Mon–Sun array used for consistent day ordering throughout the app.

Other bundled JSON fallbacks in `data/`: `campus_resources.json`, `events_campus.json`, `events_sports.json`, `mensa_week.json`, `semester_calendar.json` — all follow the same contentService offline-first pattern.

### Fact of the Day

A daily sustainability-trivia feature (fits the Umwelt-Campus identity).
- `data/facts.json` — ~37 curated facts shaped `{ id, category, emoji, en: { hook, fact }, source, sourceName }`. **Bilingual-ready** via per-language keys (only `en` is populated today; `getFactCopy(fact, lang)` falls back to English). This is a **bundled-only** dataset loaded directly by `services/facts.js` — it is *not* read through `contentService`.
- `services/facts.js` — `getDailyFact()` deterministically picks one fact per local calendar day (stable for everyone that day). A **3-reveals-per-day** allowance (`MAX_REVEALS`) lets the user draw new unseen facts via the screen's "Next" button; it resets at local midnight (`msUntilReset`). State `{ date, revealCount, seenIds }` persists to `STORAGE_KEYS.FACT_STATE` (`ucb_fact_state`), which is in `cache.js`'s `NON_CACHE_KEYS` so a cache clear never resets the allowance.
- `screens/facts/FactScreen.js` (RootNavigator route `FactOfTheDay`) — single card that cycles all facts in place: built-in `Animated` entrance per fact, `expo-haptics` on reveal/lock, category-coloured gradient (`FACT_CATEGORY_COLORS` in `constants/colors.js`), source out-links via `expo-web-browser`, reveals-left dots, and a locked countdown once the daily allowance is spent.
- `HomeScreen.js` shows the day's hook in a "Did you know?" teaser that opens the screen. Category chip labels are `fact_cat_*` translation keys.

### Waste Guide

A "where does it go?" waste-sorting lookup for Landkreis Birkenfeld (deliberately **not** gamified — no streaks/quiz/progress, per product decision).
- `data/waste_bins.json` — 9 disposal destinations (gelber_sack, papier, bio, restmuell, glas, pfand, sondermuell, sperrmuell, altkleider) with real-world bin `color`/`onColor`, Ionicon, and bilingual copy (`en`/`de`: name, tagline, belongs[], never[], howto). `howto` texts reference district practice (AWB pickup, Schadstoffmobil, Wertstoffhof) — review against the current AWB Abfallratgeber yearly.
- `data/waste_items.json` — ~122 items shaped `{ id, bin, emoji, en/de: { name, aliases[], why, caution }, variants? }`. `variants` model split destinations (pizza box: clean → papier, greasy → restmuell). Bundled-only dataset (not read through `contentService`).
- `services/waste.js` — **pure, fully-offline text-search module** (pattern of `services/buildings.js`): no camera, no AI classifier, no network call — every answer is looked up against the two curated bundled lists. `normalizeWasteToken` folds umlauts/ß **and** turns punctuation/hyphens into word breaks (`"t-shirt"` → `"t shirt"`). `searchWasteItems(query, limit)` matches **both languages regardless of active app language** and is multi-token: each query word is scored against an item's authoritative term list (name + aliases, EN + DE) with `exact > prefix > word-start > substring`, a whole-phrase bonus, and **AND semantics** (every query word must match somewhere) so word order (`"box pizza"`) and typos tolerate but precision holds. Accessors: `getAllBins`, `getBinById`, `getAllWasteItems`, `getWasteItemById`, `getItemsForBin`, per-language copy helpers with EN fallback.
- `screens/waste/WasteGuideScreen.js` (ToolsStack route `WasteGuide`) — search-first: empty query shows the 9 bin tiles (tap → bin detail bottom sheet), typing shows live results, tapping a result opens a full-screen answer Modal flooded with the bin's colour (haptic on open, spring entrance gated by `useReducedMotion`). Answer card links into the bin sheet.
- Tests: `__tests__/services/waste.test.js` (data integrity + search behaviour — every-alias-findable sweep, word-order/punctuation tolerance, AND-semantics precision) and `__tests__/screens/WasteGuideScreen.test.js` (render smoke tests).
- **A camera-based Waste Scanner (on-device TFLite image classification + barcode → Open Food Facts lookup) was removed 2026-07-28.** It was dropped to keep the tool text-search-only: the barcode mode was the app's only third-party network call and was never disclosed in the legal screens, and the camera stack pulled in heavy native modules + a `CAMERA` permission. It was archived to `_archive/waste_scanner/`, but that directory **no longer exists on disk and was never committed** — the code is gone. Treat re-adding it as a from-scratch feature that reopens the legal-disclosure and permission questions above, not as a restore.

### Internationalization (English only)

`services/i18n.js` — a flat string table, **English only** since 2026-11-09:
- `constants/translations/en.js` is a flat `key → string` map. `t(key, params)` looks it up, falls back to the raw key, and interpolates `{{param}}` placeholders. `useTranslation()` is the hook form. Those two exports are all there is — a test asserts it, because a stray language setter would let a screen select a language with no string table.
- **`constants/translations/de.js`, the EN/DE toggle, `store.language`, `initLanguage`/`saveLanguage`/`getLanguage` and the `key={language}` soft remount are all gone.** The German table had drifted out of sync, and a half-translated UI reads worse than a consistent English one.
- **The German legal screens are not translations and must stay German**: `ImpressumScreen` and `DatenschutzScreen` exist because § 5 DDG and Art. 13 DSGVO require them of a German operator. `LegalScreen`/`PrivacyPolicyScreen` are their English counterparts.
- **Bundled data stays bilingual on purpose** — `data/waste_items.json` and `data/facts.json` keep their `de` fields. Waste search matches German words whatever the UI language. Every copy helper (`getBinCopy`, `getWasteItemCopy`, `getFactCopy`) defaults to `'en'`; `WasteGuideScreen` names this with a single `COPY_LANG` constant, which is the one place to change if a second UI language returns.
- `STORAGE_KEYS.LANGUAGE` is **legacy**: nothing writes it, it is no longer in `NON_CACHE_KEYS`, and it stays declared only so "Delete all data" erases a value left behind by an older build.

### Theming (Light/Dark Mode)

`theme/ThemeProvider.js` + the `lightTheme`/`darkTheme` palettes in `constants/colors.js`:
- The driver is `settings.themePreference` (`'light' | 'dark' | 'system'`, default `'light'`). `resolveThemeMode(preference, systemScheme)` resolves `'system'` against `useColorScheme()`; everything else maps directly to light/dark.
- **`<ThemeProvider>` wraps the app in `App.js`, inside `<SafeAreaProvider>` and around `<PaperProvider>`.** `App.js` also picks a matching Paper theme (`ucbTheme` / `ucbDarkTheme`, built from `MD3LightTheme`/`MD3DarkTheme`) for the same resolved mode.
- Screens consume the active palette via hooks: `useTheme()` (palette object), `useThemeMode()` (`'light'|'dark'`), and `useThemedStyles(factory)` — a `makeStyles(theme)` → memoised `StyleSheet` helper. **Keep the `makeStyles` factory at module level** so its identity is stable across renders.
- **`lightTheme` maps every token to the app's pre-existing hard-coded color values**, so light mode is pixel-identical to before theming. The static color exports in `constants/colors.js` remain for backward compatibility — screens not yet converted to `useTheme()` keep working and simply stay light. Palette tokens: `primary`, `primaryDark`, `brandIcon`, `onPrimary`, `bg`, `surface`, `surfaceAlt`, `surfaceSunken`, `text`, `textSecondary`, `textMuted`, `textFaint`, `border`, `accent`, `error`, `warning`, `warningSurface`, `warningBorder`, `onWarning`, `info`, `infoSurface`, `shadow`, `mode`.
- **Design tokens (mandatory for all new styles)**: the theme also carries `type` (10 typography presets — display/titleLg/title/heading/bodyStrong/body/bodySm/label/caption/micro — each bundling fontFamily + fontSize + lineHeight; spread as `...c.type.title`; **never add `fontWeight` next to a custom fontFamily** — Android silently falls back to the system font; weights are baked into the family names), `shadows` (`card`/`raised`/`overlay` elevation levels, per-mode), plus `spacing`/`radius`/`fonts`. Feature color maps live in `constants/colors.js` with light+dark variants: `GUIDE_CATEGORY_COLORS` (+`guideCategoryColor(key, mode)`), `CALENDAR_CATEGORY_COLORS`, `TOOL_ICON_COLORS`, `PLATFORM_ICON_COLORS`, `PLANNER_CATEGORY_COLORS`, and the `withAlpha(hex, alphaHex)` helper (6-digit-hex-guarded). Do not hardcode hex colors, font sizes below 11, or ad-hoc shadows in screens — `__tests__/constants/colors.test.js` guards the token invariants, and `screens/debug/` is the only exempt directory. Minimum text size is 11 (`micro`); `App.js` caps OS text scaling at 1.4× globally. App chrome fonts: Paper theme via `configureFonts`, navigation `headerTitleStyle`/`tabBarLabelStyle` in the navigators.

### Custom Fonts

`theme/fonts.js` — bundles Space Grotesk (display/headings) and Lexend (body/reading text, chosen for reading fluency/ESL readers) via `@expo-google-fonts/*` npm packages, **not** a runtime Google Fonts CDN fetch. This is a deliberate GDPR choice: German courts have ruled that runtime Google Fonts loading transmits the user's IP to Google without consent, so the font binaries ship inside the app bundle instead. `useAppFonts()` (via `expo-font`'s `useFonts`) loads every weight referenced by `FONT_FAMILY`; `App.js` calls it as `fontsReady` and gates rendering on it so text never flashes the system fallback before swapping to the custom family. `useAppFonts()` **fails open**: if `useFonts` reports an error it logs a warning and returns `true`, degrading to the system font rather than trapping the app behind the gate. While the gates (`fontsReady`/`onboardReady`) are still pending, `App.js` renders a white `SafeAreaProvider` placeholder rather than `null`. Keep this GDPR rationale in mind before adding any other web-font/CDN-based font loading.

### Motion Policy

`theme/MotionProvider.js` — app-wide reduced-motion policy, engine-agnostic on purpose (plain config objects usable by both React Native's built-in `Animated` and, if ever installed, Reanimated). Wraps the app in `App.js` (inside `GestureHandlerRootView`, around `NavigationContainer`). Reads `useReducedMotion()` once and exposes `useMotion()` → `{ shouldAnimate, spring, timing, stagger }` so every animated component honors the OS "Reduce Motion" setting (BITV 2.0 / EN 301 549 accessibility compliance) without re-subscribing individually. Prefer `useMotion()` over calling `useReducedMotion()` directly in new animated components.

### First-Run Onboarding & Getting Started

- **Pre-login welcome flow** (`screens/onboarding/OnboardingScreen.js`, route `Onboarding` in RootNavigator): 4-slide horizontal pager — welcome (with an "unofficial app" disclaimer), "everything in four tabs" brief, a **trust slide** (login goes encrypted directly to the university; all user data device-local; zero tracking; offline-first) linking to Datenschutz, then the login CTA. Skippable at any point; completion writes `STORAGE_KEYS.ONBOARDED` and flips `store.onboarded`, which swaps the unauthenticated branch to `Login`. `App.js` resolves the flag before rendering the navigator (`onboardReady` gate) so nothing flashes. **Settings → About → "Show welcome tour"** replays the same slides while logged in (route `WelcomeTour`, `params.replay`): Skip reads "Close", the last button "Back to the app", both `goBack()` and never touch `ONBOARDED`.
- **Legal screens live OUTSIDE the auth gate** in RootNavigator on purpose — Datenschutz/Impressum/PrivacyPolicy/LegalNotice must be readable BEFORE login (DSGVO transparency; the trust slide links there).
- **Post-login "Getting started" checklist** (`components/GettingStartedCard.js` on Home, state in `services/firstSteps.js`, key `STORAGE_KEYS.FIRST_STEPS`): 5 tap-through steps (timetable, Mensa, guide, map, planner) with a progress bar; dismissible; hides itself when complete. Purely local state — deliberately chosen over a one-shot spotlight tour (checklists with visible progress retain better).

### ListRow — the list-first design contract

`components/ListRow.js` is the single row pattern for hub screens (product decision 2026-07-27: calm uniform lists, **no tile grids**). Anatomy: 40×40 tinted icon tile → title (`bodyStrong`) + one-line subtitle (`bodySm`) → right accessory (chevron default, `badge` red urgency count, `count` neutral quantity pill, or custom node). Card variant matches the classic tool-card chrome; `compact` variant is for rows inside an existing card (Home quick links, Getting-started steps). ToolsScreen, GuideScreen categories and Home quick links all render through it — new hub lists must too, rather than hand-rolling row styles.

### No Analytics (hard product decision)

The app ships with **zero analytics/tracking code** (removed 2026-07-27 at the owner's direction). There is no tracking service, no consent modal, no session/event collection, and no `engagement_events` writes. The Datenschutzerklärung, Privacy Policy and Impressum state this explicitly ("no analytics, tracking or advertising code of any kind") — reintroducing any tracking would make those statements false, so treat this as an invariant. Diagnostic logging (`services/logger.js`) stays device-local only.

### Screen Patterns

All data-fetching screens follow this standard shape:
- `useStore()` for global state + `useState()` for local UI state (loading, refreshing, filters)
- `useEffect()` on mount: check store, call `bootstrapSessionData()` or the relevant service if data is absent
- `useFocusEffect()` on tab focus: refresh to prevent stale data when returning from another tab
- Loading: `<SkeletonLoader />` shown while fetching; content fades in via `Animated.timing()`
- Errors: `<ErrorState />` component with a retry callback
- Pull-to-refresh: `RefreshControl` calls the load function with a `force=true` flag to bypass cache. **News honours `CACHE_TTL.NEWS` (1 h)**: `fetchNews(userId, courses, force)` reuses a saved feed younger than that unless `force`; the bootstrap passes its own `force`, the News screen passes `true` only on pull-to-refresh
- **Refresh on resume**: `App.js`'s AppState listener calls `refreshOnResume()` (`services/bootstrap.js`) when the app returns from the background — after the biometric unlock if the lock engaged. `shouldRefreshOnResume` requires a logged-in user, `dataReady`, and a last sync at least `RESUME_REFRESH_MIN_MS` (15 min) old; the refresh is a normal non-forced bootstrap, so the TTLs decide what is actually re-fetched. There are still no timers or OS background fetch

Example: `screens/home/HomeScreen.js` uses `Promise.allSettled([bootstrapSessionData(force), loadDashboardContent()])` to refresh both store and dashboard content in parallel.

### Logging

`services/logger.js` — centralized logging service, **do not use raw `console.log()`**:
- Exports `info(source, message, data?)`, `debug(source, message, data?)`, `warn(source, message, data?)`, `error(source, message, errorOrData?, data?)`
- All logs are stored in memory (capped at 50 entries) and persisted to AsyncStorage (`ucb_logs`)
- Console output includes timestamp, emoji icon, source module, and structured data
- Error logs are queryable via `getLogsByLevel()`, `getLogsBySource()`, `getRecentLogs()`, `getStats()` for debugging
- Example usage: `logger.error('Bootstrap', 'Failed to load courses', bootstrapError, { courseCount: 5 })`

**Avoid logging sensitive data** (credentials, personal identifiers, PII) — the logs persist to device storage and are exposed in dev screens.

### Notifications

`services/reminders.js` — three scheduled notification types, all gated by `requestNotificationPermission()`:
- **Event**: one-time, fires at 9 AM on the event date
- **Sports**: weekly recurring, 30 min before the scheduled time (skipped if the start is before 00:30)
- **Deadline**: per-flag — `remind2h` schedules 2 h before, `remindOnTime` schedules at the due time (`deadline_2h_*` / `deadline_ontime_*`). The legacy 24 h tier is no longer scheduled but is still cancelled (`deadline_24h_*`) for backward compatibility with old saved deadlines.
- **Exam**: two-tier — 24 h and 2 h before (`exam_*` identifiers).

`requestNotificationPermission()` requests the OS permission first and auto-updates `settings.notificationsEnabled` when granted.

Notification handler is set at module load via `Notifications.setNotificationHandler()`. The on/off toggle lives in `screens/profile/SettingsScreen.js`.

Notification-tap navigation is handled in `App.js` in two places:
- `addNotificationResponseReceivedListener` — handles taps while the app is running or backgrounded.
- `getLastNotificationResponseAsync()` inside `initializeApp()` — handles cold-start taps (app launched by tapping a notification).

Both route via `navigateFromNotification(identifier)`, which uses the notification identifier prefix (`deadline_`, `exam_`, `event_`, `sport_`) to navigate without touching notification content.

### Smart Offline Queue

`services/offlineQueue.js` — deferred side-effect queue for notification scheduling when offline or immediately after state changes.

- **Enqueueing**: When adding/updating deadlines or exam plans, calls `enqueueOfflineOp(type, payload)` to queue reminder operations (`SCHEDULE_DEADLINE_REMINDERS`, `SCHEDULE_EXAM_REMINDERS`, `CANCEL_DEADLINE_REMINDERS`, `CANCEL_EXAM_REMINDERS`) instead of executing them immediately. This guards against race conditions when the reminders service is not yet initialized.
- **Persistence**: Queue is persisted to AsyncStorage (`STORAGE_KEYS.OFFLINE_QUEUE` = `ucb_offline_q`) up to 50 items; survives app kills.
- **Draining**: `drainOfflineQueue()` (called on bootstrap completion + when coming online) processes queued operations sequentially. Failed ops are re-queued; queue size is written to the store for UI visibility.
- **Initialization**: `initOfflineQueue()` called in `App.js` on mount restores the queue from AsyncStorage and drains immediately if the app starts with connectivity.
- Used by: `screens/planner/AddDeadlineScreen.js`, `screens/planner/PlannerScreen.js`, `screens/exams/ExamPlannerScreen.js` — they enqueue instead of calling reminders directly, decoupling state changes from notification initialization order.

### Biometric Lock

`components/BiometricLockScreen.js` uses `expo-local-authentication`. Rendered as a full-screen overlay in `App.js` above the `NavigationContainer` when `isLocked && isLoggedIn`. Lock triggers when the app returns to the foreground after being backgrounded for more than 30 s (`LOCK_GRACE_MS`) and `settings.biometricLockEnabled` is true. `onUnlock` callback clears `isLocked`.

**Cold-start gate**: when biometric lock is enabled and credentials exist in SecureStore (checked via `SECURE_KEYS.USERNAME`), `initializeApp()` sets `isLocked=true` and returns early (storing a `pendingSessionRestoreRef` flag) — session restore and bootstrap are deferred until after the user unlocks. The `handleUnlock` callback detects this flag and calls `checkExistingSession()` + `finishAppInit()` (cold-start notification routing) after unlock.

### App Config Highlights

From `app.json`:
- URL scheme: `"ucb"` — deep-link infrastructure is ready in the store (`pendingMapBuilding`), but no `linking` prop is wired to `NavigationContainer` yet
- `newArchEnabled: true` — New React Native architecture enabled
- Android: `edgeToEdgeEnabled: true`. No native map module — the Map screen (`screens/map/MapScreen.js`) is a searchable list of the main campus buildings; tapping one opens a detail sheet, and "Open campus in maps" / per-building "Navigate" link out to the device's native maps app (`geo:` / `maps:` URLs). Works in Expo Go. The app requests no location, Bluetooth or camera permission (the former Waste Scanner was removed — see Waste Guide).
- OTA updates via Expo's update server using `sdkVersion` runtime version policy
- **Hardening flag (privacy-relevant — do not flip casually)**: Android `allowBackup: false` blocks `adb backup` / auto-backup exfiltration of the app's AsyncStorage + SecureStore data. This backs the claims in the legal screens.
- Cleartext HTTP is already blocked by Android's default (`targetSdk` ≥ 28), so no config is needed. Note that **`android.usesCleartextTraffic` is not a valid Expo config key** — it was present in `app.json` until v2.0.0, where `expo-doctor` flagged it as a schema violation; it had never had any effect. If an explicit setting is ever wanted, it must go through the `expo-build-properties` plugin, not a bare `android.*` key.
- **Run `npx expo-doctor` before tagging a release** — it catches exactly this class of silently-ignored config key, plus dependency versions that drift from the ones the installed SDK expects.
- `userInterfaceStyle: "automatic"` — the OS may hand the app either scheme; the in-app theme driver is still `settings.themePreference` (see Theming), which defaults to `'light'`
- iOS: `bundleIdentifier: com.ddiablo.ucbnavigator` with `appleTeamId: W2Z3YADTX9` (it was `app.ucbnavigator.ios` before v2.0.0 — older docs still name the old id), `supportsTablet: true` (so tablet-only gaps like a Wi-Fi-only iPad having no `tel:` handler are real — see `services/linking.js`) and a `UIApplicationSceneManifest` wiring `SceneDelegate`. Android: `package: app.ucbnavigator`.
- `plugins`: `./plugins/withLocalIosBuild`, `expo-secure-store`, `expo-notifications`, `@react-native-community/datetimepicker`, `expo-web-browser`, `expo-font`. **`withLocalIosBuild` must stay first** (mods run in reverse order, so it runs last). It generates the `SceneDelegate` (see Local Development Setup), strips the `aps-environment` entitlement that `expo-notifications` adds, and raises every pod's `IPHONEOS_DEPLOYMENT_TARGET` to 15.1 in the Podfile `post_install` (some pods declare iOS 12–13, which current Xcode refuses). The app schedules local reminders only and never requests a push token, and a free (personal-team) Apple ID cannot sign the push entitlement, so without this plugin a local Xcode build fails at signing.

### Building for iOS locally (Xcode, free Apple ID)

`npx expo prebuild --clean -p ios` regenerates `ios/` and runs `pod install` (needed after any native dependency change, e.g. `expo-crypto`). Open `ios/UCB.xcworkspace` (not `.xcodeproj`), select the `UCB` target → Signing & Capabilities → your Personal Team, set the scheme's Run configuration to **Release** (bundles the JS, so no Metro is needed), pick the connected iPhone and Run. A personal-team install expires after **7 days** and must be re-run from Xcode; the phone needs Developer Mode on and the developer certificate trusted (Settings → General → VPN & Device Management).

### Key Dependencies

- `react-native-paper` — Material Design components; theme configured in `App.js`
- `@expo/vector-icons` (Ionicons) — all icon usage throughout the app
- `expo-linear-gradient` — gradient backgrounds (HomeScreen header)
- `expo-notifications` — scheduled local notifications (`services/reminders.js`)
- `expo-local-authentication` — biometric prompt in `BiometricLockScreen`
- `expo-web-browser` — in-app browser used by `CampusPlatformsScreen` to open external university platforms
- `expo-clipboard` — copy-to-clipboard for platform URLs in `CampusPlatformsScreen`
- `react-native-webview` — embedded web view used by `MensaScreen`; **not bundled in Expo Go** — `MensaScreen` wraps the `require` in a try/catch and shows an "Open in Browser" fallback when unavailable
- `buffer` — polyfill used in `services/api.js` to base64-encode Basic Auth credentials; React Native has no native `Buffer`
- `expo-updates` — OTA updates (`app.json` `updates.url`); also the delivery path for changes to the bundled `data/` JSON.
- `react-native-url-polyfill` — imported in `index.js` as `react-native-url-polyfill/auto` to patch the global `URL` class. Kept because it is cheap and something may rely on a spec-complete `URL`
- `@noble/ciphers` (v1, CommonJS `require` exports) + `expo-crypto` — cache encryption (see Caching). `expo-crypto` is in Expo Go for SDK 54; a local Xcode build needs a fresh `npx expo prebuild` / `pod install` to link it.
- `expo-haptics` — light tap / warning feedback in the Fact screen. The Fact card animations use React Native's **built-in `Animated`** API (not Reanimated/Moti). Moti + `react-native-reanimated` were tried and removed: in Expo Go they couple to specific native versions (`react-native-worklets` must match Expo Go's bundled build) and Moti pulled in a duplicate React — both surfaced as runtime crashes. Stick to `Animated` unless/until the app ships as a dev/EAS build rather than Expo Go.
- `@expo-google-fonts/space-grotesk` + `@expo-google-fonts/lexend` + `expo-font` — bundled custom fonts loaded via `theme/fonts.js` (see Custom Fonts above).
- `react-native-gesture-handler` — imported once at the top of `index.js` (side-effect import, required before anything else) and wraps the app in a `GestureHandlerRootView` in `App.js`; required by React Navigation's native-stack gestures.
- `expo-dev-client` — the Dev Client runtime; `npm start` still runs `expo start --go`, so switch to `npm run android`/`npm run ios` (or an EAS `development` build) when you need native modules.
- **Installed but unused — do not assume they are available patterns**: `lottie-react-native` and `react-native-svg` are in `package.json` but imported nowhere in the app. `react-native-reanimated` and Moti are **not** installed at all (see the `expo-haptics` note above for why). All animation goes through React Native's built-in `Animated`.

### Utilities

`services/linking.js` — centralizes every outbound `Linking.openURL` call so the platform-compat guards live in one place: `openExternalUrl(url)` always `.catch()`es (an unhandled rejection otherwise crashes the screen on a device with no handler for `tel:`/`mailto:`/`geo:`, e.g. a Wi-Fi-only iPad); `openInMaps(lat, lng, label)` hides the iOS (`https://maps.apple.com/?ll=...` universal link) vs. Android (`geo:` intent) divergence. Route all new external-link/native-maps calls through this module rather than calling `Linking.openURL` directly.

`services/buildings.js` — building lookup helpers over `data/buildings.json`:
- `getAllBuildings()`, `getBuildingByIdOrAlias(value)`, `searchBuildings(query)` — all use alias-normalised token matching.
- `buildFallbackBuilding(buildingId)` — synthesises a placeholder when a Stud.IP timetable room code has no entry in the JSON.
- `buildNativeMapsLabel(building)` — builds the label/query string used when `MapScreen` links out to the device's native maps app (`geo:` / `maps:` directions).
- `isMainCampusBuilding(building)` — true for the buildings shown on the Map screen: `academic`/`hotel` types only. Student dormitories and generic `building`-type entries are filtered out of the Map list (but remain resolvable via `getBuildingByIdOrAlias`, e.g. for Timetable deep-links). Used in `MapScreen` as `searchBuildings(search).filter(isMainCampusBuilding)`.
- `CAMPUS_CENTER` — coordinates for Umwelt-Campus Birkenfeld (lat/lng), used as the map default and the "Open campus in maps" link target.

`services/newsState.js` — unread news badge logic:
- Persists the last-seen timestamp to AsyncStorage key `ucb_news_last_seen_at`.
- `syncUnreadNewsCount(newsItems)` recomputes and writes `unreadNewsCount` into the Zustand store.
- `markNewsSeen(timestamp)` updates both AsyncStorage and the store; called when the user opens the NewsFeed.

`components/SimpleDatePicker.js` — native OS date/time picker wrapper around `@react-native-community/datetimepicker`. Exports `SimpleDatePicker` (date only) and `SimpleTimePicker` (time only). Used by `AddDeadlineScreen` and `ExamPlannerScreen`.

`utils/concurrentMap.js` — concurrency-limited async iteration:
- `concurrentMap(items, fn, limit=3)` — drop-in for `Promise.all(items.map(fn))` with a concurrency cap; used in the bootstrap pipeline when fetching events per course.
- `concurrentSettled(items, fn, limit=3)` — same but wraps results as `{ status, value } | { status, reason }` (mirrors `Promise.allSettled`).

`utils/text.js` — `toPlainText(value)` flattens the HTML / Stud.IP markup / Markdown headings that arrive in course descriptions and announcement bodies into something a React Native `<Text>` can render, decoding entities exactly once so escaped markup stays visible as text. Use it for any Stud.IP-authored prose.

`utils/datetime.js` — central date/time helpers used throughout the app:
- `toMillis(value)` normalises any timestamp input (unix seconds, unix ms, ISO string, `Date`) to milliseconds; returns `null` for invalid values.
- `formatTime24(value)`, `isSameCalendarDay(left, right)`, `formatRelativeFromNow(value)`, `getWeekMonday(date)`.

`hooks/useReducedMotion.js` — returns `true` when the OS "Reduce Motion" accessibility setting is on (subscribes to live changes). Use it to skip/short-circuit entrance, looping, and press animations so the app honours prefers-reduced-motion. Reach for this in any new animated component.

### Constants

- `constants/colors.js` — all colour tokens; `PRIMARY = '#6FAE3E'` (green), `COURSE_COLORS` array (12 colours, assigned per course by `assignCourseColors()` in `services/courses.js` — an FNV-1a hash of the course id, **not** the array index).
- `constants/config.js` — `BASE_URL`, `STUDIP_WEB_URL`, `STUDIP_ORIGIN` (the host that file download links are resolved against), `CACHE_TTL` map (now including `SEMESTERS` and `LECTURERS`, both 7 days).
- `constants/storageKeys.js` — single source of truth for all AsyncStorage key strings exported as `STORAGE_KEYS`. `cache.js`'s `NON_CACHE_KEYS` references these constants. Never use raw `ucb_*` string literals elsewhere in the codebase.
- `constants/secureKeys.js` — single source of truth for all `expo-secure-store` key strings exported as `SECURE_KEYS` (`USERNAME`, `PASSWORD`, `SESSION_CREATED`, `BIOMETRIC_ENABLED`). Used in `services/auth.js`, `services/api.js`, `App.js`, and `SettingsScreen.js`. Never use raw string literals for these keys. `CACHE_KEY` (`ucb_secure_cache_key`) is the cache-encryption key (see Caching), deleted in `_deleteCredentials`. `BIOMETRIC_ENABLED` (`ucb_secure_biometric_enabled`) is the tamper-resistant cold-start biometric gate — set in `SettingsScreen.js`, read in `App.js`, deleted in `auth.js` `_deleteCredentials`.

### Archive (removed — `_archive/` is gone)

The repo previously carried an `_archive/` tree for shelved code; it no longer exists on disk. The old admin panel is recoverable from git history with `git checkout 3bba135^ -- _archive` — do not re-integrate it without re-evaluating the full admin auth flow. The camera Waste Scanner was never committed and is not recoverable.

If a future change needs to shelve code again, decide deliberately whether to commit the archive — the last two rounds effectively deleted it.

## Common Pitfalls & Development Patterns

### Navigation Hazards
- **useNavigation() in root-level components**: Never call `useNavigation()` in components rendered outside the navigator tree (e.g., modals in `App.js`). It throws when the navigation context hasn't initialized, crashing the app on cold start, especially in standalone builds. Use `navigationRef.current?.navigate()` from parent instead (pass callbacks down).
- **Tab press listeners**: Always reset to root screen (via `listeners` prop on tabs) so users never get stranded in a nested screen when tapping their current tab.
- **Deep navigation depth**: When nesting stacks (RootNavigator → MainTabs → ToolsStack → TimetableScreen), use `navigation.getParent()?.getParent()?.navigate()` to reach the right level. Pre-render all tabs with `lazy={false}` on MainTabs so nested stacks initialize before programmatic navigation.

### State & Async Patterns
- **Concurrent bootstrap guard**: Use `_inflightBootstrap` deduplication to ensure only one bootstrap runs at a time, even if multiple screens call `bootstrapSessionData()` simultaneously.
- **Offline queue before notifications**: Always enqueue reminder side-effects via `enqueueOfflineOp()` instead of calling reminders directly. This prevents race conditions when the reminders service hasn't initialized yet.
- **Atomic writes**: For critical user data (deadlines, exam plans, settings), write to AsyncStorage **first**, then Zustand. Reverse the read order to handle crashes mid-write.
- **Pull-to-refresh**: Use `force=true` flag to bypass cache when calling services from RefreshControl. Always have a `.catch()` on Promise chains to prevent loading spinners hanging on error.

### Expo Go Limitations
- **WebView**: `react-native-webview` is not bundled in Expo Go. `MensaScreen` wraps the require in a try/catch and shows an "Open in Browser" fallback when unavailable. To test WebView, build with EAS or the Dev Client.
- **New Architecture**: Ensure `expo@~54.0.35` or later is installed. SDK 50 and SDK 54 have incompatible JSI bridges — mixing them breaks native modules.
- **Animation libraries**: `Moti + react-native-reanimated` couple to specific native versions in Expo Go and added a duplicate React, causing runtime crashes. Stick to React Native's built-in `Animated` API for now.

### Storage & Persistence
- **Never raw `ucb_*` literals**: Use `STORAGE_KEYS` constants from `constants/storageKeys.js`. This is the single source of truth.
- **Non-cache keys**: Settings, deadlines, exam plans, RSVP state, and news timestamps must never be cleared by `clearAllCache()` — they're in the `NON_CACHE_KEYS` set (DSGVO Art. 5(1)(f) compliance).
- **Secure store**: Credentials use `WHEN_UNLOCKED_THIS_DEVICE_ONLY` to prevent iCloud sync to other devices. Session age is tracked via the `ucb_session_created` key — enforce a 7-day max age.

### Logging & Errors
- **No console.log()**: Use `services/logger.js` — all logs are persisted to AsyncStorage (device-local only) and queryable.
- **Avoid sensitive data**: Never log credentials, personal identifiers, or PII — logs are device-local but still a security risk if the device is compromised.

### Privacy
- **No analytics/tracking of any kind** — hard invariant (see "No Analytics" above). Legal screens promise it.

### AI Usage Tracking

Per the project convention, document any AI-assisted changes in `AI_TRACKING.md` using the format:
```
## YYYY-MM-DD
- ComponentOrFile.js: AI Name — short description
```

### Other docs in this repo — trust order

`CLAUDE.md` (this file), `README.md` and `PRIVACY.md` are the maintained set. `PRIVACY.md` is the plain-language privacy/security brief written for the university's IT/data-protection team and is versioned against the app (currently 2.0.0) — it must stay consistent with `DatenschutzScreen`/`PrivacyPolicyScreen`, so update the three together. Anything else is history, **not a description of the present tree**:

- `AI_TRACKING.md` — a historical record of past work. Useful for *why* a decision was made; not a description of the present tree.
