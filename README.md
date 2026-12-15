# RunWars-India-Events

Public JSON event catalog powering the **India Events** section inside the RunWars mobile application.

Published via GitHub Pages:

`https://mohit546536.github.io/RunWars-India-Events/events.json`

## Architecture

This repository runs a zero-dependency Node.js (`>=20`, Actions runs Node `22`) ingestion, normalization, deduplication, and validation pipeline on a 12-hour GitHub Actions schedule:

```text
Enabled Permitted Sources + sources/manual-events.json
        -> Normalize (IST + HTTPS + Dedup)
        -> Validate (Schema + Empty-Catalog Guard)
        -> events.json -> GitHub Pages
```

### Repository Layout

- `events.json` — Published event catalog consumed by the RunWars app (preserves the existing schema strictly).
- `sources/sources.json` — Registry of enabled, disabled, and rejected sources with policy, `robots.txt`, and Terms notes.
- `sources/manual-events.json` — Manually reviewed events preserved across every automated run (takes precedence over automated records). Non-schema review notes (`curationStatus`, `reviewNote`) stay here and are stripped before writing `events.json`.
- `scripts/fetch-events.mjs` — Pipeline orchestrator (skips every `enabled: false` source strictly, tolerates source failures, writes step summary, atomic file write).
- `scripts/normalize-events.mjs` — Schema normalization, IST (`Asia/Kolkata`) date handling, HTTPS validation, conservative status hygiene, deduplication/merging, and no-op timestamp reconciliation.
- `scripts/validate-events.mjs` — Strict validator aligned with `mobile/src/services/indiaEventsService.ts`, including an empty-catalog overwrite guard.
- `scripts/adapters/` — Source adapters (`afi-wp-json.mjs` active; `aims-ics.mjs`, `itf-calendar.mjs`, `cfi-events.mjs` disabled in `sources/sources.json`).
- `scripts/lib/` — Shared utilities for polite HTTP retries, RFC 5545 `.ics` parsing, Indian city/state resolution, and HTML/date parsing.
- `tests/events-pipeline.test.mjs` — Automated test suite using Node's built-in test runner (`node --test`).
- `.github/workflows/update-events.yml` — Runs every 12 hours + `workflow_dispatch`.

## Event Sources (Strict Compliance Posture)

### Enabled for Scheduled Automation (1 Source)

| Source | Endpoint & Format | Why Enabled |
|---|---|---|
| **Athletics Federation of India** (`afi-wp-json`) | `https://indianathletics.in/wp-json/custom/v1/events` (public WordPress REST JSON) | `robots.txt` explicitly sets `User-agent: *`, `Content-Signal: search=yes,ai-train=no,use=reference`, and `Allow: /` (blocking only internal search `?s=`, `/search/`, and `h2h=`). Unauthenticated JSON API with no CAPTCHA/login. Terms cover seminar/workshop/course registrations only. `X-Robots-Tag: noindex` is set on the JSON endpoint (standard WordPress REST behavior for search engines). Max 2 polite requests every 12h; excludes overseas meets and `01-Jan-70` sentinel dates; never sets `open`. |

### Disabled for Scheduled Automation — Preserved as Manually Reviewed Records (3 Sources)

| Source | Reason Disabled | Current Manually Curated Events |
|---|---|---:|
| **AIMS Official Race Calendar** (`aims-ics`) | Under RFC 9309 prefix matching, `robots.txt` `Disallow: /events` matches `/events.ics`, and `curl`/`Wget` are blocked. `webcal://aims-worldrunning.org/events.ics` is offered for personal calendar subscriptions, with no republication license for a public JSON catalog (`© AIMS 2026`). | 33 |
| **Indian Triathlon Federation** (`itf-calendar`) | Viewing a public HTML page ≠ permission for automated extraction/republication. No public API/RSS/ICS feed, `/itf-api` is disallowed in `robots.txt`, `/events/event-calendar` sends `cache-control: private, no-cache, no-store`, Terms/Privacy return 404, and footer states `© Indian Triathlon Federation. All Rights Reserved.` | 3 |
| **Cycling Federation of India** (`cfi-events`) | While `robots.txt` allows `/` (disallowing `/admin/`), no API/RSS/ICS feed or republication permission is published. `/terms-and-conditions` mirrors the Privacy Policy, and footer states `© Copyright 2026 Cycling Federation of India. All Rights Reserved.` | 2 |

### Rejected Sources

- `bookmyrace.in`, `bookmyrun.com`, `bibevents.com`, `runindia.in` — No official public API, RSS, or iCalendar feed; scraping/republication restricted or prohibited.
- `api.triathlon.org` (World Triathlon) — Official API requires a registered developer key (`HTTP 401`); Terms forbid scraping without permission.
- `worldathletics.org` — No open public calendar API; RSS is news-only.
- `fitindia.gov.in` — Returns `HTTP 403 Forbidden` to automated requests.
- `audaxindia.in` — No public API, RSS, or iCalendar feed.
- `cyclingfederationofindia.org` — Hijacked/non-official gambling domain. Only `https://www.cfiindia.in/` is legitimate.

## Limitations (Honest Coverage Statement)

Automated scheduled ingestion currently covers **only** AFI public REST JSON events (0 upcoming India entries as of 2026-12-15; newly published 2027 meets will be ingested automatically). The 38 active events currently in `events.json` are preserved inside `sources/manual-events.json` and require periodic human review (including updating registration statuses after closing dates pass and re-verifying far-future 2028–2029 dates). This catalog does **not** capture every fitness event in India.

## Local Commands

```bash
npm test              # Run unit, compliance & safety tests
npm run fetch:dry-run # Fetch enabled sources only without modifying events.json
npm run fetch         # Update events.json only when factual data changes
npm run validate      # Validate events.json schema and integrity
```

## Adding / Reviewing Manual Events

Edit `sources/manual-events.json` (fields match the mobile app schema; optional `curationStatus` and `reviewNote` are kept for audit tracking and stripped automatically from `events.json`). All URLs must be valid `https://`.

## GitHub Repository Settings Required

1. **Settings → Actions → General → Workflow permissions**: Enable **Read and write permissions** (the workflow also declares minimum `permissions: contents: write`).
2. **Settings → Pages**: Confirm Build and deployment source is **Deploy from a branch** → `main` / `/ (root)`.
3. After pushing, trigger **Actions → Update India Events Catalog → Run workflow** once to confirm the first automated run.

## Safety Guarantees

- Disabled sources (`enabled: false`) are **never** called by the scheduled workflow.
- Source failure tolerance: if AFI fails or returns empty, all manually reviewed events and previous valid `events.json` are preserved.
- Empty-catalog overwrite guard: refuses to replace a catalog containing active events with an empty catalog.
- No empty commits: `events.json` is rewritten and committed only when factual event data changes.
- HTTPS-only URLs and strict mobile-app schema compatibility.
