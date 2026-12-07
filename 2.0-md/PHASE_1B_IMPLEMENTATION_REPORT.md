# CareerRadarAI 2.0 — Phase 1B: PostgreSQL Foundation Implementation Report

**Phase:** Phase 1B — Drizzle Schema, Server-Only Connection Layer, Migrations & Neon `dev` Verification  
**Branch:** `chore/career-radar-2.0-phase-0`  
**Architecture Source of Truth:** [`PHASE_1A_DATABASE_FOUNDATION_PLAN.md`](./PHASE_1A_DATABASE_FOUNDATION_PLAN.md)  
**Status:** Complete & Verified on Neon `dev` Branch — **Awaiting Approval Before Commit / Phase 1C**

---

## 1. Files Created and Modified

### Modified Files
- [`.gitignore`](../.gitignore) — Added `!frontend/drizzle/meta/*.json` exception under `*.json` so Drizzle migration journal and snapshot metadata (`_journal.json`, `0000_snapshot.json`) are tracked in Git.
- [`frontend/package.json`](../frontend/package.json) & [`frontend/package-lock.json`](../frontend/package-lock.json) — Added dependencies and migration scripts (`db:generate`, `db:check`, `db:migrate:dev`).
- [`frontend/.env.example`](../frontend/.env.example) — Documented server-only placeholders (`DATABASE_URL`, `DATABASE_URL_POOLED`, `NEON_DEV_BRANCH_ID`, `NEON_API_KEY`) while preserving existing Firebase and emulator config.

### Created Files
- [`frontend/drizzle.config.ts`](../frontend/drizzle.config.ts) — Drizzle Kit configuration loading `.env.local`, rejecting `-pooler.` URLs on `DATABASE_URL`, and outputting SQL migrations to `frontend/drizzle/`.
- [`frontend/lib/server/db/index.ts`](../frontend/lib/server/db/index.ts) — Server-only pooled Drizzle + `pg.Pool` (`max: 5`, HMR-cached on `globalThis`, strictly using `DATABASE_URL_POOLED` with `-pooler.` validation).
- [`frontend/lib/server/db/migration-guard.ts`](../frontend/lib/server/db/migration-guard.ts) — Strict direct-URL (`DATABASE_URL`) and Neon `dev`-branch verification guard.
- [`frontend/lib/server/db/schema/users.ts`](../frontend/lib/server/db/schema/users.ts) — `users` table schema.
- [`frontend/lib/server/db/schema/opportunities.ts`](../frontend/lib/server/db/schema/opportunities.ts) — `opportunity_sources`, `opportunities`, and `opportunity_source_records` junction schemas.
- [`frontend/lib/server/db/schema/tracking.ts`](../frontend/lib/server/db/schema/tracking.ts) — `saved_opportunities` and `applications` schemas.
- [`frontend/lib/server/db/schema/recommendations.ts`](../frontend/lib/server/db/schema/recommendations.ts) — `recommendation_runs` and `recommendation_results` schemas (schema/versioning only).
- [`frontend/lib/server/db/schema/index.ts`](../frontend/lib/server/db/schema/index.ts) — Barrel exports for all eight tables and inferred TypeScript types.
- [`frontend/lib/server/db/repositories/index.ts`](../frontend/lib/server/db/repositories/index.ts) — Reserved Phase 1C/Phase 2 repository boundary placeholder.
- [`frontend/scripts/migrate-dev.mjs`](../frontend/scripts/migrate-dev.mjs) — Safe CLI migration runner enforcing `dev`-branch verification before executing programmatic Drizzle `migrate()` (`drizzle-orm/node-postgres/migrator`, avoiding Windows `npx.cmd` spawn issues).
- [`frontend/drizzle/0000_common_sage.sql`](../frontend/drizzle/0000_common_sage.sql) & `frontend/drizzle/meta/{_journal.json,0000_snapshot.json}` — Initial versioned PostgreSQL DDL migration.

---

## 2. Dependencies Installed (`frontend/` Only)

- `drizzle-orm@^0.45.4`
- `pg@^8.23.1`
- `drizzle-kit@^0.31.11` (`devDependencies`)
- `@types/pg@^8.23.1` (`devDependencies`)
- `@opentelemetry/api@^1.9.0` *(Note: Added explicitly because `next` and `drizzle-orm` declare it as an optional peer dependency while `firebase-admin`/`@google-cloud/firestore` requires it at runtime; without it in `package.json`/`package-lock.json`, npm pruned it during `npm install -D drizzle-kit`, breaking `next build` page-data collection for `/api/opportunities/[id]/view`.)*

`crawler/` dependencies were left completely untouched.

---

## 3. Schema Implementation Summary (8 Tables)

Implemented in `frontend/lib/server/db/schema/` matching the Phase 1A design:

1. **`users`**: `uuid` PK (`defaultRandom()`), `firebase_uid TEXT NOT NULL UNIQUE`, optional `email`, `role` (`'user' | 'admin'` check), profile fields (`full_name`, `college`, `branch`, `academic_year`, `skills[]`, `interests[]`, nullable `career_goal`, `preferred_domains[]`), `profile_version`, and timestamps.
2. **`opportunity_sources`**: canonical platform ID PK (`id`), display/status fields (`display_name`, `base_url`, `is_enabled`), sync counts, `last_sync_status` check (`'success' | 'partial' | 'failed'`), and `last_error`.
3. **`opportunities`**: preserves Firestore `id TEXT PRIMARY KEY`, `category` check (`Internship`, `Hackathon`, `Scholarship`, `Fellowship`, `Competition`), nullable `deadline DATE`, `deadline_raw TEXT`, `is_deadline_estimated`, `apply_url`, `tags TEXT[]`, nullable non-unique `content_hash` (partial index `idx_opportunities_content_hash`), `is_active`, non-negative `views`, generated `search_vector TSVECTOR` (`STORED`), GIN indexes on `tags` & `search_vector`, and composite active/created/deadline B-tree indexes.
   - *Verified PG 18 adjustment:* PostgreSQL 18 marks `array_to_string(text[], text)` as `STABLE` (`provolatile = 's'`), which PostgreSQL rejects inside `GENERATED ALWAYS AS (...) STORED`. `search_vector` indexes `title` (`A`), `organizer` (`B`), and `description` (`C`) via `IMMUTABLE` `to_tsvector('english', ...)` expressions, while `tags` is indexed directly via `GIN (tags)` (`idx_opportunities_tags_gin`).
4. **`opportunity_source_records`**: junction table (`opportunity_id` cascade FK $\rightarrow$ `opportunities.id`, `source_id` restrict FK $\rightarrow$ `opportunity_sources.id`), nullable `external_id`, `source_url`, partial unique index `uq_osr_source_external` (`(source_id, external_id) WHERE external_id IS NOT NULL`), and `(opportunity_id, source_id)` index.
5. **`saved_opportunities`**: composite PK `(user_id, opportunity_id)`, cascading FKs to `users.id` and `opportunities.id`, `saved_at`, and lookup indexes.
6. **`applications`**: composite PK `(user_id, opportunity_id)`, cascading FKs, `status` check (`'applied' | 'interview' | 'offer' | 'rejected'`), nullable `notes`, timestamps, and status/lookup indexes.
7. **`recommendation_runs`**: version header (`algorithm_version`, `profile_version`, `catalog_version`, `status`, `is_current`, `total_scored`, `computed_at`) with partial unique index `uq_rec_runs_current_per_user` (`UNIQUE (user_id) WHERE is_current = true`).
8. **`recommendation_results`**: composite PK `(run_id, opportunity_id)`, cascading FKs (`run_id`, `user_id`, `opportunity_id`), `score` check (`0–100`), 5 component scores, and `reasons TEXT[]`. No execution/queue logic implemented.

---

## 4. Target Branch Verification & Migration Execution Results

### Verified Neon `dev` Branch Target (Zero Credentials Logged)
- **Confirmed branch name:** `dev` (confirmed via Neon Console before running DDL, and pinned via `NEON_DEV_BRANCH_ID=br-lucky-smoke-birhagqe` in `frontend/.env.local`).
- **Configured direct host (`DATABASE_URL`):** `ep-restless-fog-bib14may.c-5.ap-southeast-1.aws.neon.tech` (`db=neondb`)
- **Configured pooled host (`DATABASE_URL_POOLED`):** `ep-restless-fog-bib14may-pooler.c-5.ap-southeast-1.aws.neon.tech` (`db=neondb`)
- **Neon project / branch IDs (`pg_settings`):** `wild-smoke-01154669` / `br-lucky-smoke-birhagqe`
- **Production/`main` branch confirmation:** Not accessed or modified; all connections and migrations targeted `br-lucky-smoke-birhagqe` (`dev`) only.

### Migration Execution & Repeatability
- **`cd frontend && npm run db:check`:** **PASSED** (`[Migration Safety Guard] Verified explicit NEON_DEV_BRANCH_ID=br-lucky-smoke-birhagqe (db=neondb, host=ep-restless-fog-bib14may.c-5.ap-southeast-1.aws.neon.tech)`).
- **`cd frontend && npm run db:migrate:dev` (Run 1):** **PASSED** — applied `frontend/drizzle/0000_common_sage.sql` cleanly (`exit code 0`).
- **`cd frontend && npm run db:migrate:dev` (Run 2 — Repeatability Check):** **PASSED** — repeated run completed cleanly (`exit code 0`) with zero schema recreation or errors.
- **`cd frontend && npx drizzle-kit check`:** **PASSED** (`Everything's fine`).

---

## 5. Tests and Build Results

| Check | Outcome | Details |
|---|---|---|
| `cd frontend && npm run db:generate` | **PASSED** | Generated `frontend/drizzle/0000_common_sage.sql` (8 tables, 10 FKs, 16 indexes + partial unique constraints). |
| `cd frontend && npm run db:check` | **PASSED** | Positively verified `NEON_DEV_BRANCH_ID=br-lucky-smoke-birhagqe` against `DATABASE_URL` (`ep-restless-fog-bib14may.c-5.ap-southeast-1.aws.neon.tech`, `neondb`). |
| `cd frontend && npm run db:migrate:dev` ($\times 2$) | **PASSED** | Applied migration cleanly on Run 1; verified idempotent repeatability on Run 2. |
| `cd frontend && npx drizzle-kit check` | **PASSED** | Confirmed Drizzle schema snapshot consistency. |
| Live Neon `dev` verification (`verify-phase1b-live.cjs`) | **PASSED** | Tested via runtime pooled `getPool()` / `getDb()` (`DATABASE_URL_POOLED`) inside rolled-back transaction + `SAVEPOINT`s: all 8 tables, GIN/partial/unique/check constraints, duplicate `firebase_uid` rejection (`23505`), existing TEXT `opportunities.id` & legacy duplicate `content_hash` preservation, nullable `deadline` + `deadline_raw`, FTS `search_vector` query, multi-source `opportunity_source_records` linking + `uq_osr_source_external` (`23505`), `saved_opportunities` & `applications` composite PKs/status checks, `uq_rec_runs_current_per_user` (`23505`) + score bounds (`23514`), and cascade deletions (`0` residual test rows left in `dev`). |
| Phase 1B guard unit suite (`verify-phase1b.cjs`) | **PASSED** | Verified browser-import safety guard, `-pooler.` / non-`-pooler.` URL validators, and safety-abort behavior when `NEON_DEV_BRANCH_ID` is absent or mismatched. |
| `cd frontend && npm run lint` | **PASSED** | `eslint` exited `0` (0 errors, 0 warnings). |
| `cd frontend && npx tsc --noEmit` | **PASSED** | TypeScript strict check exited `0` after final code edits. |
| `cd frontend && npm run build` | **PASSED** | Next.js `16.2.7` Turbopack compiled cleanly (`6.2s`), TypeScript finished (`5.9s`), all `11/11` routes built. |
| Client bundle isolation scan (`frontend/.next/static/**/*.js`) | **PASSED (`0` hits)** | Confirmed zero client occurrences of `DATABASE_URL`, `DATABASE_URL_POOLED`, `drizzle-orm`, `careerRadarPgPool`, `neondb_owner`, `ep-restless-fog`, or guard strings. |

---

## 6. Known Limitations & Unresolved Items

1. **Pre-Production Vercel / Runtime Items (Deferred to Phase 2+):** Deployment region (`sin1` Singapore alignment) and hosting function timeout checks remain tracked in the Phase 1A deployment checklist; production server credentials (`DATABASE_URL_POOLED`, `FIREBASE_SERVICE_ACCOUNT`) must be configured in hosting before Phase 2/3 production cutover.
2. **Existing Firebase / Firestore Functionality:** Completely untouched and remains operational for all application features until Phase 2/3 migration.
3. **Repository Layer:** `frontend/lib/server/db/repositories/index.ts` is intentionally a placeholder; CRUD/query repositories and Firestore backfill belong to Phase 1C/Phase 2.

Stopped cleanly here and awaiting your approval before committing or proceeding to Phase 1C.
