# CareerRadarAI 2.0 — Phase 0B Implementation Plan

**Phase:** Phase 0B — Development Isolation, Firebase Environment Safety & Safe Read Reduction  
**Target Branch:** `chore/career-radar-2.0-phase-0` (branched from `main` at `d463a5f`)  
**Status:** Implemented (Stages 1A–5 Complete — Awaiting Final Approval Before Commit)  

---

## 1. Objectives and Scope

### 1.1 Primary Objective
Establish complete local development isolation using the Firebase Firestore Emulator, prevent accidental production Firestore reads/writes during local frontend or crawler testing, capture live Firestore Security Rules safely without altering production configuration, and apply minimal, zero-regression read-reduction fixes on the Dashboard and Explorer before starting the Phase 1 Neon PostgreSQL migration.

### 1.2 In-Scope Deliverables
1. **Firebase Environment Safety & Emulator Isolation:**
   - Configure Firestore Emulator (`127.0.0.1:8080`) and Emulator UI (`localhost:4000`) in `firebase.json`.
   - Gate client-side `connectFirestoreEmulator()` behind explicit development-only environment flags (`NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true`) while guarding against accidental local connections to production Firestore (`NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV`).
   - Protect `crawler/` against accidental local production writes when `FIRESTORE_EMULATOR_HOST` is unset.
   - Keep Firebase Authentication (`getFirebaseAuth()`) completely unchanged (no Auth Emulator connection).
2. **Firestore Security Rules Retrieval Documentation:**
   - Document the manual steps to retrieve live production rules from the Firebase Console (`career-radar-ai`) into a local versioned `firestore.rules` file without inventing, editing, or deploying production rules.
3. **Targeted Safe Read Reductions:**
   - Implement `getOpportunitiesByIds(ids)` in `frontend/lib/firestore.ts` with unique-ID deduplication and batched `documentId()` `in` queries.
   - Update `SavedOpportunitiesSection` (`loadSaved` and `syncBookmarks`) in `frontend/components/auth/DashboardContent.tsx` to fetch only saved IDs instead of calling `getOpportunities()`.
   - Update `ApplicationTrackerBoard` (`loadData`) in `frontend/components/auth/DashboardContent.tsx` to fetch only IDs present in `savedIds ∪ applications` instead of calling `getOpportunities()`.
   - Remove the redundant `bookmark-updated` $\rightarrow$ `fetchApplications` listener in `frontend/components/opportunities/OpportunitiesExplorer.tsx`.
   - Restrict `[Firestore Audit]` `console.log` statements and `window.__FIRESTORE_AUDIT__` exposure in `frontend/lib/firestore.ts` to development environments (`process.env.NODE_ENV === "development"`).
4. **Synthetic Seed Helper for Local Emulator:**
   - Provide an emulator-only synthetic seeding path (reusing existing `mockOpportunities` or a small standalone emulator seed script) strictly guarded to fail if `FIRESTORE_EMULATOR_HOST` is missing.

### 1.3 Explicitly Deferred Work (Out of Scope for Phase 0B)
The following belong to Phases 1–4 and **must not** be implemented in Phase 0B:
- Neon PostgreSQL database setup or schema migration.
- Next.js Route Handlers API rewrite.
- `PersonalizedFeed.tsx`, `AIRecommendationsCount`, `AIRecommendationsSection`, or `match-score.ts` rewrites.
- Redis or any full-catalog persistent browser caching (`localStorage` / `sessionStorage`).
- Dedicated search engines (Meilisearch / Typesense) or separate Fastify backend services.
- Deploying any Firebase config, indexes, or security rules to production.

---

## 2. Antigravity Prompts / Instructions Summary

- **Phase 0B Planning Mandate:** Inspect existing source code before proposing exact changes; preserve all existing UI and behavior; document all 7 analysis dimensions per proposed code change; define a strict file-by-file sequence and validation plan; create only `2.0-md/PHASE_0B_IMPLEMENTATION_PLAN.md` and wait for approval before implementing.

---

## 3. Investigation Findings: Firestore Security Rules & Firebase SDK

### 3.1 Live Firestore Security Rules Retrieval
- **CLI Check Performed:** Inspected installed Firebase CLI `v15.5.1` (`firebase --help` and `firebase firestore:*`).
- **Finding:** Firebase CLI `15.5.1` exposes `firestore:indexes` and `firestore:databases:list` (confirmed `projects/career-radar-ai/databases/(default)`), but **does not provide a standalone read-only `firestore:rules:get` subcommand** without running interactive `firebase init firestore` (which modifies local config files).
- **Rule:** Do **not** invent replacement security rules and do **not** modify or deploy production rules.

#### Manual Steps to Retrieve Production Rules from Firebase Console
1. Open the [Firebase Console](https://console.firebase.google.com/) and select project **`career-radar-ai`**.
2. In the left navigation sidebar, click **Build $\rightarrow$ Firestore Database**.
3. Open the **Rules** tab at the top of the Firestore view.
4. Copy the exact active rules text (read-only copy; do **not** click *Publish* or modify anything in Console).
5. Paste the exact copied rules into a new root file [`firestore.rules`](../firestore.rules) so the local Firestore Emulator enforces the exact same ruleset as production.
6. *(Only if local emulator testing needs unauthenticated/synthetic seeding while rules are still pending retrieval, run emulator testing after copying the real rules—never commit fabricated rules as production truth.)*

### 3.2 Verified SDK & Runtime Support
- `frontend/package.json` uses `firebase@^12.14.0`, whose installed `@firebase/firestore` type definitions export both `connectFirestoreEmulator(firestore, host, port)` and `documentId()`.
- Java `26.0.1` and Firebase CLI `15.5.1` are installed locally, confirming the Firestore Emulator can run without installing new global runtimes.

---

## 4. Proposed Code Changes (Detailed 7-Point Analysis)

### Change 1: Firebase Emulator Configuration & Rules Reference
- **Current File & Function:** [`firebase.json`](../firebase.json) (root JSON configuration).
- **Existing Behavior:** Contains only `{"firestore":{"indexes":"firestore.indexes.json"}}`. Running `firebase emulators:start` fails or lacks fixed port/UI configuration.
- **Problem Being Solved:** Local development has no standardized Firestore Emulator port (`8080`) or Emulator UI (`4000`) definition and no `rules` path for emulator enforcement.
- **Proposed Change:** Add `"rules": "firestore.rules"` under `"firestore"` (once exact live rules are copied from Console) and add `"emulators": { "firestore": { "host": "127.0.0.1", "port": 8080 }, "ui": { "enabled": true, "port": 4000 }, "singleProjectMode": true }`. Do **not** configure an Auth emulator block.
- **Expected Read Reduction:** Enables `0` production Firestore reads during all local UI and integration testing.
- **Potential Regression Risks:** Adding `"rules": "firestore.rules"` means someone running `firebase deploy` later could push `firestore.rules` if mismatched with Console. *Mitigation:* Only populate `firestore.rules` with the exact verbatim rules copied from Firebase Console, and never run `firebase deploy` in Phase 0B.
- **Required Tests:** Run `npx firebase emulators:start --only firestore` and confirm Firestore starts on `127.0.0.1:8080` and UI loads at `http://127.0.0.1:4000`.

---

### Change 2: Client Firebase Initialization & Production-Access Safeguard
- **Current File & Function:** [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) — `getFirebaseDb()` (lines 39–48) and `getFirebaseAuth()` (lines 27–36).
- **Existing Behavior:** `getFirebaseDb()` initializes `getFirestore(app)` directly from `NEXT_PUBLIC_FIREBASE_*` in all environments with zero emulator wiring and zero safeguards preventing local `next dev` from reading production Firestore.
- **Problem Being Solved:** Local development silently hits production Firestore (`career-radar-ai`), inflating production read counts during developer testing; conversely, missing environment checks could risk leaking emulator config into production builds.
- **Proposed Change:**
  - Leave `getFirebaseAuth()` completely untouched (no Auth Emulator).
  - Inside `getFirebaseDb()`, track a module-level `let firestoreEmulatorConnected = false`:
    1. Parse:
       - `const isDev = process.env.NODE_ENV === "development";`
       - `const useEmulator = process.env.NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true";`
       - `const allowProdInDev = process.env.NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV === "true";`
       - `const isLocalHostname = typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");`
    2. **Emulator Path:** Only when `isDev && useEmulator && isLocalHostname`:
       - Read `host = process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST || "127.0.0.1"` and `port = Number(process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT || 8080)`.
       - Call `connectFirestoreEmulator(db, host, port)` once (`firestoreEmulatorConnected = true`) and log `[Firebase] Firestore Emulator enabled at ${host}:${port}`.
    3. **Anti-Accidental-Prod Guard:** When `isDev && !useEmulator && !allowProdInDev`:
       - Throw an explicit configuration error: `"[Firebase Safety Guard] Local development is blocked from connecting to production Firestore. Set NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true in frontend/.env.local, or explicitly set NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV=true."`
    4. **Production Path (`NODE_ENV === "production"`):** Never calls `connectFirestoreEmulator` regardless of `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR`, always connecting to the production `career-radar-ai` Firestore instance.
- **Expected Read Reduction:** Eliminates `100%` of developer-induced production reads during local frontend development (`next dev`).
- **Potential Regression Risks:**
  - Any developer running `npm run dev` without updating `.env.local` will hit the safety guard error until they set `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true` (intentional fail-safe).
  - Running `npm run build && npm run start` locally sets `NODE_ENV=production`, which intentionally uses production config (must not be used for emulator tests).
  - Hot Module Replacement (HMR) in Next.js could invoke `getFirebaseDb()` multiple times; calling `connectFirestoreEmulator` twice on an already-started Firestore instance throws an SDK error. *Mitigation:* Guard with `firestoreEmulatorConnected` and try/catch check on `db` initialization.
- **Required Tests:**
  1. `NODE_ENV=development` + `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true` $\rightarrow$ connects to `127.0.0.1:8080`.
  2. `NODE_ENV=development` + `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=false` (no prod override) $\rightarrow$ fails fast with safety guard error (zero prod network requests).
  3. `npm run build` (`NODE_ENV=production`) $\rightarrow$ compiles cleanly and never references emulator at runtime.

---

### Change 3: Environment Variable Documentation & Local Emulator Defaults
- **Current Files:** [`frontend/.env.example`](../frontend/.env.example) (tracked) and `frontend/.env.local` (gitignored).
- **Existing Behavior:** Contains only the 7 `NEXT_PUBLIC_FIREBASE_*` keys.
- **Problem Being Solved:** Developers have no documented or configured flags to toggle the Firestore Emulator cleanly.
- **Proposed Change:**
  - Append documented emulator variables to `frontend/.env.example` (defaulting to commented/safe example values):
    - `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true`
    - `NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST=127.0.0.1`
    - `NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT=8080`
    - `# NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV=false`
  - Add `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true`, `NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST=127.0.0.1`, and `NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT=8080` to local `frontend/.env.local`.
- **Expected Read Reduction:** Enables explicit emulator mode locally without modifying production hosting env vars (Vercel production omits `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR` and builds with `NODE_ENV=production`).
- **Potential Regression Risks:** None to production if Vercel production env vars do not set `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR`.
- **Required Tests:** Verify `git status` confirms `frontend/.env.local` remains gitignored.

---

### Change 4: Crawler Emulator Routing & Production Write Guard
- **Current File & Function:** [`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts) — `initFirestore()` (lines 13–71).
- **Existing Behavior:** Automatically loads `crawler/serviceAccountKey.json` (which exists on local disk) whenever `DRY_RUN=false` is run locally, writing directly to production Firestore even if the developer only intended local testing.
- **Problem Being Solved:** Local crawler testing (`DRY_RUN=false`) can accidentally mutate or add reads/writes to production `career-radar-ai` Firestore.
- **Proposed Change:**
  - Inside `initFirestore()`:
    1. Check `const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;`
    2. Check `const isCI = process.env.GITHUB_ACTIONS === "true";`
    3. Check `const allowProdWrite = process.env.ALLOW_PROD_CRAWLER_WRITE === "true";`
    4. If `emulatorHost` is set: initialize `admin.initializeApp({ projectId: projectIdEnv })` **without** loading production service account keys and log `[Firestore Service] Connected Admin SDK to Firestore Emulator at ${emulatorHost}` (`firebase-admin` automatically uses `FIRESTORE_EMULATOR_HOST`).
    5. Else if `!isCI && !allowProdWrite`: throw an explicit error refusing to initialize production Admin writes locally (`"[Safety Guard] Refusing production Firestore write outside CI. Set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 for emulator testing, or ALLOW_PROD_CRAWLER_WRITE=true to override."`).
    6. Else (inside GitHub Actions CI or explicit override): run existing credential discovery unchanged.
- **Expected Read Reduction:** Prevents accidental local crawler runs from consuming production `~1,624+` reads and `~350+` writes per test run.
- **Potential Regression Risks:** Manual local production crawler runs will require `ALLOW_PROD_CRAWLER_WRITE=true` alongside `DRY_RUN=false`; GitHub Actions `.github/workflows/sync-opportunities.yml` already sets `GITHUB_ACTIONS=true` automatically, so scheduled syncs are unaffected.
- **Required Tests:**
  - `npx tsc --noEmit` in `crawler/`.
  - Local `DRY_RUN=false` without `FIRESTORE_EMULATOR_HOST` $\rightarrow$ blocked by guard.
  - Local `DRY_RUN=false` + `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` $\rightarrow$ writes strictly to local emulator (`localhost:4000`).

---

### Change 5: Targeted Batch Fetcher `getOpportunitiesByIds(ids)` & Dev-Only Audit Logging
- **Current File & Functions:** [`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts) — lines 1–42 (audit counters/logging), `getOpportunities` (147–200), `getProfile` (61–83), `getSavedOpportunities` (120–127), `getApplications` (347–362), `getOpportunityById` (583–611), `getSimilarOpportunities` (629–695), `getOpportunitiesPaginated` (222–320).
- **Existing Behavior:**
  1. There is no helper to fetch a specific list of opportunity IDs; consumers that only need 3–20 saved or applied opportunities call `getOpportunities()` (full collection scan).
  2. `executionCounters`, `window.__FIRESTORE_AUDIT__`, and `console.log("[Firestore Audit] ...")` execute unconditionally in both development and production builds.
- **Problem Being Solved:**
  1. Dashboard widgets (`SavedOpportunitiesSection`, `ApplicationTrackerBoard`) lack a bounded lookup by ID list.
  2. Production users see internal `[Firestore Audit]` debug logs in browser DevTools.
- **Proposed Change:**
  1. Add `const IS_DEV = process.env.NODE_ENV === "development";` and a helper `auditLog(...args)` + conditional `window.__FIRESTORE_AUDIT__` attachment only when `IS_DEV` is `true` (retaining `console.error` for genuine runtime errors).
  2. Implement `export async function getOpportunitiesByIds(ids: string[]): Promise<Opportunity[]>`:
     - Normalize and deduplicate input IDs: `const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));`
     - If `uniqueIds.length === 0`, return `[]` immediately (`0` Firestore reads).
     - Maintain in-flight deduplication keyed by sorted `uniqueIds.join(",")` (a `Map<string, Promise<Opportunity[]>>`) so concurrent/Strict Mode identical calls share one network batch. *(No persistent full-catalog browser cache.)*
     - Partition `uniqueIds` into chunks of `10` (safe across all Firestore versions and emulators; `documentId()` + `where(documentId(), "in", chunk)`).
     - Execute chunk queries in parallel via `Promise.all`, map docs using a shared `mapDocToOpportunity(d)` helper (deduplicating the repeated mapping logic in `firestore.ts`), and sort results by `getTimestampMs(b.createdAt) - getTimestampMs(a.createdAt)` to match existing display order.
     - Log `[Firestore Audit] query=getOpportunitiesByIds requested=${uniqueIds.length} docsReturned=${results.length}` in dev mode only.
- **Expected Read Reduction:** Reduces lookups for $K$ saved/tracked opportunities from `~800+` reads (full scan) to **$\le K$ reads** (e.g., `5` saved items = `5` reads, **99.4% reduction**; `0` saved items = `0` reads, **100% reduction**).
- **Potential Regression Risks:**
  - If an opportunity ID was deleted from Firestore, `where(documentId(), "in", chunk)` silently omits it rather than failing (matches prior `allOpps.filter(...)` behavior).
  - Chunk size `10` vs `30`: using `10` costs `1` query per 10 IDs (same total document reads billed by Firestore, max 10 docs/query, safer with emulator and older limits).
  - **Firestore Index Check:** Single `where(documentId(), "in", chunk)` with no `orderBy` uses Firestore's built-in `__name__` index and requires **zero** custom composite indexes.
- **Required Tests:**
  - Empty array `[]` returns `[]` with `0` reads.
  - Non-existent IDs are ignored gracefully without crashing.
  - List of `15` IDs (spanning `2` chunks of `10` + `5`) returns all existing matching `Opportunity` objects sorted newest-first.

---

### Change 6: `SavedOpportunitiesSection` & `ApplicationTrackerBoard` Read Reduction
- **Current File & Components:** [`frontend/components/auth/DashboardContent.tsx`](../frontend/components/auth/DashboardContent.tsx)
  - `SavedOpportunitiesSection`: `loadSaved()` (lines 91–116) and `syncBookmarks()` (lines 118–130).
  - `ApplicationTrackerBoard`: `loadData()` (lines 466–483), `handleStatusChange` fallback (`527`), `handleToggleSave` fallback (`547`).
- **Existing Behavior:**
  - `SavedOpportunitiesSection.loadSaved()` calls `[getSavedOpportunities(uid), getOpportunities()]` and filters client-side.
  - `SavedOpportunitiesSection.syncBookmarks()` (invoked on every `bookmark-updated` event) **also** calls `[getSavedOpportunities(uid), getOpportunities()]` — triggering a full collection scan whenever cache is cold/expired on bookmark change.
  - `ApplicationTrackerBoard.loadData()` calls `[getOpportunities(), getSavedOpportunities(uid), getApplications(uid), getProfile(uid)]`.
- **Problem Being Solved:** Displaying saved bookmarks and tracked applications downloads the entire `opportunities` collection on mount and on stale `bookmark-updated` events.
- **Proposed Change:**
  - **`SavedOpportunitiesSection`:**
    1. In `loadSaved()`: fetch `savedIds = await getSavedOpportunities(user.uid)`, then `saved = await getOpportunitiesByIds(savedIds)`.
    2. In `syncBookmarks()`: fetch `savedIds = await getSavedOpportunities(user.uid)`, then `saved = await getOpportunitiesByIds(savedIds)`.
    3. Preserve optimistic unsave in `handleUnsave()`, loading skeleton, empty state, and `OpportunityCard` props identically.
  - **`ApplicationTrackerBoard`:**
    1. In `loadData()`: fetch `[bookmarks, apps, prof] = await Promise.all([getSavedOpportunities(user.uid), getApplications(user.uid), getProfile(user.uid)])`.
    2. Compute `neededIds = Array.from(new Set([...bookmarks, ...apps.map((a) => a.opportunityId)]))`.
    3. Fetch `relevantOpps = await getOpportunitiesByIds(neededIds)`.
    4. Set state (`setOpportunities(relevantOpps)`, `setSavedIds(bookmarks)`, `setApplications(apps)`, `setProfile(prof)`).
    5. Note on `syncBookmarks` / `syncApplications` inside `ApplicationTrackerBoard`: if a user bookmarks/tracks a brand-new opportunity *from another open component* while Dashboard is mounted, `syncBookmarks()` / `syncApplications()` currently only updates `savedIds` / `applications`; if an ID is missing from `opportunities` state, fetch just the missing IDs via `getOpportunitiesByIds(missingIds)` and merge them into `opportunities`!
- **Expected Read Reduction:**
  - `SavedOpportunitiesSection` mount & bookmark sync: `~800+` reads $\rightarrow$ **$K_{\text{saved}}$ reads** (`0` if no bookmarks).
  - `ApplicationTrackerBoard` mount: `~800+` reads $\rightarrow$ **$K_{\text{saved } \cup \text{ applied}}$ reads** (`0` if empty).
  - Note: `AIRecommendationsCount` and `AIRecommendationsSection` on `/dashboard` still invoke `getOpportunities()` until Phase 2 backend migration (per deferred scope).
- **Potential Regression Risks:**
  - In `ApplicationTrackerBoard`, if a user updates a bookmark on a card inside `AIRecommendationsSection` on `/dashboard` (which shows cards not yet in `ApplicationTrackerBoard`'s `opportunities` array), `syncBookmarks` alone wouldn't have that opportunity object unless missing IDs are fetched. *Mitigation:* In `ApplicationTrackerBoard.syncBookmarks` and `syncApplications`, check which returned IDs are not already in `opportunities` state and fetch only those missing IDs with `getOpportunitiesByIds`.
- **Required Tests:**
  - Bookmarking/unbookmarking on `/dashboard` updates `SavedOpportunitiesSection` and `ApplicationTrackerBoard` immediately without calling `getOpportunities()`.
  - Changing tracker status updates columns accurately; empty state renders when `savedIds` and `applications` are empty (`0` opportunity reads).

---

### Change 7: Remove Redundant `bookmark-updated` Application Refetch in Explorer
- **Current File & Function:** [`frontend/components/opportunities/OpportunitiesExplorer.tsx`](../frontend/components/opportunities/OpportunitiesExplorer.tsx) — `useEffect` lines 172–181.
- **Existing Behavior:** Registers both `window.addEventListener("tracker-updated", fetchApplications)` and `window.addEventListener("bookmark-updated", fetchApplications)`.
- **Problem Being Solved:** Every bookmark toggle needlessly re-reads the entire `users/{uid}/applications` subcollection even though bookmarking does not change application tracker statuses.
- **Proposed Change:** Remove `window.addEventListener("bookmark-updated", fetchApplications)` and its corresponding `removeEventListener` from lines 176 and 179.
- **Expected Read Reduction:** Eliminates `#applications` subcollection reads on every bookmark action while on `/opportunities`.
- **Potential Regression Risks:** None; `tracker-updated` remains registered for actual status changes.
- **Required Tests:** Toggle a bookmark in Explorer; verify `getSavedOpportunities` syncs and `getApplications` is not executed.

---

### Change 8: Local Emulator Scripts & Synthetic Seed Utility
- **Current Files:** [`frontend/package.json`](../frontend/package.json) and a new dev-only script (e.g., `crawler/src/seed-emulator.ts` or root script).
- **Existing Behavior:** No script exists to start the Firestore Emulator or populate synthetic data into it cleanly.
- **Problem Being Solved:** Developers need a repeatable, zero-production-touch way to populate synthetic opportunities (`mockOpportunities` or synthetic fixtures) into the local Firestore Emulator (`127.0.0.1:8080`).
- **Proposed Change:**
  - Add npm scripts in `frontend/package.json` (`"emulator:firestore": "firebase emulators:start --only firestore"` — or in root `package.json`? Since root has no `package.json`, add helper scripts in `frontend/package.json` referencing `../firebase.json` or run `firebase emulators:start --only firestore` from repo root).
  - Create a small standalone TypeScript script `crawler/src/seed-emulator.ts` (and `"seed:emulator": "ts-node src/seed-emulator.ts"` in `crawler/package.json`) that:
    - Hard-aborts if `process.env.FIRESTORE_EMULATOR_HOST` is not set or does not target `127.0.0.1` / `localhost` (never touches production!).
    - Writes ~15–20 **synthetic test opportunities** (covering all 5 categories and multiple sources, active + 1 expired record) into the local Firestore Emulator.
- **Expected Read Reduction:** Enables end-to-end local testing with synthetic data and `0` production reads/writes.
- **Potential Regression Risks:** Script accidentally run against prod. *Mitigation:* Hard check requiring `FIRESTORE_EMULATOR_HOST` to start with `127.0.0.1:` or `localhost:`, initialized via `{ projectId }` without any service account credentials.
- **Required Tests:** Run `seed:emulator` without `FIRESTORE_EMULATOR_HOST` (must abort); run with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` (populates emulator UI at `localhost:4000`).

---

## 5. File-by-File Implementation Sequence

Execute in this exact order to maintain safety invariants at every step:

1. **Manual Pre-Step (User Action):** Copy exact active Firestore Security Rules from Firebase Console (`career-radar-ai`) into root `firestore.rules`.
2. **`firebase.json`:** Configure `firestore.rules` and local `emulators` (`firestore: 8080`, `ui: 4000`).
3. **`frontend/.env.example` & `frontend/.env.local`:** Document and enable `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true` locally.
4. **`frontend/lib/firebase/config.ts`:** Add gated `connectFirestoreEmulator()` and the dev-mode accidental-production guard in `getFirebaseDb()` (leaving `getFirebaseAuth()` unchanged).
5. **`crawler/src/services/firestore.ts`:** Add `FIRESTORE_EMULATOR_HOST` routing and `!GITHUB_ACTIONS && !ALLOW_PROD_CRAWLER_WRITE` local production write guard.
6. **`crawler/src/seed-emulator.ts` & `crawler/package.json`:** Add guarded synthetic test data seeder for the local emulator.
7. **`frontend/lib/firestore.ts`:** Gate audit logs/globals to `NODE_ENV === "development"` and implement `getOpportunitiesByIds(ids)`.
8. **`frontend/components/auth/DashboardContent.tsx`:** Update `SavedOpportunitiesSection` (`loadSaved`, `syncBookmarks`) and `ApplicationTrackerBoard` (`loadData`, `syncBookmarks`, `syncApplications`) to use `getOpportunitiesByIds()`.
9. **`frontend/components/opportunities/OpportunitiesExplorer.tsx`:** Remove `bookmark-updated` listener from `fetchApplications`.

---

## 6. Validation Plan

Every check below must pass before committing Phase 0B to `chore/career-radar-2.0-phase-0`:

| # | Check | Command / Verification Method | Pass Criteria |
|---|---|---|---|
| 1 | **Frontend ESLint** | `cd frontend && npm run lint` | Exit code `0`, `0` errors, `0` warnings. |
| 2 | **Frontend TypeScript** | `cd frontend && npx tsc --noEmit` | Exit code `0`, `0` type errors. |
| 3 | **Frontend Production Build** | `cd frontend && npm run build` | Compiles cleanly with `NODE_ENV=production`; verify built bundle does not connect to emulator. |
| 4 | **Crawler TypeScript** | `cd crawler && npx tsc --noEmit` | Exit code `0`, `0` type errors. |
| 5 | **Safety Guards Verification** | a) Run `next dev` with `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=false` (and no prod override).<br>b) Run `DRY_RUN=false npm start` in `crawler/` without `FIRESTORE_EMULATOR_HOST`. | Both fail fast with explicit safety guard errors before issuing any Firestore network call. |
| 6 | **Firestore Emulator Isolation Test** | Start `firebase emulators:start --only firestore`, seed synthetic data with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`, open `next dev` with `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true`. | Browser DevTools Network tab shows Firestore RPC traffic going **only** to `http://127.0.0.1:8080` (and **zero** Firestore RPC requests to `firestore.googleapis.com`). Emulator UI (`localhost:4000`) shows synthetic records. |
| 7 | **Dashboard Saved Opportunities Verification** | Open `/dashboard` in emulator mode with 2 synthetic bookmarked opportunities; inspect `[Firestore Audit]` logs & `window.__FIRESTORE_AUDIT__`. | `SavedOpportunitiesSection` executes `getSavedOpportunities` + `getOpportunitiesByIds` (`<= 2` opportunity docs read), **not** `getOpportunities()`. |
| 8 | **Bookmark Synchronization Verification** | Toggle bookmark on `/dashboard` and `/opportunities`; inspect `[Firestore Audit]` logs. | `syncBookmarks` invokes `getOpportunitiesByIds` (not `getOpportunities()`); Explorer bookmark toggle does **not** invoke `getApplications()`. |
| 9 | **Application Tracker Verification** | Move a synthetic opportunity across `Saved` $\rightarrow$ `Applied` $\rightarrow$ `Interview` $\rightarrow$ `Offer` in `ApplicationTrackerBoard`; reload `/dashboard`. | Tracker persists in local Emulator UI (`users/{uid}/applications`), `ApplicationTrackerBoard` loads via `getOpportunitiesByIds` for saved/applied IDs only. |

> [!IMPORTANT]
> **Proving Zero Production Access During Emulator Testing:**  
> Do **not** rely solely on short-window Firebase Console usage graphs (which lag and aggregate other background activity). Confirm zero production Firestore access by verifying all three together:
> 1. **Browser DevTools Network Tab:** Filter for `firestore.googleapis.com` — must show **0 requests**; all Firestore WebChannel/REST requests must target `127.0.0.1:8080`.
> 2. **Emulator UI & Request Log (`localhost:4000`):** Every read/write executed by the app appears in the local Emulator Requests/Data viewer.
> 3. **Code/Env Guard Verification:** Confirm `connectFirestoreEmulator` executed before any `getDoc`/`getDocs` call (logged via `[Firebase] Firestore Emulator enabled`).

---

## 7. Risks and Unresolved Dependencies

1. **Unresolved Dependency — Production `firestore.rules`:** The exact live Firestore Security Rules are not in Git and cannot be pulled read-only via CLI `15.5.1` without modifying local config. **Action needed:** Manually copy them from Firebase Console before creating `firestore.rules`.
2. **Firebase Auth vs. Firestore Rules Interaction in Emulator:** Because Firebase Authentication stays connected to the real project (no Auth Emulator), when `firebase emulators:start --only firestore` runs with real production `firestore.rules`, verify whether the Firestore Emulator accepts the live Firebase Auth JWT or if the Auth token `aud`/project check works seamlessly with `singleProjectMode: true` and matching `projectId: career-radar-ai`. *(Needs verification during Step 6 of validation.)*
3. **Remaining `getOpportunities()` Callers:** `PersonalizedFeed.tsx`, `AIRecommendationsCount`, `AIRecommendationsSection`, and `admin/page.tsx` (Quality tab) will **still** call `getOpportunities()` after Phase 0B (intentionally deferred to Phase 2 backend migration). On `/dashboard`, `SavedOpportunitiesSection` and `ApplicationTrackerBoard` will no longer call `getOpportunities()`, though sibling `AIRecommendationsCount`/`AIRecommendationsSection` on the same page still will until Phase 2.
4. **Crawler Hardcoded Key Fallback:** `crawler/src/services/firestore.ts:45` still contains a personal `Downloads` fallback path; leave unrelated credential discovery intact for CI/manual prod runs behind the new `!isCI && !allowProdWrite` guard, and clean up later in Phase 3.

---

*Plan saved. Ready for your review and approval before implementing Phase 0B.*

---

## 8. Executed Implementation & Verification Record (Stages 1A–5)

Phase 0B was executed incrementally across Stages 1A through 5 without touching production Firestore, without modifying crawler scraping logic, and **without starting the Neon PostgreSQL migration**.

### 8.1 Delivered Scope

1. **Firebase Emulator Isolation (Stage 1A):**
   - Configured [`firebase.json`](../firebase.json) with `"rules": "firestore.rules"`, Firestore Emulator on `127.0.0.1:8080`, Emulator UI on port `4000`, and `"singleProjectMode": true`.
   - Captured exact production rules verbatim into [`firestore.rules`](../firestore.rules): `/users/{userId}` and subcollections (`/saved_opportunities/{opportunityId}`, `/applications/{opportunityId}`) require `request.auth != null && request.auth.uid == userId`; `/opportunities/{opportunityId}` allows `allow read: if true` and `allow write: if request.auth != null && request.auth.token.email == "aadiiii18op@gmail.com"`.
   - Updated [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) (`getFirebaseDb()`) to connect once to the local emulator when `NODE_ENV === "development"` and `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true"`, verify reachability, and throw `[Firebase Safety Guard]` rather than silently falling back to production Firestore. `getFirebaseAuth()` was left unchanged (no Auth Emulator).

2. **Crawler Production-Write Safety & Branch Restriction (Stage 2 + Security Correction):**
   - Updated [`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts) with `assertFirestoreAuthorized()`, `verifyEmulatorReachable()`, and `getAuthorizedFirestoreDb()` gating `initFirestore()`, `isDuplicateHash()`, and `upsertOpportunity()`. Local runs and non-authorized environments block production writes by default; `GITHUB_ACTIONS=true` alone does not grant production access; `ALLOW_PROD_CRAWLER_WRITE=true` is explicitly required unless running in validated `FIRESTORE_EMULATOR_HOST` mode (`127.0.0.1` or `localhost`).
   - Updated [`.github/workflows/sync-opportunities.yml`](../.github/workflows/sync-opportunities.yml) line `40` to set `ALLOW_PROD_CRAWLER_WRITE: ${{ github.ref == 'refs/heads/main' && 'true' || 'false' }}` while preserving the `0 */12 * * *` cron schedule and `workflow_dispatch`.
   - Added 8 automated safety tests in [`crawler/src/services/__tests__/firestore.safety.test.ts`](../crawler/src/services/__tests__/firestore.safety.test.ts) covering local block, CI unauth block, explicit prod auth, emulator isolation, invalid emulator hosts/ports, unavailable emulator fail-closed behavior, and live emulator insert/dedup/skip/update round-trips.

3. **Targeted Firestore Reads & Dashboard Read Reductions (Stage 3):**
   - Added [`getOpportunitiesByIds(ids)`](../frontend/lib/firestore.ts) using `where(documentId(), "in", chunk)` chunked at `FIRESTORE_IN_QUERY_LIMIT = 30`, with input deduplication, preserved requested order, safe missing-doc omission, zero reads on `[]`, and dev-only audit logging (`NODE_ENV === "development"`).
   - Refactored `SavedOpportunitiesSection` (`loadSaved`, `syncBookmarks`) and `ApplicationTrackerBoard` (`loadData`, `ensureOpportunitiesLoaded`, `syncBookmarks`, `syncApplications`) in [`frontend/components/auth/DashboardContent.tsx`](../frontend/components/auth/DashboardContent.tsx) to fetch only saved IDs and `savedIds ∪ applications` IDs via `getOpportunitiesByIds()`.
   - Removed the redundant `bookmark-updated` $\rightarrow$ `fetchApplications` listener in [`frontend/components/opportunities/OpportunitiesExplorer.tsx`](../frontend/components/opportunities/OpportunitiesExplorer.tsx).

4. **Remaining Full-Collection Reads:**
   - Intentionally retained in `AIRecommendationsCount` (`DashboardContent.tsx:215`), `AIRecommendationsSection` (`DashboardContent.tsx:276`), `PersonalizedFeed` (`PersonalizedFeed.tsx:75,90`), `AdminPage` quality tab (`app/admin/page.tsx:68`), and admin utility functions (`archiveExpiredOpportunities`, `getOpportunityStats`, `getDataQualityMetrics`, `getDuplicateReport` in `frontend/lib/firestore.ts`) until PostgreSQL backend migration.

5. **Stage 4 Findings Resolved in Stage 5:**
   - **Secure View Counter Route Handler:** Replaced direct client `updateDoc` in `incrementOpportunityViews()` with server-only `POST /api/opportunities/[id]/view` ([`route.ts`](../frontend/app/api/opportunities/[id]/view/route.ts), [`view-counter.ts`](../frontend/lib/server/view-counter.ts), [`admin.ts`](../frontend/lib/firebase/admin.ts)) using `firebase-admin` transactionally (`FieldValue.increment(1)` on `views` only), rejecting invalid IDs, unexpected JSON bodies, cross-origin requests, missing documents (`404`), and rapid IP/ID repeat increments (`429`), without weakening `firestore.rules`.
   - **Card Category Fallback:** Added `DEFAULT_CATEGORY_STYLE` and `getCategoryStyle()` in [`frontend/lib/categories.ts`](../frontend/lib/categories.ts) and updated [`OpportunityCard.tsx`](../frontend/components/opportunities/OpportunityCard.tsx) and [`OpportunityDetailClient.tsx`](../frontend/components/opportunities/OpportunityDetailClient.tsx) to prevent runtime crashes on unrecognized categories while preserving all 5 valid category styles.

### 8.2 Verification & Known Limitations

- **Stage 4 Verification Summary:** Static checks (`eslint`, `frontend` `tsc`, `next build`, `crawler` `tsc`), zero audit strings in `frontend/.next/static`, all `8` crawler safety/emulator suites, Stage 4 data-layer emulator checks (`getOpportunitiesPaginated`, `getOpportunityById`, `getSimilarOpportunities`, `getOpportunitiesByIds`, `firestore.rules` denial, `executionCounters.getOpportunities === 0`), non-main CI simulation exit `1`, and live browser checks (`/`, `/opportunities` Page 1/Page 2/filter, `/opportunities/syn_01`, unauthenticated `/dashboard` & `/profile` redirect to `/login`, and emulator-stopped fail-closed check with `0` `firestore.googleapis.com` requests) all passed.
- **Outstanding Authentication & Browser-Testing Limitations:** Interactive browser UI flows requiring an authenticated session (`/dashboard` live Saved Opportunities rendering, Kanban tracker drag/status mutations, live bookmarking, and `/profile` form updates) remain unverified in a headless browser because no live authenticated Firebase Auth session was signed in; those paths were verified via `ProtectedRoute` redirect checks in browser and targeted data-layer / rules checks against synthetic data in the Node Firestore Emulator suite.
- **Backend Credential Requirement (Production):** `frontend/.env.local` contains emulator and public Web SDK variables only; before production deployment uses `/api/opportunities/[id]/view`, hosting must configure server-only `FIREBASE_SERVICE_ACCOUNT` (or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`). Otherwise the endpoint fails closed cleanly with HTTP `503`.
