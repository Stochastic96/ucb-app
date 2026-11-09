# Privacy & Security — UCB Navigator

*This document is the plain-language privacy and security summary for UCB Navigator, an
unofficial, student-made companion app for international students at Hochschule Trier —
Umwelt-Campus Birkenfeld. It doubles as the trust brief for faculty and the university IT/data-protection team.*

_Last reviewed: September 2026 · App version 2.0.0_

---

## In one sentence

UCB Navigator has **no server, no analytics, no tracking, and no advertising** — all personal
data stays on the student's own device, and the app only ever reads the logged-in student's own
Stud.IP data on their behalf over the university's official, encrypted API.

## Why this matters for the university

Because the app stores nothing centrally and collects no analytics, it creates **no data-processing
burden and no additional liability** for Hochschule Trier. The university remains solely the
provider of the Stud.IP infrastructure; the app is a client the student runs on their own phone,
exactly like a browser.

## What data is involved, and where it lives

| Data | Source | Where it is stored | Leaves the device? |
|---|---|---|---|
| Stud.IP login (username/password) | Entered by the student | OS secure keychain (`expo-secure-store`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`) | Only as an HTTPS Basic-Auth header to the official Stud.IP API |
| Courses, timetable, news, profile | Student's own Stud.IP account | On-device cache (`AsyncStorage`) | No — fetched for display only |
| Deadlines, exam plans, RSVPs, checklist ticks | Created by the student | On-device (`AsyncStorage`) | No |
| Campus/Mensa/guide content | Public Supabase (read-only) + bundled JSON | On-device cache | No — anonymous public read only |
| Campus Radar profile & messages | Self-authored by the student | On-device; messages are session-only | Only peer-to-peer over Bluetooth (no server) |
| Diagnostic logs | The app itself | On-device (`AsyncStorage`), capped, no credentials/PII | No |

## The guarantees, and how they are enforced in code

- **Zero analytics / tracking / advertising.** No Firebase, Crashlytics, Sentry, Segment, or any
  telemetry library is present. Verified across the whole codebase.
- **Serverless.** The only network calls are to **first-party university endpoints** (Stud.IP,
  QIS, the SSO IdP, the Campus-Company Mensa page, RLP collaboration platforms, library booking)
  and an **anonymous read-only** public-content database (Supabase, `persistSession: false`).
  Campus Radar uses a **direct Bluetooth mesh** — no backend, no accounts.
- **On-device only.** Personal data is written to `AsyncStorage`/secure keychain and never
  transmitted to any server operated by the developer.
- **Credentials protected.** Stored in the OS keychain, device-only (no iCloud/Google backup),
  with a 7-day session expiry; Android `allowBackup: false` blocks `adb`/auto-backup extraction.
- **Right to erasure (GDPR Art. 17).** "Delete all my data" wipes **every** stored key —
  including diagnostic logs, the language preference, and the Campus Radar identity keypair —
  in addition to logging out. Enforced by `Object.values(STORAGE_KEYS)` and guarded by an
  automated test so a new key can never silently escape erasure.
- **Transparency (GDPR Art. 13).** The in-app Datenschutz/Privacy Policy screens are reachable
  **before login**, name an accountable representative, and state the no-tracking guarantee.
- **No third-party font/CDN calls.** Fonts (Space Grotesk, Lexend) are bundled in the app, not
  fetched from Google's CDN at runtime — a deliberate GDPR choice (runtime Google Fonts loading
  transmits the user's IP without consent).

## Campus Radar (opt-in Bluetooth socializing) — extra safeguards

- **Off by default; explicit consent** before first use (16+, meet-in-public, no central moderation).
- **Ghost mode on by default:** you can discover others without broadcasting your own presence.
- **Pseudonyms only** — never a real name from Stud.IP. A real name, if the student chooses to set
  one, is **local-only and cannot be broadcast**; it can only be shared, end-to-end encrypted, to
  one chosen peer.
- Anonymous on-device identity key (never linked to Stud.IP); messages are session-only and never
  persisted; block-by-identity is supported.
- Android requires a location permission purely as a Bluetooth-scanning technicality of the
  underlying library — **GPS is never read, stored, or transmitted.** This is disclosed in-app.

## Being a good API citizen (for the IT team)

The app is designed to be gentle on Stud.IP: responses are cached with a time-to-live, parallel
requests are capped (max 3 concurrent), and there is no background polling. It authenticates as the
individual student with their own credentials — it does not use any shared or service account, and
it does not scrape.

## Open questions we are seeking confirmation on

1. Confirmation that students may use the Stud.IP JSON:API from a third-party app with their own login.
2. Any rate limits we should respect (the app already self-limits, see above).
3. Whether the API is reachable from outside the campus network without VPN (needed for the
   pre-arrival use case).
4. Whether we may reference the campus/use the name and logo, or must remain labelled "unofficial".
5. Whether any written permission is required before distributing the app to other students.

## Contact

Prashant Sharma — Student Project Lead, UCB Navigator · ucb-app-dev@umwelt-campus.de
