# CareerRadarAI 2.0 — Phase 0A: Repository Safety & Architecture Baseline Audit

*(Audit-only pass: no project files were modified, deleted, overwritten, committed, pushed, or deployed.)*

---

## 1. Git and Repository State

| Check | Status | Classification | Details |
|---|---|---|---|
| **Current Branch** | `main` (tracking `origin/main`, up to date) | **Verified** | `git status` / `git branch -a` |
| **Latest Commit** | `4f716a4` — *"Add Firestore cursor pagination, crawler pipeline fixes, README, and project report"* | **Verified** | Preceded by `a95da0b`, `535f26f` |
| **Existing Branches** | `* main`, `remotes/origin/main` | **Verified** | No `chore/career-radar-2.0-phase-0` branch exists yet |
| **Remote Repository** | `origin` $\rightarrow$ `https://github.com/aadiiii18op-18/career-radar-ai.git` | **Verified** | No embedded credentials or tokens in remote URL |
| **Working Tree Status** | **Unclean** — 1 untracked file: `CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md` | **Verified** | No modified tracked files; 1 untracked blueprint markdown file from the prior turn |

> [!WARNING]
> **Branch Creation Halted per Safety Rule:** Because the working tree contains the untracked file [`CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md`](./CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md), `chore/career-radar-2.0-phase-0` was **not** created, and nothing was stashed, reset, or committed. Commit or intentionally handle this untracked file before creating the Phase 0 branch.

---

## 2. Project Structure and Runtime Baseline

### Directory Layout (**Verified**)
- **Frontend:** [`frontend/`](../frontend) — Next.js `16.2.7` (App Router + Turbopack), React `19.2.4`, TypeScript `^5`, Tailwind CSS `^4`, Framer Motion `^12.40.0`, Firebase Web SDK `^12.14.0`, ESLint `^9` (`eslint-config-next` `16.2.7`).
- **Crawler:** [`crawler/`](../crawler) — Node.js + TypeScript `^5.4.5`, `ts-node` `^10.9.2`, `axios` `^1.6.8`, `cheerio` `^1.2.0`, `firebase-admin` `^12.0.0`.
- **Firebase Config (Root):** [`firebase.json`](../firebase.json), [`.firebaserc`](../.firebaserc), [`firestore.indexes.json`](../firestore.indexes.json).
- **Automation:** [`.github/workflows/sync-opportunities.yml`](../.github/workflows/sync-opportunities.yml) — runs `cd crawler && npm start` every 12 hours (`0 */12 * * *`) plus `workflow_dispatch`.
- **Package Managers & Lockfiles:** `npm` across both workspaces (`frontend/package-lock.json`, `crawler/package-lock.json`).

### Runtime Versions & Available Scripts (**Verified**)
- **Node.js:** `v24.11.1` (note: GitHub Actions workflow pins Node `20`)
- **npm:** `11.6.2`
- **Firebase CLI:** `15.5.1`
- **Java Runtime:** `java version "26.0.1"` (satisfies Firestore Emulator JVM prerequisite)
- **Scripts:**
  - `frontend/package.json`: `dev` (`next dev`), `build` (`next build`), `start` (`next start`), `lint` (`eslint`) — no separate `typecheck` script (`tsc --noEmit` runs inside `next build` or manually via `npx tsc --noEmit`).
  - `crawler/package.json`: `start` (`ts-node src/index.ts`), `build` (`tsc`) — no lint or test scripts.

---

## 3. Firebase Configuration Status

| Artifact / Setting | Finding | Classification |
|---|---|---|
| [`.firebaserc`](../.firebaserc) | Configures `"default": "career-radar-ai"`. | **Verified** |
| [`firebase.json`](../firebase.json) | Contains only `{"firestore":{"indexes":"firestore.indexes.json"}}`. No `emulators` block, no `firestore.rules` reference. | **Verified** |
| [`firestore.indexes.json`](../firestore.indexes.json) | Defines 9 composite indexes on `opportunities` (`isActive` + `category`/`source` + `createdAt`/`deadline`). | **Verified** |
| Firestore Security Rules (`firestore.rules`) | **Not present anywhere in the repository.** Rules currently live only in the Firebase Console. | **Not found** *(live rules **Need manual verification**)* |
| Firebase Client Config ([`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts)) | Uses lazy singletons `getFirebaseAuth()` and `getFirebaseDb()` initialized from `NEXT_PUBLIC_FIREBASE_*`. Zero emulator connection code (`connectFirestoreEmulator`). | **Verified** |
| Firebase Admin Config ([`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts)) | Initializes `firebase-admin` via `FIREBASE_SERVICE_ACCOUNT`, `GOOGLE_APPLICATION_CREDENTIALS`, local `serviceAccountKey.json` paths, a hardcoded `Downloads` path fallback, or default `projectId`. | **Verified** |

---

## 4. Firestore Emulator Readiness

- **Current Status:** **Not configured** (`firebase.json` lacks an `emulators` section, `firestore.rules` does not exist locally, and `frontend/lib/firebase/config.ts` does not call `connectFirestoreEmulator`). **Verified.**
- **Local Tooling Prerequisite Status:** `firebase` CLI (`15.5.1`) and Java (`26.0.1`) are already installed on this machine, so the Firestore Emulator can run locally as soon as configuration is added. **Verified.**
- **Requirements for Safe Local Emulator Isolation (Design for Phase 0B — not implemented yet):**
  1. Add `"emulators": { "firestore": { "port": 8080 }, "ui": { "enabled": true, "port": 4000 } }` and `"rules": "firestore.rules"` to [`firebase.json`](../firebase.json).
  2. Add a local [`firestore.rules`](../firestore.rules) file matching production security rules (needs manual copy/verification from Firebase Console before deploying rules!).
  3. Update [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) to call `connectFirestoreEmulator(db, host, port)` **only** when `process.env.NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true"` and `process.env.NODE_ENV !== "production"` (guarded by a module boolean so it executes once).
  4. **Guardrail against accidental production reads in dev:** In `getFirebaseDb()`, when `process.env.NODE_ENV === "development"` and `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR !== "true"`, require an explicit opt-in flag (e.g., `NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV=true`)—or throw/refuse initialization in local dev—so forgetting `.env.local` flags cannot silently hit production Firestore. Production builds (`NODE_ENV === "production"`) bypass the emulator block completely and always connect to production Firebase.
  5. Keep Firebase Authentication untouched (Auth continues against configured project; no `connectAuthEmulator`).
  6. Note on crawler testing: `firebase-admin` automatically routes to the Firestore Emulator when `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` is set in the environment (**Inferred** from `firebase-admin` behavior; **Needs manual verification** against `crawler/src/services/firestore.ts` credential path check, since `initFirestore()` still checks `serviceAccountKey.json` first).

---

## 5. Firestore Read-Amplification Audit (`frontend/`)

All `getDocs()` and `getDoc()` SDK calls in `frontend/` are centralized inside [`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts). Zero `onSnapshot()` listeners exist anywhere in `frontend/` (**Verified**).

### 5.1 Full-Collection & Unbounded Read Paths (`getOpportunities()`)

| # | File & Line | Initiating Component / Function | Query Scope | Trigger / Lifecycle | Env | Estimated Read Impact |
|---|---|---|---|---|---|---|
| 1 | [`PersonalizedFeed.tsx:75,90`](../frontend/components/opportunities/PersonalizedFeed.tsx#L71-L107) | `PersonalizedFeed` $\rightarrow$ `loadFeedData()` | **Full collection** (`getOpportunities()` $\rightarrow$ `getDocs(collection("opportunities"))`) | Initial `/` mount, `user` / `authLoading` change, and error fallback at line `181` | Both | **~800+ docs** per cold load / cache miss (doubled in React Strict Mode dev if not deduped by `inflightOpportunitiesPromise`) |
| 2 | [`DashboardContent.tsx:99`](../frontend/components/auth/DashboardContent.tsx#L91-L116) | `SavedOpportunitiesSection` $\rightarrow$ `loadSaved()` | **Full collection** (`getOpportunities()`) + user `saved_opportunities` | Initial `/dashboard` mount / `user` change | Both | **~800+ docs** on cold load (shared with other Dashboard widgets only if cache/inflight active) |
| 3 | [`DashboardContent.tsx:122`](../frontend/components/auth/DashboardContent.tsx#L118-L153) | `SavedOpportunitiesSection` $\rightarrow$ `syncBookmarks()` | **Full collection** (`getOpportunities()`) + user `saved_opportunities` | **`bookmark-updated` window event** (line `135`) and unsave error fallback (`152`) | Both | **Confirmed:** Bookmark changes **still invoke `getOpportunities()`** here! `0` reads if `<5m` cache hit, **~800+ docs** if cache expired/cold |
| 4 | [`DashboardContent.tsx:219`](../frontend/components/auth/DashboardContent.tsx#L211-L235) | `AIRecommendationsCount` | **Full collection** (`getOpportunities()`) + `getProfile` | Initial `/dashboard` mount / `user` change | Both | **~800+ docs** on cold load (deduped in-flight with sibling Dashboard widgets) |
| 5 | [`DashboardContent.tsx:280`](../frontend/components/auth/DashboardContent.tsx#L265-L306) | `AIRecommendationsSection` $\rightarrow$ `loadRecommendations()` | **Full collection** (`getOpportunities()`) + `getProfile` + `getSavedOpportunities` | Initial `/dashboard` mount / `user` change | Both | **~800+ docs** on cold load (`syncBookmarks` at line `307` does *not* call `getOpportunities()`) |
| 6 | [`DashboardContent.tsx:469`](../frontend/components/auth/DashboardContent.tsx#L466-L483) | `ApplicationTrackerBoard` $\rightarrow$ `loadData()` | **Full collection** (`getOpportunities()`) + bookmarks + apps + profile | Initial `/dashboard` mount / `user` change, and error fallbacks (`527`, `547`) | Both | **~800+ docs** on cold load (`syncApplications`/`syncBookmarks` at lines `485–495` only read subcollections) |
| 7 | [`admin/page.tsx:68`](../frontend/app/admin/page.tsx#L65-L92) & [`firestore.ts:428`](../frontend/lib/firestore.ts#L427-L442) | `AdminPage` $\rightarrow$ `loadMetrics()` & `archiveExpiredOpportunities()` | **Full collection** (`getOpportunities()`) | Switching to `"quality"` tab (`admin/page.tsx:87`) or clicking archive expired | Both | **~800+ docs** per cold quality audit |

### 5.2 Bounded / Targeted Read Paths (**Verified**)

| File & Line | Initiating Function | Query Scope | Trigger | Env | Read Impact |
|---|---|---|---|---|---|
| [`OpportunitiesExplorer.tsx:86`](../frontend/components/opportunities/OpportunitiesExplorer.tsx#L76-L115) $\rightarrow$ [`firestore.ts:222`](../frontend/lib/firestore.ts#L222-L320) | `getOpportunitiesPaginated()` | **Bounded** (`limit(21)` + `startAfter`, no fallback to `getOpportunities()`) | Mount, filter/sort change, Next/Prev page | Both | **$\le 21$ docs** per page |
| [`OpportunityDetailClient.tsx:70`](../frontend/components/opportunities/OpportunityDetailClient.tsx#L70) $\rightarrow$ [`firestore.ts:583`](../frontend/lib/firestore.ts#L583-L611) | `getOpportunityById(id)` | **Bounded** (`getDoc`, 1 doc) | Detail page load | Both | **1 doc** |
| [`OpportunityDetailClient.tsx:76`](../frontend/components/opportunities/OpportunityDetailClient.tsx#L76) $\rightarrow$ [`firestore.ts:629`](../frontend/lib/firestore.ts#L629-L695) | `getSimilarOpportunities(opp)` | **Bounded** (`where("category", "==", ...)` + `limit(10)`) | Detail page load | Both | **$\le 10$ docs** |
| [`firestore.ts:61,120,347`](../frontend/lib/firestore.ts#L61-L362) | `getProfile`, `getSavedOpportunities`, `getApplications` | **User-scoped** (`1` doc / user subcollection) | Mounts + `bookmark-updated` / `tracker-updated` events | Both | `1` + `#bookmarks` + `#apps` per trigger |
| [`firestore.ts:395`](../frontend/lib/firestore.ts#L395-L400) | `isDuplicateHash(hash)` | `where("hash", "==", hash)` (unbounded `getDocs`, though hash expected unique) | Admin `"Sync Devfolio"` action only | Both | `0–1` doc per Devfolio item |

### 5.3 Additional Audit Observations (**Verified**)
- **Unnecessary cross-event fetch:** In [`OpportunitiesExplorer.tsx:176`](../frontend/components/opportunities/OpportunitiesExplorer.tsx#L176), `window.addEventListener("bookmark-updated", fetchApplications)` re-reads the `applications` subcollection even when only a bookmark changed.
- **Unconditional audit logging in production code:** [`frontend/lib/firestore.ts:26-41`](../frontend/lib/firestore.ts#L26-L41) exposes `window.__FIRESTORE_AUDIT__` and emits `[Firestore Audit]` `console.log` statements in both development and production.
- **Client-side TTL cache (`5 min`):** `opportunityCache` + `inflightOpportunitiesPromise` prevents parallel Dashboard widgets from firing 4 concurrent scans *within the same SPA mount*, **except** across hard reloads, new tabs, or expired 5-min windows—and `SavedOpportunitiesSection.syncBookmarks()` still routes through `getOpportunities()`.

---

## 6. Security and Secret-Handling Findings

| Check | Status | Classification | Notes |
|---|---|---|---|
| **Git-tracked secrets** | Clean (0 private keys or `.env` files tracked) | **Verified** | `git ls-files` shows only `.firebaserc`, `firebase.json`, `frontend/.env.example`, `frontend/lib/firebase/{auth,config}.ts`. |
| **Root [`.gitignore`](../.gitignore)** | Ignores `.env`, `.env.local`, `*.json` (with allowlist for package/tsconfig/firebase config), `serviceAccountKey.json`, `*service-account*.json`, `*firebase-adminsdk*.json`. | **Verified** | Properly excludes `crawler/serviceAccountKey.json` (which exists locally on disk). |
| **[`frontend/.gitignore`](../frontend/.gitignore)** | Ignores `.env*` while keeping `!.env.example`. | **Verified** | Properly excludes `frontend/.env.local` (which exists locally on disk). |
| **`NEXT_PUBLIC_` variables** | `frontend/.env.local` contains only the 7 standard `NEXT_PUBLIC_FIREBASE_*` keys (`API_KEY`, `AUTH_DOMAIN`, `PROJECT_ID`, `STORAGE_BUCKET`, `MESSAGING_SENDER_ID`, `APP_ID`, `MEASUREMENT_ID`). | **Verified** | Public Firebase Web SDK client identifiers—safe for browser bundling, **not** confused with server-side admin secrets. |
| **Firebase Admin credentials** | `crawler/serviceAccountKey.json` exists locally (untracked/ignored). [`crawler/src/services/firestore.ts:45`](../crawler/src/services/firestore.ts#L45) contains a hardcoded path fallback pointing into `~/Downloads/career-radar-ai-firebase-adminsdk-*.json` (filename prefix exposed in source, no secret material). | **Verified** | Recommend removing hardcoded personal Downloads filename fallback in a later cleanup. |
| **GitHub Actions secrets** | [`.github/workflows/sync-opportunities.yml:38`](../.github/workflows/sync-opportunities.yml) reads `${{ secrets.FIREBASE_SERVICE_ACCOUNT }}` cleanly. | **Verified** | No hardcoded secrets. |
| **Firestore Security Rules** | No `firestore.rules` in repo; [`frontend/app/admin/page.tsx:25-27`](../frontend/app/admin/page.tsx#L25-L27) restricts UI via hardcoded client-side `ADMIN_EMAILS`. | **Not found** *(live rules **Need manual verification**)* | **Critical security item:** Must verify live Firebase Console Firestore rules disallow arbitrary client writes to `opportunities` and restrict `users/{uid}` to `request.auth.uid == uid`. |

---

## 7. Existing Build / Lint Status

Executed read-only in this session with `frontend/.env.local` present:

| Workspace & Command | Result | Details (**Verified**) |
|---|---|---|
| `frontend`: `npm run lint` (`eslint`) | **PASSED** | Exit code `0`, 0 errors, 0 warnings. |
| `frontend`: `npx tsc --noEmit` | **PASSED** | Exit code `0`, 0 TypeScript errors. |
| `frontend`: `npm run build` (`next build`) | **PASSED** | Compiled in `5.3s`, TypeScript in `3.6s`, all 11 routes generated (`0` errors). |
| `crawler`: `npx tsc --noEmit` | **PASSED** | Exit code `0`, 0 TypeScript errors. |

---

## 8. Immediate Small Read-Reduction Opportunities (Safe Pre-Migration Wins)

Without touching `PersonalizedFeed`, `AIRecommendationsCount`, `AIRecommendationsSection`, or the matching algorithm, two Dashboard widgets can be decoupled from `getOpportunities()` right away:

1. **`SavedOpportunitiesSection` (`frontend/components/auth/DashboardContent.tsx:86-154`):**
   - Currently downloads all `800+` opportunities on mount (`line 99`) **and** inside `syncBookmarks()` on every `bookmark-updated` event (`line 122`), only to `.filter()` down to `savedIds`.
   - **Small Safe Fix:** Add a `getOpportunitiesByIds(ids: string[])` helper in `frontend/lib/firestore.ts` (using batched `where(documentId(), "in", chunkOf30)` queries, or deduplicated `getDoc` calls). Both `loadSaved()` and `syncBookmarks()` will then read **only the user's $K$ bookmarked documents** (typically `1–20` reads instead of `800+`).
2. **`ApplicationTrackerBoard` (`frontend/components/auth/DashboardContent.tsx:466-483`):**
   - Currently calls `getOpportunities()` (`line 469`) on `/dashboard` mount just to populate columns for `savedIds` + `applications`.
   - **Small Safe Fix:** Compute the unique union `[...new Set([...savedIds, ...apps.map(a => a.opportunityId)])]` and call `getOpportunitiesByIds(neededIds)`. Even on cold `/dashboard` loads, reads drop from `800+` down to `K` tracked/saved docs for these two widgets.
3. **Minor Event & Telemetry Cleanup (`frontend/components/opportunities/OpportunitiesExplorer.tsx:176`, `frontend/lib/firestore.ts:26-41`):**
   - Remove the redundant `bookmark-updated` listener from `fetchApplications` in `OpportunitiesExplorer.tsx`.
   - Gate `console.log("[Firestore Audit] ...")` behind `process.env.NODE_ENV === "development"` so production browser consoles stay clean.

*(Note: `AIRecommendationsCount` and `AIRecommendationsSection` on `/dashboard` and `PersonalizedFeed` on `/` still depend on scoring the active catalog; those remain intentionally deferred to the Phase 2 backend migration unless further instructed.)*

---

## 9. Exact Files That Will Need Modification During Phase 0B

1. **Git / Repo Housekeeping (pre-branch step):** Handle untracked `CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md`, then create `chore/career-radar-2.0-phase-0`.
2. [`firebase.json`](../firebase.json) — Add `firestore.rules` path and `emulators.firestore` + `emulators.ui` config.
3. **New file:** `firestore.rules` — Version-controlled Firestore rules (synchronized from Firebase Console rules).
4. [`frontend/.env.example`](../frontend/.env.example) — Document `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR`, `NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST`, `NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT`, and `NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV`.
5. `frontend/.env.local` *(local only, gitignored)* — Enable `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true` for local dev.
6. [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) — Add gated `connectFirestoreEmulator()` logic + dev safety guard against accidental production DB access.
7. [`frontend/package.json`](../frontend/package.json) — Add convenience scripts (e.g., `emulators:start` or `dev:emulator`).
8. **Optional immediate read-reductions (if approved for Phase 0B):**
   - [`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts) — Add `getOpportunitiesByIds()`, gate audit `console.log` to dev.
   - [`frontend/components/auth/DashboardContent.tsx`](../frontend/components/auth/DashboardContent.tsx) — Switch `SavedOpportunitiesSection` and `ApplicationTrackerBoard` to `getOpportunitiesByIds()`.
   - [`frontend/components/opportunities/OpportunitiesExplorer.tsx`](../frontend/components/opportunities/OpportunitiesExplorer.tsx) — Remove redundant `bookmark-updated` $\rightarrow$ `fetchApplications` listener.

---

## 10. Recommended Implementation Order & Phase 0B Plan

### Phase 0B Implementation Plan (Step-by-Step)
1. **Resolve Git Cleanliness & Branch Safely:**
   - Decide whether to commit `CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md` on `main` (or move/include it intentionally), verify `git status` is clean, and create branch `chore/career-radar-2.0-phase-0`.
2. **Capture & Version Firestore Rules:**
   - Inspect live Firestore Security Rules in the Firebase Console (`career-radar-ai`) and save them into a tracked root `firestore.rules` file.
3. **Configure Local Firestore Emulator:**
   - Update `firebase.json` with `emulators` (`firestore` on port `8080`, UI on `4000`) and `rules: "firestore.rules"`.
   - Document emulator env vars in `frontend/.env.example` and enable `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true` in local `frontend/.env.local`.
   - Update `frontend/lib/firebase/config.ts` so:
     - `NODE_ENV !== "production"` + `NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true"` connects `db` once to `connectFirestoreEmulator(db, host, port)`.
     - `NODE_ENV === "development"` without emulator enabled throws or warns loudly unless `NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV=true` is explicitly set.
     - `NODE_ENV === "production"` always connects to live production Firebase.
4. **Seed & Verify Emulator Isolation:**
   - Start Firestore Emulator (`firebase emulators:start --only firestore`), optionally seed sample opportunities into the emulator (never production), run `frontend` locally, and verify in the Emulator UI (`localhost:4000`) that all reads/writes hit local emulator with **0 reads** on production Firebase Console.
5. **Apply Small Immediate Read Reductions (Optional / Recommended before Phase 1):**
   - Implement `getOpportunitiesByIds()` in `frontend/lib/firestore.ts`.
   - Update `SavedOpportunitiesSection` and `ApplicationTrackerBoard` in `DashboardContent.tsx` to load only saved/tracked opportunity IDs, eliminating the `syncBookmarks()` full-collection scan.
   - Gate `[Firestore Audit]` logs to `NODE_ENV === "development"`.
6. **Verify Baseline Gates:**
   - Run `npm run lint`, `npx tsc --noEmit`, and `npm run build` in `frontend/`, plus `npx tsc --noEmit` in `crawler/`, then commit Phase 0B cleanly to `chore/career-radar-2.0-phase-0`.

*(Audit complete. No files were modified. Ready for your confirmation on handling `CAREERRADAR_2.0_ARCHITECTURE_BLUEPRINT.md` and approval to begin Phase 0B.)*

---

## 11. Phase 0B Resolution Status Addendum

The table below maps Phase 0A audit findings to their verified status following Phase 0B (Stages 1A–5). **PostgreSQL migration has not started**; only safety isolation, rules versioning, targeted Firestore reads, view-counter server isolation, and card fallback fixes were applied.

| Phase 0A Item | Phase 0B Resolution | Remaining / Deferred |
|---|---|---|
| **Git & Blueprint Housekeeping** | Blueprint & audit archived in `2.0-md/`; working branch `chore/career-radar-2.0-phase-0` active. | Final Phase 0 commit awaits review/approval. |
| **Firestore Security Rules** | Exact production rules captured verbatim in [`firestore.rules`](../firestore.rules) (admin-only `/opportunities` writes, `request.auth.uid == userId` for `/users/{userId}` and subcollections). | Production rules in Firebase Console unchanged; never deployed from CLI. |
| **Local Emulator Isolation & Guard** | [`firebase.json`](../firebase.json) configures Firestore Emulator (`127.0.0.1:8080`) & UI (`4000`); [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) isolates dev reads/writes and fails closed if emulator is stopped; `getFirebaseAuth()` remains untouched. | None for Firestore dev isolation. Auth continues against live Firebase Auth without Auth Emulator. |
| **Crawler Write Protection & CI** | [`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts) requires `ALLOW_PROD_CRAWLER_WRITE=true` or validated `FIRESTORE_EMULATOR_HOST`; [`.github/workflows/sync-opportunities.yml`](../.github/workflows/sync-opportunities.yml) restricts `ALLOW_PROD_CRAWLER_WRITE` to `github.ref == 'refs/heads/main'`. | Hardcoded `Downloads` fallback path in crawler left for Phase 3 PostgreSQL migration. |
| **`SavedOpportunitiesSection` & `ApplicationTrackerBoard`** | Refactored to [`getOpportunitiesByIds()`](../frontend/lib/firestore.ts) using deduplicated chunked `documentId()` `in` queries (`FIRESTORE_IN_QUERY_LIMIT = 30`), eliminating full-collection scans from bookmark loading, bookmark sync, and tracker loading. | Production Firestore read savings were **not** measured against live prod; verified via synthetic Emulator counts. |
| **Redundant `bookmark-updated` & Prod Audit Logs** | Removed `bookmark-updated` $\rightarrow$ `fetchApplications` listener in [`OpportunitiesExplorer.tsx`](../frontend/components/opportunities/OpportunitiesExplorer.tsx); gated `[Firestore Audit]` logs and `window.__FIRESTORE_AUDIT__` strictly to `NODE_ENV === "development"`. | Verified `0` audit strings in `frontend/.next/static`. |
| **Client-Side View Increment & Category Fallback** *(Found in Stage 4)* | Moved `incrementOpportunityViews()` from client `updateDoc` to server-only `POST /api/opportunities/[id]/view` using `firebase-admin`; added `getCategoryStyle()` fallback in [`categories.ts`](../frontend/lib/categories.ts) and [`OpportunityCard.tsx`](../frontend/components/opportunities/OpportunityCard.tsx). | Production server env (`FIREBASE_SERVICE_ACCOUNT` or `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY`) must be configured in hosting before enabling prod view increments. |
| **Remaining Full-Collection Reads** | Intentionally preserved in `AIRecommendationsCount`, `AIRecommendationsSection`, `PersonalizedFeed`, `AdminPage` quality tab, and admin stats/duplicate/archival utilities. | Deferred to PostgreSQL backend & recommendation engine phases (not started). |
