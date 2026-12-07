# CareerRadarAI 2.0 — Phase 1A: PostgreSQL Foundation Discovery & Design Plan

**Phase:** Phase 1A — Read-Only Database Discovery, Schema Design & Connection Architecture  
**Database Target:** Neon Managed PostgreSQL (`AWS ap-southeast-1`, Singapore)  
**Auth Provider:** Firebase Authentication (unchanged; verified server-side via `firebase-admin`)  
**Status:** Revised per Architecture Review — Awaiting Approval Before Phase 1B

> [!NOTE]
> This is a strictly read-only discovery deliverable. No source files, dependencies, Firebase Auth settings, Firestore records, or Neon PostgreSQL tables were modified or created.

---

## 1. Repository Inspection Summary

### 1.1 Existing Workspaces & Tooling

| Workspace | Stack & Configuration | Database / Auth Dependencies |
|---|---|---|
| [`frontend/`](../frontend/package.json) | Next.js `16.2.7` (App Router + Turbopack), React `19.2.4`, TypeScript `^5` (`strict: true`, `module: "esnext"`, `moduleResolution: "bundler"`), Tailwind `^4`, ESLint `^9` | `firebase@^12.14.0` (browser Auth + Firestore), `firebase-admin@^12.7.0` (server-only Route Handler). **0 PostgreSQL / ORM packages.** |
| [`crawler/`](../crawler/package.json) | Node.js + TypeScript `^5.4.5` (`strict: true`, `target: "ES2022"`, `module: "CommonJS"`), `ts-node@^10.9.2`, `axios@^1.6.8`, `cheerio@^1.2.0` | `firebase-admin@^12.0.0` (CLI upsert pipeline). **0 PostgreSQL / ORM packages.** |

### 1.2 Existing Backend & Domain Patterns Observed

- **Server-only separation pattern already established:** [`frontend/app/api/opportunities/[id]/view/route.ts`](../frontend/app/api/opportunities/[id]/view/route.ts) binds `export const runtime = "nodejs"` and delegates validation/DB work to [`frontend/lib/server/view-counter.ts`](../frontend/lib/server/view-counter.ts) and [`frontend/lib/firebase/admin.ts`](../frontend/lib/firebase/admin.ts). Phase 1B+ PostgreSQL repositories should follow this exact `app/api/**` $\rightarrow$ `lib/server/**` boundary.
- **Auth identity model:** [`frontend/contexts/AuthProvider.tsx`](../frontend/contexts/AuthProvider.tsx) manages Firebase Auth client sessions (`User` with `uid`, `email`, `getIdToken()`). User Firestore data lives at `/users/{uid}` plus subcollections `saved_opportunities` and `applications`.
- **Domain types observed:**
  - Opportunity categories ([`frontend/types/opportunity.ts`](../frontend/types/opportunity.ts)): `"Internship" | "Hackathon" | "Scholarship" | "Fellowship" | "Competition"`.
  - Ingestion sources ([`crawler/src/fetchers/`](../crawler/src/fetchers/)): `"devfolio"`, `"unstop"`, `"hackerearth"`, `"internshala"`, plus admin manual/mock entries in [`frontend/app/admin/page.tsx`](../frontend/app/admin/page.tsx) and [`frontend/lib/mock-opportunities.ts`](../frontend/lib/mock-opportunities.ts).
  - Deduplication & idempotency ([`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts)): composite ID `{source}_{externalId}` and SHA-256 fingerprint `hash`. Legacy Firestore documents may contain duplicate `hash` values (surfaced in `getDuplicateReport()` in [`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts)).
  - Application statuses ([`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts)): `"applied" | "interview" | "offer" | "rejected"`.
  - Profile matching inputs ([`frontend/types/profile.ts`](../frontend/types/profile.ts) & [`frontend/lib/match-score.ts`](../frontend/lib/match-score.ts)): `fullName`, `college`, `branch`, `year`, `skills[]`, `interests[]`, `careerGoal`, `preferredDomains[]`. Match Score v2 scores opportunities `0–100` across `skillsScore` (40%), `interestScore` (25%), `categoryScore` (15%), `goalScore` (10%), and `completenessScore` (10%), emitting `reasons[]`.

---

## 2. ORM / Query Layer Recommendation

### Comparison of Options

| Criterion | **Drizzle ORM + `pg` (`node-postgres`)** *(Recommended)* | Prisma ORM | Raw `pg` / Kysely |
|---|---|---|---|
| **Next.js 16 Turbopack & Vercel Serverless Fit** | Pure TypeScript runtime, tiny footprint (`<100KB`), zero native Rust engine binary or trace issues. | Requires native Query Engine binary bundling; heavier cold-start overhead on serverless functions. | Small bundle, no binaries. |
| **PostgreSQL SQL & Index Expressiveness** | First-class support for `tsvector`, `GIN` indexes, `TEXT[]` arrays, partial unique indexes, `ON CONFLICT DO UPDATE`, and dynamic multi-facet `WHERE` filters without awkward escape hatches. | `tsvector`, `GIN` indexes, and `ON CONFLICT` batch upserts require raw `$queryRaw` / manual SQL migrations anyway. | Full SQL control, but raw `pg` lacks compile-time schema typing; Kysely lacks declarative migrations. |
| **Neon Connection & Migrations** | Seamless split between `drizzle-orm/node-postgres` (`pg.Pool` over `DATABASE_URL_POOLED` with `-pooler` in Node runtime) and `drizzle-kit migrate` over direct `DATABASE_URL` (no `-pooler`). | Supports `directUrl`, though shadow DB migration quirks require extra configuration on Neon. | Requires separate migration tool (`node-pg-migrate` / custom scripts). |
| **Frontend + Crawler Compatibility** | Works cleanly in both Next.js (`esnext`/`bundler`) and `crawler` (`CommonJS`/`ES2022`). TypeScript `$inferSelect` / `$inferInsert` types stay unified. | Generates client artifacts into `node_modules` requiring postinstall steps across both packages. | Manual interface maintenance (raw `pg`) or codegen (`kysely-codegen`). |

### Recommendation

Adopt **Drizzle ORM (`drizzle-orm`) + `drizzle-kit` + `pg` (`node-postgres` + `@types/pg`)**:
1. **Zero engine-binary complexity** with Next.js 16 Turbopack and fast Vercel cold starts.
2. **Complete SQL control** for CareerRadarAI's core workloads: dynamic multi-facet Explorer filters, cursor/keyset pagination, PostgreSQL native Full-Text Search (`tsvector` + GIN), tag array filtering (`TEXT[]` + GIN), junction-table multi-source lookups, atomic view increments, crawler conflict handling, and transactional recommendation snapshots.
3. **Repository encapsulation:** Keep Drizzle queries strictly inside `frontend/lib/server/repositories/` (and later `crawler/src/services/`), never imported by client components or leaked from Route Handlers.

*(Note: `@neondatabase/serverless` remains an easy swap later if Edge runtime routes are ever introduced, though Next.js `runtime = "nodejs"` with `pg.Pool` is preferred here because `firebase-admin` already requires the Node.js runtime.)*

---

## 3. Proposed Relational Database Schema

### 3.1 Entity-Relationship Overview

```mermaid
erDiagram
    users ||--o{ saved_opportunities : saves
    users ||--o{ applications : tracks
    users ||--o{ recommendation_runs : owns
    recommendation_runs ||--o{ recommendation_results : contains
    opportunities ||--o{ opportunity_source_records : linked_from
    opportunity_sources ||--o{ opportunity_source_records : ingests
    opportunities ||--o{ saved_opportunities : bookmarked_in
    opportunities ||--o{ applications : tracked_in
    opportunities ||--o{ recommendation_results : scored_in
```

### 3.2 Canonical Opportunity vs. Multi-Platform Source Design

A single canonical opportunity (e.g., the same hackathon posted on both Devfolio and Unstop with matching normalized fingerprint `content_hash`) can originate from **multiple platforms**. Rather than embedding platform-specific `source_id`, `external_id`, and `source_url` columns directly on `opportunities`, platform ingestion provenance is modeled via:
- **`opportunity_sources`**: platform registry and per-source sync telemetry.
- **`opportunity_source_records`**: junction table linking one canonical row in `opportunities` to one or more platform records `(source_id, external_id, source_url)`.

**Crawler Upsert Resolution Flow (Zero Duplicate Canonical Rows):**
1. **Lookup by Source Identity:** Query `opportunity_source_records` by `(source_id, external_id)`. If found, update `last_seen_at` / `source_url` and update the linked canonical `opportunities` row if fields changed.
2. **Lookup by Fingerprint Hash:** If `(source_id, external_id)` is new, check `opportunities` by `content_hash`. If a canonical opportunity already exists from another platform, **do not insert a duplicate canonical row**—instead insert a new `opportunity_source_records` link pointing to the existing `opportunity_id`.
3. **Create Canonical + Source Record:** If neither matches, atomically insert the canonical row into `opportunities` and its provenance row into `opportunity_source_records` in one transaction.

### 3.3 Table Definitions

#### A. `users`
Maps Firebase Auth identities to relational student profiles (`users/{uid}` in Firestore).

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Internal relational PK; isolates child FKs from auth vendor IDs. |
| `firebase_uid` | `TEXT` | `NOT NULL UNIQUE` | Maps 1:1 to Firebase Auth `request.auth.uid` / verified token `uid`. |
| `email` | `TEXT` | `NULL` | Optional normalized email synced from verified Firebase ID token. |
| `role` | `TEXT` | `NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'))` | Replaces hardcoded client `ADMIN_EMAILS` check during backend API phase. |
| `full_name` | `TEXT` | `NOT NULL DEFAULT ''` | From `UserProfile.fullName`. |
| `college` | `TEXT` | `NOT NULL DEFAULT ''` | From `UserProfile.college`. |
| `branch` | `TEXT` | `NOT NULL DEFAULT ''` | From `UserProfile.branch`. |
| `academic_year` | `TEXT` | `NOT NULL DEFAULT ''` | From `UserProfile.year` (`1st Year`, ..., `PG / Masters`). |
| `skills` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | GIN-indexable skill array. |
| `interests` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | From `UserProfile.interests`. |
| `career_goal` | `TEXT` | `NULL` | Nullable (`UserProfile.careerGoal?`). |
| `preferred_domains` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | From `UserProfile.preferredDomains`. |
| `profile_version` | `INTEGER` | `NOT NULL DEFAULT 1` | Increments when match-relevant profile fields change; links to `recommendation_runs.profile_version`. |
| `profile_updated_at` | `TIMESTAMPTZ` | `NULL` | Preserves Firestore `users/{uid}.updatedAt`. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Row creation timestamp. |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Last row update timestamp. |

#### B. `opportunity_sources`
Platform registry and crawler synchronization telemetry.

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Canonical slug: `'devfolio'`, `'unstop'`, `'hackerearth'`, `'internshala'`, `'manual'`, `'mock'`. |
| `display_name` | `TEXT` | `NOT NULL` | Human label (`Devfolio`, `Unstop`, `HackerEarth`, `Internshala`, `Manual`). |
| `base_url` | `TEXT` | `NULL` | Platform root URL. |
| `is_enabled` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Controls active crawler ingestion sources. |
| `last_sync_at` | `TIMESTAMPTZ` | `NULL` | Timestamp of most recent crawler run for this source. |
| `last_sync_status` | `TEXT` | `NULL CHECK (last_sync_status IN ('success', 'partial', 'failed'))` | Isolated source health indicator. |
| `last_sync_fetched` | `INTEGER` | `NOT NULL DEFAULT 0` | Count fetched in last run. |
| `last_sync_inserted` | `INTEGER` | `NOT NULL DEFAULT 0` | Count inserted in last run. |
| `last_sync_updated` | `INTEGER` | `NOT NULL DEFAULT 0` | Count updated in last run. |
| `last_sync_skipped` | `INTEGER` | `NOT NULL DEFAULT 0` | Count skipped/deduped in last run. |
| `last_error` | `TEXT` | `NULL` | Sanitized error summary if source fetch failed. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Record creation time. |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Record update time. |

#### C. `opportunities`
Canonical opportunity catalog (decoupled from platform-specific IDs/URLs).

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Preserves Firestore document ID verbatim during ETL so existing bookmarks and `/opportunities/[id]` links never break. |
| `title` | `TEXT` | `NOT NULL` | Canonical listing title. |
| `category` | `TEXT` | `NOT NULL CHECK (category IN ('Internship', 'Hackathon', 'Scholarship', 'Fellowship', 'Competition'))` | Matches `OpportunityCategory` union. |
| `organizer` | `TEXT` | `NOT NULL DEFAULT ''` | Canonical hosting organization. |
| `deadline` | `DATE` | `NULL` | Parsed `YYYY-MM-DD` for SQL date ordering and expiry sweeps (`NULL` if malformed/unspecified in legacy docs). |
| `deadline_raw` | `TEXT` | `NULL` | Preserves unparseable legacy deadline text when `deadline` is `NULL`. |
| `is_deadline_estimated` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Tracks estimated crawler deadlines. |
| `description` | `TEXT` | `NOT NULL DEFAULT ''` | Sanitized canonical description. |
| `apply_url` | `TEXT` | `NOT NULL` | Canonical application URL (backfilled from `applyUrl ?? url`). |
| `tags` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | Skill/topic tags for similarity & search. |
| `content_hash` | `TEXT` | `NULL` | SHA-256 title+organizer fingerprint (nullable for manual/mock items). Kept non-unique during initial ETL so legacy duplicate hashes import intact. |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Soft-archive status flag. |
| `views` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (views >= 0)` | Atomic view counter managed server-side. |
| `search_vector` | `TSVECTOR` | `GENERATED ALWAYS AS (...) STORED` | Full-text vector over `title` (weight A), `organizer` & `tags` (weight B), and `description` (weight C). |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Preserves Firestore `createdAt`. |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Preserves Firestore `updatedAt`. |

#### D. `opportunity_source_records` *(Multi-Platform Junction Table)*
Links canonical `opportunities` to every origin platform record while preserving source-specific IDs and URLs.

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Surrogate key allowing multiple/nullable external IDs cleanly. |
| `opportunity_id` | `TEXT` | `NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE` | Canonical opportunity FK. |
| `source_id` | `TEXT` | `NOT NULL REFERENCES opportunity_sources(id) ON DELETE RESTRICT` | Origin platform FK (`devfolio`, `unstop`, etc.). |
| `external_id` | `TEXT` | `NULL` | Platform-native identifier (required for crawler sources; nullable for manual/legacy docs). |
| `source_url` | `TEXT` | `NOT NULL` | Platform-specific listing or application URL (`url ?? applyUrl`). |
| `source_title` | `TEXT` | `NULL` | Optional platform-specific title snapshot. |
| `source_deadline` | `DATE` | `NULL` | Optional platform-specific deadline before canonical merge. |
| `first_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Initial discovery timestamp from this platform. |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Most recent confirmation/update timestamp from this platform. |

*(API repository queries expose `source` / `sources[]` cleanly via `LEFT JOIN opportunity_source_records` / `ARRAY_AGG(DISTINCT source_id)` so Explorer source filtering and `OpportunityCard` source badges require zero client changes.)*

#### E. `saved_opportunities`
Relational replacement for `/users/{uid}/saved_opportunities/{opportunityId}`.

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Owner user FK. |
| `opportunity_id` | `TEXT` | `NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE` | Preserved canonical opportunity FK. |
| `saved_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Preserves Firestore `savedAt`. |
| **PK** | `PRIMARY KEY` | `(user_id, opportunity_id)` | Prevents duplicate bookmarks automatically. |

#### F. `applications`
Relational replacement for `/users/{uid}/applications/{opportunityId}`.

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Owner user FK. |
| `opportunity_id` | `TEXT` | `NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE` | Preserved canonical opportunity FK. |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('applied', 'interview', 'offer', 'rejected'))` | Matches `ApplicationStatus`. |
| `notes` | `TEXT` | `NULL` | Optional future user tracker notes. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Preserves Firestore `createdAt`. |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Preserves Firestore `updatedAt`. |
| **PK** | `PRIMARY KEY` | `(user_id, opportunity_id)` | One tracker row per user + opportunity. |

#### G. Recommendation Versioning & Persisted Results (`recommendation_runs` + `recommendation_results`)
**Scope boundary:** Phase 1B creates the relational schema, constraints, and indexes for versioned recommendations only. Recommendation execution, scheduling, and recomputation architecture are explicitly **deferred to Phase 2** (Phase 1 does not rely on Next.js `after()` as a durable job queue).

**`recommendation_runs`** (version metadata & atomic active-version pointer):

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Run identifier. |
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Target student user. |
| `algorithm_version` | `TEXT` | `NOT NULL` | Scoring logic identifier (e.g. `'match-v2.0'`). |
| `profile_version` | `INTEGER` | `NOT NULL` | `users.profile_version` captured when scored. |
| `catalog_version` | `TEXT` | `NOT NULL` | Snapshot watermark for catalog invalidation checks. |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('computing', 'active', 'superseded', 'failed'))` | Run lifecycle state. |
| `is_current` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | At most one `is_current = TRUE` row per user via partial unique index. |
| `total_scored` | `INTEGER` | `NOT NULL DEFAULT 0` | Count of active opportunities scored in this run. |
| `computed_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Run completion timestamp. |

**`recommendation_results`** (persisted pre-scored matches per versioned run):

| Column | Type | Constraints / Default | Notes |
|---|---|---|---|
| `run_id` | `UUID` | `NOT NULL REFERENCES recommendation_runs(id) ON DELETE CASCADE` | Links to versioned run header. |
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Owner user FK for clean filtering/cascades. |
| `opportunity_id` | `TEXT` | `NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE` | Canonical opportunity FK. |
| `score` | `SMALLINT` | `NOT NULL CHECK (score >= 0 AND score <= 100)` | Total weighted match score. |
| `skills_score` | `SMALLINT` | `NOT NULL DEFAULT 0` | Component breakdown (`0–40`). |
| `interest_score` | `SMALLINT` | `NOT NULL DEFAULT 0` | Component breakdown (`0–25`). |
| `category_score` | `SMALLINT` | `NOT NULL DEFAULT 0` | Component breakdown (`0–15`). |
| `goal_score` | `SMALLINT` | `NOT NULL DEFAULT 0` | Component breakdown (`0–10`). |
| `completeness_score` | `SMALLINT` | `NOT NULL DEFAULT 0` | Component breakdown (`0–10`). |
| `reasons` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | Top explanation strings (`reasons[]`). |
| **PK** | `PRIMARY KEY` | `(run_id, opportunity_id)` | One score row per opportunity per run. |

---

## 4. Required Indexes & Constraints Summary

| Table | Index / Constraint | Purpose |
|---|---|---|
| `users` | `UNIQUE (firebase_uid)` | Fast JWT $\rightarrow$ user resolution on authenticated Route Handlers. |
| `opportunities` | `idx_opportunities_active_created` on `(is_active, created_at DESC, id)` | Explorer default listing & cursor pagination without full scans. |
| `opportunities` | `idx_opportunities_active_deadline` on `(is_active, deadline ASC NULLS LAST, id)` | `Deadline Soonest` / `Deadline Latest` sorting and bulk expiry sweep. |
| `opportunities` | `idx_opportunities_category_active` on `(category, is_active, created_at DESC)` | Category filtering & similar-opportunity lookup. |
| `opportunities` | `idx_opportunities_content_hash` on `(content_hash) WHERE content_hash IS NOT NULL` | Fast cross-platform duplicate detection during crawler ingestion *(non-unique during initial ETL; eligible for uniqueness tightening after duplicate consolidation)*. |
| `opportunities` | `idx_opportunities_tags_gin` (`GIN (tags)`) | Fast tag overlap (`tags && ...`) similarity ranking. |
| `opportunities` | `idx_opportunities_search_gin` (`GIN (search_vector)`) | Native PostgreSQL FTS across title, organizer, tags, and description. |
| `opportunity_source_records` | `UNIQUE (source_id, external_id) WHERE external_id IS NOT NULL` | Guarantees crawler platform-level idempotency without creating duplicate canonical rows. |
| `opportunity_source_records` | `idx_osr_opportunity_source` on `(opportunity_id, source_id)` | Fast source filtering (`EXISTS`) and provenance joins from canonical opportunities. |
| `saved_opportunities` | `idx_saved_user_saved_at` on `(user_id, saved_at DESC)` & `(opportunity_id)` | Ordered Dashboard bookmark lists and FK cascade deletes. |
| `applications` | `idx_apps_user_status_updated` on `(user_id, status, updated_at DESC)` & `(opportunity_id)` | Kanban board grouping & FK cascade deletes. |
| `recommendation_runs` | `UNIQUE (user_id) WHERE is_current = TRUE` & `(user_id, computed_at DESC)` | Enforces one active recommendation version per user for atomic version swap. |
| `recommendation_results` | `idx_rec_results_run_score` on `(run_id, score DESC, opportunity_id)` & `(opportunity_id)` | Fast Top-3 Dashboard, Feed carousel, and Explorer score-sorted joins. |

---

## 5. Safe Migration & Duplicate Consolidation Strategy

Firestore stays live, unchanged, and authoritative until post-cutover verification completes.

### 5.1 Staged Migration Sequence

1. **Phase 1A (Current — Discovery):** Schema, pooling, and migration plan approved. Zero code or SQL executed.
2. **Phase 1B (Drizzle Schema & Neon Dev Branch DDL):**
   - Install `drizzle-orm`, `drizzle-kit`, and `pg` (`@types/pg`).
   - Create `frontend/lib/db/schema.ts`, `frontend/lib/db/index.ts`, and `drizzle.config.ts`.
   - Create and use a **dedicated Neon `dev` (development) branch** for all Phase 1B migrations and integration tests. **Do not modify production/main Neon database data during foundation development.**
   - Apply schema migrations via direct `DATABASE_URL` and add a DB connectivity check (`SELECT 1`). Note: Phase 1B creates recommendation tables/versioning schema only; execution/recomputation architecture is deferred to Phase 2.
3. **Phase 1C (Idempotent Initial Backfill — Preserving All Legacy IDs):**
   - Read-only snapshot export from Firestore via Admin SDK:
     - Seed `opportunity_sources` (`devfolio`, `unstop`, `hackerearth`, `internshala`, `manual`, `mock`).
     - Import **every** existing Firestore `/opportunities/{id}` document into `opportunities` **preserving its exact `id`**, parsing `deadline` cleanly (`DATE` + `deadline_raw` fallback), and inserting a corresponding `opportunity_source_records` row (`source_id` from Firestore `source ?? 'manual'`, `external_id` from `externalId`, `source_url` from `url ?? applyUrl`).
     - **Do not consolidate legacy duplicates during initial ETL:** importing every existing `opportunities.id` keeps 100% of existing `saved_opportunities` and `applications` foreign-key references intact on Day 1 without risky live ID rewrites.
     - Import `/users/{uid}`, `saved_opportunities`, and `applications` idempotently (`ON CONFLICT DO NOTHING / DO UPDATE`), logging any truly dangling references whose opportunity doc no longer exists in Firestore.
   - Verify row-count parity, zero broken FKs, and field checksums against Firestore.
4. **Phase 2 (Backend API Routes & Recommendation Execution Engine):**
   - Implement Firebase ID token verification (`verifyIdToken`), server repositories, Next.js Route Handlers (`/api/opportunities`, `/api/feed`, `/api/dashboard`, `/api/profile`, `/api/bookmarks`, `/api/applications`, `/api/admin/*`), and migrate `/api/opportunities/[id]/view` to PostgreSQL.
   - Design and implement the Phase 2 recommendation computation/refresh strategy cleanly without treating Next.js `after()` as a durable job queue.
5. **Phase 3 (Crawler Migration & Traffic Cutover):**
   - Update `crawler/` to write to Neon using the 2-step lookup (`(source_id, external_id)` in `opportunity_source_records` $\rightarrow$ `content_hash` in `opportunities`) so new crawler runs attach additional platforms via `opportunity_source_records` instead of creating duplicate canonical opportunities.
   - Run final delta sync for user activity between Phase 1C and cutover, validate parity, and switch frontend reads/writes to Next.js Route Handlers.
6. **Phase 4 (Retire Firestore Reads & Post-Cutover Duplicate Consolidation):**
   - Retire unused Firestore client queries once production Neon traffic is verified.

### 5.2 Separate Post-Cutover Duplicate Consolidation Process

Once traffic runs solely on PostgreSQL (after initial ETL and cutover parity are verified), resolve pre-existing Firestore duplicate-hash groups through a dedicated offline/transactional job:
1. **Audit Dry-Run Report:** Query `opportunities` grouped by `content_hash HAVING COUNT(*) > 1`, selecting one deterministic canonical survivor `id` (e.g., earliest `created_at` or crawler-sourced primary ID) and listing duplicate `id`s + affected user rows.
2. **Reassign Source Provenance:** Move `opportunity_source_records` rows from duplicate `opportunity_id`s to the canonical survivor `id` (handling any identical `(source_id, external_id)` conflict safely).
3. **Merge User References Transactionally:**
   - Re-point `saved_opportunities` (`INSERT ... ON CONFLICT (user_id, opportunity_id) DO NOTHING` retaining earliest `saved_at`) so no user bookmark is lost.
   - Re-point `applications` (if a user tracked both duplicate IDs, keep the higher-progression status or latest `updated_at`).
   - Mark affected users' `recommendation_runs` stale/superseded.
4. **Cleanup & Constraint Hardening:** Delete consolidated duplicate rows from `opportunities`, record merged ID redirects (optional HTTP `301`/lookup if preserving old URLs), and optionally promote `idx_opportunities_content_hash` to a `UNIQUE` partial index once duplicate count reaches `0`.

---

## 6. Next.js Connection Architecture (Direct vs. Pooled Neon)

Because Neon runs in **`AWS ap-southeast-1` (Singapore)**, maintain two explicitly separated connection strings:

1. **`DATABASE_URL_POOLED` (Pooled — WITH `-pooler` hostname, `?sslmode=require`) — Runtime Traffic:**
   - Used by **all Next.js Route Handlers** via `frontend/lib/db/index.ts` (`runtime = "nodejs"`).
   - Connects through Neon's PgBouncer pooler (`*-pooler.ap-southeast-1.aws.neon.tech`) to prevent serverless connection exhaustion during traffic bursts.
   - Configure `pg.Pool` with `max: 5` (per serverless instance), `idleTimeoutMillis: 10_000`, `connectionTimeoutMillis: 5_000`, cached on `globalThis.__careerRadarPgPool` for Next.js dev HMR safety.
   - Keep queries unnamed (standard extended protocol without named prepared statements) so every query executes cleanly under PgBouncer transaction pooling.
2. **`DATABASE_URL` (Direct — WITHOUT `-pooler`, `?sslmode=require`) — Migrations & Admin Tooling:**
   - Used **only** by `drizzle-kit migrate` / schema operations and Phase 1C ETL backfill scripts where direct PostgreSQL sessions / advisory locks apply. Never referenced by Next.js runtime Route Handlers.

---

## 7. Environment Variables & Secret Hygiene

| Variable | Endpoint / Role | Scope | Git Policy |
|---|---|---|---|
| `DATABASE_URL` | Neon **direct** Postgres URI (no `-pooler`, `sslmode=require`) | CLI / Migrations / ETL only | Local `.env.local` / CI migration secrets only; empty comment in `.env.example`. Never `NEXT_PUBLIC_`. |
| `DATABASE_URL_POOLED` | Neon **pooled** Postgres URI (with `-pooler`, `sslmode=require`) | Runtime Next.js Route Handlers | Local `.env.local` / Vercel server env only; empty comment in `.env.example`. Never `NEXT_PUBLIC_`. |
| `FIREBASE_SERVICE_ACCOUNT` *(or discrete `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`)* | Server Firebase Admin SDK | Verify Firebase ID tokens (`verifyIdToken`) + Phase 0/1 view counter | Already gitignored; documented in `frontend/.env.example`. |
| `NEXT_PUBLIC_FIREBASE_*` | Public Web SDK config | Browser Firebase Authentication only | Existing setup unchanged. |

**Mandatory Guardrails:**
- Never expose or log database URLs or credentials; verify `.gitignore` / `frontend/.gitignore` exclude all `.env*` files except `.env.example` (and mirror `.env*` ignore rules in `crawler/` before introducing `.env` files there).
- Assert `0` hits for `DATABASE_URL`, `DATABASE_URL_POOLED`, `drizzle-orm`, and `pg` in `frontend/.next/static/**/*.js` on `npm run build`.

---

## 8. Testing, Rollback & Data Verification Strategy

### Testing Strategy
- **Dedicated Neon Development Branch:** All Phase 1B DDL migrations (`drizzle-kit migrate`), seed scripts, and Phase 1C/repository integration tests run exclusively against a **Neon `dev` branch**—never against production/`main` Neon data.
- **Dual-Track Isolation:** Keep the local Firestore Emulator untouched so existing Firestore paths remain regression-tested while PostgreSQL repositories are built.

### Data Verification Gate (Pre-Cutover)
1. **100% Legacy ID Parity (Initial ETL):** Every active and archived Firestore `opportunities/{id}` row exists in `opportunities` with matching `id`, valid `opportunity_source_records` link, `0` orphaned bookmarks, and `0` orphaned applications.
2. **Type & Field Audit:** Validate `deadline` parse rate vs `deadline_raw`, non-empty `apply_url`, valid `category` / `status` checks, and preserved `views` / `created_at` values.
3. **Query & Index Plan Verification:** Run `EXPLAIN (ANALYZE, BUFFERS)` on Neon `dev` confirming Explorer pagination, FTS (`search_vector`), and multi-source filtering (`opportunity_source_records`) use indexes rather than sequential scans.

### Rollback Strategy
- **Phase 1A–1C:** Zero production impact because Firestore stays live and untouched; rollback consists of resetting/deleting the Neon `dev` branch or dropping/re-running migrations before cutover.
- **Phase 2–3:** Gate read/write cutover cleanly so frontend reads can revert to Firestore immediately if an anomaly occurs prior to Firestore decommission.

---

## 9. Risks & Deployment Verification Checklist

### Architectural Risks & Mitigations
1. **Cross-Platform Deduplication vs. Legacy Duplicates:** Separating `opportunities` (canonical) from `opportunity_source_records` (platform records) prevents new cross-platform duplicates while importing legacy Firestore duplicates safely without breaking existing user FKs; duplicate cleanup runs cleanly post-cutover.
2. **Legacy Malformed `deadline` Strings:** Non-`YYYY-MM-DD` strings in manual legacy docs are safely preserved in `deadline_raw` with `deadline = NULL` instead of aborting ETL.
3. **Production Server Credentials:** Hosting must configure `FIREBASE_SERVICE_ACCOUNT` (or discrete Admin vars) alongside `DATABASE_URL_POOLED` before server-side JWT verification and PostgreSQL Route Handlers run in production.

### Pre-Production Deployment Verification Checklist *(Non-Blocking for Schema Design)*
The following infrastructure checks do **not** block Phase 1A/1B schema design or Neon `dev` branch migrations, and will be verified before Phase 2/3 production cutover:
- [ ] Confirm Vercel Serverless Function deployment region is aligned to **`sin1` (Singapore)** matching Neon **`AWS ap-southeast-1`** to minimize DB round-trip latency.
- [ ] Confirm active Vercel hosting plan (**Hobby** `10s` function timeout vs **Pro**) and configure execution architecture accordingly in Phase 2 (without relying on `after()` as a durable job queue).
- [ ] Verify production environment variables (`DATABASE_URL_POOLED`, `FIREBASE_SERVICE_ACCOUNT`) and staging/main Neon branch protections prior to cutover.

---

*Revised Phase 1A plan ready for your review and approval before starting Phase 1B on a Neon development branch.*
