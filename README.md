# UCB Navigator

An Expo 54 / React Native app for international students at **Hochschule Trier** (Umwelt-Campus Birkenfeld, Germany). It integrates with **Stud.IP** (the university LMS, via its JSON:API). All campus content ships inside the app as JSON in `data/`, and personal Stud.IP data is cached on the device, so the app is fully usable offline. It has no backend of its own.

> The app slug is `ucb-navigator` (historical name); the actual university is Hochschule Trier — not UC Berkeley.

## Privacy first

**The app contains no analytics, tracking, or advertising code of any kind.** There is no telemetry, no session/event collection, and no third-party SDKs that phone home. This is a hard product decision — the in-app Datenschutzerklärung, Privacy Policy, and Impressum all state it explicitly. Diagnostic logging (`services/logger.js`) stays **device-local only**.

Other privacy properties:
- Credentials are stored in `expo-secure-store` (device-only; never synced to iCloud), never in code or config — the login screen ships empty. Sessions expire after 7 days.
- The cached Stud.IP data (profile, courses, timetable, news, file lists) is **encrypted on the device** (XChaCha20-Poly1305; the key lives in the secure store and is deleted on logout). User-created data (deadlines, exam plans, settings) stays on the device unencrypted.
- The only API the app calls is the university's own Stud.IP JSON:API. The Mensa page (WebView) and links to university platforms open the university's own websites. There is no backend, no Supabase, no Firebase.
- Custom fonts are **bundled** (not fetched from Google Fonts at runtime) to avoid transmitting the user's IP — a deliberate GDPR choice.

## Features

- **Courses** — search/filter by semester; browse course details, files, and announcements
- **Timetable** — personal class schedule; jump to a campus building on the Map
- **Events** — campus and sports events; calendar view with local RSVP state
- **News** — course announcements and campus news with an unread badge
- **Mensa** — weekly dining menu (WebView; "Open in Browser" fallback in Expo Go)
- **Guide** — 14 categories (accommodation, bureaucracy, emergency, health, language, offices, …) with search, contacts, and interactive checklists
- **Waste Guide** — offline "which bin does it go in?" lookup for Landkreis Birkenfeld: a fast, bilingual **text search** over a curated list of ~122 items (matches English *and* German regardless of app language), plus browsable bin destinations
- **Tools** — deadline planner, exam tracker, semester calendar, campus resources, collaboration platforms
- **Map** — searchable campus building directory; links out to the device's native maps app
- **Fact of the Day** — daily sustainability trivia (3 reveals per calendar day)
- **Biometric Lock** — optional fingerprint/face unlock on app resume
- **Light / Dark / System theme** — switchable in Settings. The UI is English only; the Impressum and Datenschutzerklärung are in German, as German law requires
- **First-run onboarding** + a post-login "Getting started" checklist

## How it works (in short)

1. **Login** — username/password go over HTTPS (Basic Auth) to `studip.hochschule-trier.de`, checked against `/users/me`, then stored in the secure store.
2. **Bootstrap** (`services/bootstrap.js`) — profile → courses (current semester) → timetable (whole calendar in one request `/users/{id}/events`, per course as a fallback; cancelled dates dropped) → only courses with dates in the next 180 / last 30 days are kept → news.
3. **Cache** — every answer is cached (encrypted) with a time-to-live: profile, news and announcements 1 h, timetable 6 h, file lists 12 h, courses 24 h, semesters and lecturers 7 days. A cold start shows the saved data first.
4. **Offline / errors** — offline, Stud.IP down, rate-limited or a Wi-Fi login page → the app shows the saved data with an offline banner. A rejected password never falls back to saved data; it logs out.
5. **Refresh** — pull-to-refresh forces a reload; returning to the app after 15+ minutes refreshes in the background. No timers, no background fetch.
6. **Campus content** (Mensa, events, sports, guide, map, waste, facts) is bundled JSON in `data/` and needs no network.

The full Standard Operating Procedure (architecture diagrams, data sources, failure matrix, GDPR) is kept in the project SOP document.

## Getting Started

### Prerequisites
- Node.js (LTS) and npm
- Expo Go on an iOS/Android device (for quick development)
- Optional: EAS CLI (`npm install -g eas-cli`) + an Expo account for cloud builds

### Setup

1. Install dependencies (the flag is needed for a known Babel peer-dependency conflict):
   ```bash
   npm install --legacy-peer-deps
   ```

2. Create `.env` in the project root (see [CLAUDE.md](CLAUDE.md) for details):
   ```
   EXPO_PUBLIC_STUDIP_BASE_URL=https://studip.hochschule-trier.de/jsonapi.php/v1
   ```

3. Start development:
   ```bash
   npm start        # Expo Go via QR code
   npm run web      # Browser (limited native features)
   npm run android  # Native Android (requires the Dev Client)
   npm run ios      # Native iOS (requires the Dev Client)
   ```

> The Mensa screen uses a WebView, which is **not** bundled in Expo Go. It falls back to "Open in Browser" there; test it fully in an EAS **development** build.

## Testing

A Jest suite (`jest-expo`, 42 suites / 444 tests) covers `utils/`, `services/`, `theme/`, `components/`, and `constants/colors.js`, mirrored under `__tests__/`.

```bash
npm test               # run the whole suite once
npm run test:watch     # watch mode
npm run test:coverage  # coverage report
npx jest __tests__/services/waste.test.js   # a single file
npx jest -t "searchWasteItems"              # tests matching a name
```

No linter is configured. The codebase is **plain JavaScript** (`.js` throughout); `tsconfig.json` exists only for editor type-checking — do not add `.ts`/`.tsx` files.

## Building

> The cache encryption uses `expo-crypto`, a native module. Builds made before v2.0.0's encryption change do not contain it, so ship a **new native build** — an OTA update alone is not enough.

### iOS on your own iPhone (Xcode, free Apple ID)

```bash
npm install --legacy-peer-deps
npx expo prebuild --clean -p ios   # regenerates ios/ and runs pod install
npx expo-doctor                    # should report no issues
open ios/UCB.xcworkspace           # the .xcworkspace, not the .xcodeproj
```

In Xcode: target **UCB** → *Signing & Capabilities* → Team = your Personal Team (bundle id `com.ddiablo.ucbnavigator`); *Product → Scheme → Edit Scheme → Run → Build Configuration* = **Release** (the JS is bundled, so the app runs without Metro); connect the iPhone by cable, select it and press **Run**. On the phone: enable *Settings → Privacy & Security → Developer Mode*, and trust the certificate under *Settings → General → VPN & Device Management*. With a free Apple ID the install **expires after 7 days** (just press Run again) and at most 3 apps can be side-loaded at once.

The `./plugins/withLocalIosBuild` config plugin keeps the generated project buildable: it removes the push entitlement that `expo-notifications` would add (the app only uses local reminders, and a free account cannot sign push) and raises old pods to iOS 15.1, which current Xcode requires.

### Android / EAS

Three profiles are defined in `eas.json` (all share the same `EXPO_PUBLIC_*` env vars):

```bash
eas build --platform android --profile development  # Dev Client
eas build --platform android --profile preview      # installable APK (hand-out test builds)
eas build --platform android --profile production   # Play Store AAB, autoIncrement (not directly installable)
```

## Development

For complete architecture, patterns, and pitfalls, see **[CLAUDE.md](CLAUDE.md)** — it covers auth/session flow, the single Zustand store, navigation structure, the Stud.IP/caching data layer (including the JSON:API pagination and field-name rules), theming/motion/i18n, and common hazards.

**Key conventions**:
- Single Zustand store (`store/useStore.js`); one in-flight bootstrap via `_inflightBootstrap`.
- Offline-first: campus content is bundled in `data/`; Stud.IP reads fall back to the AsyncStorage cache.
- AsyncStorage keys come from `constants/storageKeys.js`; secure-store keys from `constants/secureKeys.js` — never raw string literals.
- All logging goes through `services/logger.js` (device-local, queryable) — never raw `console.log`.
- Deferred notification side-effects go through `services/offlineQueue.js`.
- New styles use the theme's design tokens (no hardcoded hex/font-sizes/shadows); new hub lists use `components/ListRow.js`.

## File Organization

```
App.js         # Root: providers, navigation, app state, biometric lock, notifications
components/     # Reusable UI (cards, rows, modals, loaders, sidebar, …)
constants/      # Colors/tokens, config, storage & secure key constants, English strings
plugins/        # Expo config plugins (local iOS build fixes)
data/           # Bundled JSON fallbacks (buildings, guide content, events, waste lists, …)
navigation/     # Navigation stacks (RootNavigator, MainTabs, ToolsStack, …)
screens/        # Feature screens (home, timetable, events, courses, guide, waste, …)
services/       # Stud.IP client, bundled-content reader, auth, caching, notifications, offline queue, …
store/          # Zustand store (auth, data, UI, session, settings)
theme/          # ThemeProvider, MotionProvider, bundled fonts
utils/          # Helpers (date, concurrency, building/campus content)
```

## AI Usage Tracking

AI contributions are logged in [AI_TRACKING.md](AI_TRACKING.md) per the project convention:
```
## YYYY-MM-DD
- File.js: AI Name — short description
```

## License & Compliance

- **DSGVO/GDPR**: no personal-data collection, no analytics; user data is device-local; campus content ships inside the app. Legal notices are readable in-app before login.
- **MIT** (placeholder — update as needed).

## Contributing

For major changes, open an issue first, and follow the patterns in [CLAUDE.md](CLAUDE.md) for consistency.
