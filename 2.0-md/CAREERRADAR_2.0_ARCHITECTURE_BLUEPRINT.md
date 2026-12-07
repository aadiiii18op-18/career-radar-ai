# CareerRadarAI 2.0 — Complete Architecture Audit, Database Migration & System Redesign Blueprint

---

## 1. Executive Summary

**CareerRadarAI** is a full-stack student opportunity discovery, matching, and application tracking platform built on **Next.js 16**, **React 19**, **Firebase Authentication**, **Cloud Firestore**, and an automated **Node.js/TypeScript crawler** orchestrated via **GitHub Actions**. It aggregates internships, hackathons, scholarships, fellowships, and competitions from **Devfolio**, **Unstop**, **HackerEarth**, and **Internshala**, deduplicates listings with SHA-256 content hashes, scores opportunities deterministically against student profiles (`0–100%`), and provides an interactive application pipeline tracker.

While the current MVP successfully validates product-market functionality, the platform has encountered a severe **database read-amplification problem** (`~508K` cumulative Firestore reads and `~8K` reads during a 3-minute manual test session), alongside structural limitations in multi-faceted filtering, full-text search, relational joins, and server-side recommendation ranking.

### Core Diagnosis
The `508K` / `8K` read spikes are **not** solely a Firestore flaw—they are primarily an **application architecture and query-design problem**:
1. The Next.js client talks **directly** to Cloud Firestore without a backend API layer.
2. Core views (`PersonalizedFeed`, `DashboardContent`, `SavedOpportunitiesSection`, and `Admin` quality metrics) call `getOpportunities()`, which scans the **entire** `opportunities` collection (`800+` documents per cold load or cache miss).
3. In-memory module caching (`CACHE_TTL_MS = 5 minutes`) resets across hard page reloads, separate browser tabs, and cold instances.
4. Client-side search and `Highest Match Score` sorting in `OpportunitiesExplorer` only operate on the currently loaded 20-item cursor page, while Firestore queries require an inflexible matrix of composite indexes (`firestore.indexes.json`) that still cannot express arbitrary multi-filter + full-text + personalized-score queries.

### Primary Recommendation for CareerRadarAI 2.0
1. **Migrate the primary database from Cloud Firestore to Managed PostgreSQL (Neon PostgreSQL)**—retaining relational integrity, SQL joins, native Full-Text Search (`tsvector` + `pg_trgm`), flexible multi-filter pagination, and predictable compute/storage economics without per-document read anxiety.
2. **Introduce a dedicated Backend API Layer (Node.js + Fastify + TypeScript)** so the Next.js frontend **never queries the database directly**.
3. **Retain Firebase Authentication in Phase 1** (verifying Firebase ID tokens on the backend via `firebase-admin`) to eliminate disruptive password/OAuth migrations, while decoupling identity verification behind a backend auth middleware.
4. **Move AI Match Scoring v2 to a Hybrid Precomputed + Event-Driven Backend Engine** backed by a `recommendation_results` table, eliminating full-catalog downloads on homepage and dashboard loads.
5. **Defer Redis and Dedicated Search Engines (Meilisearch/Typesense)** until traffic/scale thresholds justify their cost; start with in-process LRU caching and PostgreSQL GIN/trigram search.

---

## 2. Current Architecture Audit

### 2.1 Understanding CareerRadarAI (Implemented vs. Planned)

Based on `README.md` and `PROJECT_REPORT.md`, here is the verified state of the current system:

| Capability | Status | Current Implementation Details |
|---|---|---|
| **Multi-Source Ingestion** | **Implemented** | Parallel Node.js/TypeScript CLI (`crawler/src/index.ts`) fetching Devfolio API, Unstop API, HackerEarth (CLIST/Kontests/Dry-run fallback), and Internshala HTML (`cheerio`). Runs every 12h via `.github/workflows/sync-opportunities.yml`. |
| **Normalization & Deduplication** | **Implemented** | SHA-256 fingerprint hash on `normalizedTitle_normalizedOrganizer`, idempotent document IDs (`{source}_{externalId}`), HTML/markdown sanitization, and dynamic deadline estimation (`isDeadlineEstimated: true`). |
| **Authentication** | **Implemented** | Firebase Auth (Email/Password + Google OAuth) via `AuthProvider.tsx`, `ProtectedRoute`, and `GuestRoute`. |
| **Personalized Feed (`/`)** | **Implemented** | Downloads full catalog via `getOpportunities()`, scores all items client-side, renders 8 horizontal carousels (6 items each) for logged-in users and blurred/locked previews for guests. |
| **Opportunities Explorer (`/opportunities`)** | **Implemented** | Cursor-based Firestore pagination (`limit(21)` + `startAfter`, displaying 20 cards/page), URL query parameter sync, category/source/active filters, client-side search & match-score sorting on the active page slice. |
| **Opportunity Detail (`/opportunities/[id]`)** | **Implemented** | Single-doc read (`getOpportunityById`), `sessionStorage`-guarded atomic view counter (`increment(1)`), 5-part match breakdown, and targeted similarity query (`where("category", "==", ...).limit(10)`). |
| **Dashboard & Profile (`/dashboard`, `/profile`)** | **Implemented** | Student profile editor (branch, year, skills, interests, goal, preferred domains), saved bookmarks, top 3 AI recommendations, and Kanban-style application tracker (`Saved`, `Applied`, `Interview`, `Offer`, `Rejected`). |
| **Admin Portal (`/admin`)** | **Implemented** | Email-allowlisted admin UI (`ADMIN_EMAILS`) with manual upload, mock seeding, Devfolio proxy (`/api/proxy-devfolio`), data quality metrics, duplicate hash report, and expired-opportunity soft archival (`isActive: false`). |
| **Future Features (Roadmap)** | **Planned Only** | Server-side search/scoring, LLM PDF resume parser, 48h/24h deadline alerts (email/WhatsApp/push), AI cover letter/pitch generator, and hackathon teammate matching are **not implemented yet**. |

### 2.2 Current System Architecture Diagram

```mermaid
flowchart LR
    subgraph External["External Opportunity Sources"]
        DF["Devfolio REST API"]
        UN["Unstop Public API"]
        HE["HackerEarth (CLIST / Kontests)"]
        IS["Internshala HTML Pages"]
    end

    subgraph Crawler["Crawler Pipeline (GitHub Actions: 0 */12 * * *)"]
        ORCH["crawler/src/index.ts\nFetchers -> Normalizers -> SHA-256 Hash"]
        FADMIN["Firebase Admin SDK\nisDuplicateHash() + upsertOpportunity()"]
    end

    subgraph Cloud["Firebase Cloud (Direct Client & Admin Access)"]
        FAUTH["Firebase Authentication\n(Email/Pass + Google OAuth)"]
        FS[("Cloud Firestore\n- opportunities (~800+ docs)\n- users/{uid}\n  - saved_opportunities\n  - applications")]
        IDX["9 Composite Indexes\n(firestore.indexes.json)"]
    end

    subgraph NextApp["Next.js 16 Frontend (Browser SPA + 1 Proxy Route)"]
        PROXY["/api/proxy-devfolio"]
        LIB["lib/firestore.ts\n- 5-min in-memory TTL cache\n- In-flight promise dedup"]
        MATCH["lib/match-score.ts\nClient-side AI Match v2"]
        PAGES["Routes:\n/ (PersonalizedFeed)\n/opportunities (Explorer: limit 21)\n/opportunities/[id] (Detail: 1+10)\n/dashboard (4 Widgets)\n/profile & /admin"]
    end

    DF & UN & HE & IS --> ORCH --> FADMIN --> FS
    IDX -.-> FS
    DF -.-> PROXY --> PAGES
    FAUTH <--> PAGES
    PAGES --> LIB <--> FS
    PAGES --> MATCH
```

### 2.3 Component Communication & Data Flow Placement
- **Authentication:** Executes strictly on the client via Firebase Web SDK (`getFirebaseAuth()`). `AuthProvider` subscribes to `onAuthStateChanged`. Admin authorization relies on client-side email matching (`ADMIN_EMAILS`).
- **Matching:** Executes 100% in the browser (`calculateMatchScore` in `lib/match-score.ts`) inside `PersonalizedFeed`, `OpportunitiesExplorer`, `OpportunityDetailClient`, and `DashboardContent`.
- **Pagination:** Implemented **only** in `OpportunitiesExplorer` via `getOpportunitiesPaginated()` (`limit(21)` + `startAfter(lastDoc)`).
- **Caching:** Exists solely as a module-level JavaScript variable (`opportunityCache`, 5-minute TTL) plus `inflightOpportunitiesPromise` inside `frontend/lib/firestore.ts`.
- **User-Specific Data:** Stored under `users/{uid}` (profile doc) and subcollections `saved_opportunities` and `applications`, fetched independently per widget/page and synchronized across mounted components via browser `window` events (`bookmark-updated`, `tracker-updated`).

---

## 3. Root Cause Analysis (Database Read Amplification & Bottlenecks)

### 3.1 Clarifying Read Metrics (Critical Distinction)
Before diagnosing each culprit, four distinct metrics must not be conflated:
1. **Individual Query Reads:** Documents billed by Firestore for one `getDocs`/`getDoc` call (e.g., `1` for `getOpportunityById`, `21` for `getOpportunitiesPaginated`, `~814` for `getOpportunities`). Note: Firestore bills **1 read minimum** even if a query returns 0 documents.
2. **Concurrent / Burst Reads:** Multiple mounted components firing queries at the same time (e.g., 4 Dashboard widgets mounting together) or React Strict Mode double-invoking `useEffect` in local development.
3. **Daily Reads:** Total reads in a 24-hour UTC window against Firestore's **50,000 reads/day** Spark quota (exceeding this triggers `8 RESOURCE_EXHAUSTED` downtime on Spark or overage billing on Blaze).
4. **Cumulative Reads:** Lifetime project read counter (`~508K`) accumulated across all crawler deduplication checks (`isDuplicateHash` + `docRef.get()` per item across repeated runs), developer testing, and production user sessions.

---

### 3.2 Issue-by-Issue Deep Dive

#### Issue 1: Full-Collection Scan in `getOpportunities()` & `PersonalizedFeed`
1. **What is happening:** Every cold load of `/` (`PersonalizedFeed`) calls `getOpportunities()`, executing `getDocs(collection(db, "opportunities"))` with zero `where` or `limit` clauses.
2. **Component / Operation:** `frontend/components/opportunities/PersonalizedFeed.tsx` $\rightarrow$ `loadFeedData()` $\rightarrow$ `getOpportunities()` (`frontend/lib/firestore.ts`).
3. **Why it generates unnecessary reads:** Even though `PersonalizedFeed` only renders **at most 48 cards** (8 carousels $\times$ 6 cards), it downloads all `800+` documents to compute client-side match scores and derive carousels.
4. **Growth impact:**
   - `800` records $\approx$ `800` reads per cold homepage visit.
   - `10,000` records $\approx$ `10,000` reads/visit (just **5 cold homepage loads** exhaust the entire 50K/day Spark quota!).
   - `50,000` records $\approx$ `50,000` reads/visit (1 single user hits the daily limit; payload size `~25–50 MB` crashes mobile browsers).
   - `100,000` records $\approx$ `100,000` reads/visit (completely unusable and financially unsustainable).
5. **Classification:** **Application Architecture + Query Design problem** (performing collection-wide OLAP/ranking in the browser).
6. **Root Cause:** No backend service or precomputed user-opportunity recommendation store exists.
7. **Replacement:** Move scoring to the backend via precomputed `recommendation_results` + indexed SQL queries returning only the needed `~30–48` rows.

#### Issue 2: Redundant Full-Catalog Reads in Dashboard Widgets & Bookmark Sync
1. **What is happening:** `/dashboard` mounts 4 data-reading widgets (`SavedOpportunitiesSection`, `AIRecommendationsCount`, `AIRecommendationsSection`, `ApplicationTrackerBoard`) that all invoke `getOpportunities()`. Furthermore, `SavedOpportunitiesSection`'s `syncBookmarks()` explicitly calls `getOpportunities()` inside its `bookmark-updated` listener.
2. **Component / Operation:** `frontend/components/auth/DashboardContent.tsx` (`loadSaved`, `syncBookmarks`, `AIRecommendationsCount`, `loadRecommendations`, `loadData`).
3. **Why it generates unnecessary reads:** To display 3 saved cards, 3 recommended cards, and a handful of tracked applications, the Dashboard downloads the entire catalog (`800+` docs) whenever the cache is cold, and re-invokes `getOpportunities()` on every bookmark toggle if the 5-minute TTL has expired. In React Strict Mode or across page reloads, a single 3-minute test session navigating `/` $\rightarrow$ `/dashboard` $\rightarrow$ bookmarking $\rightarrow$ `/opportunities` easily triggers `~10` full scans (`~8,000` reads).
4. **Growth impact:** Scales linearly ($O(N)$ per cold Dashboard load) with total database size rather than $O(K)$ with the user's $K$ bookmarks/applications.
5. **Classification:** **Application Architecture problem** (widgets fetching global catalog instead of joining user IDs to specific records).
6. **Root Cause:** Lack of a `GET /api/v1/dashboard` endpoint performing a SQL `JOIN` on `saved_opportunities` and `applications`.
7. **Replacement:** Backend SQL queries fetching only the exact `opportunity_id`s saved/applied by the user + precomputed top recommendations.

#### Issue 3: Ephemeral In-Memory Cache Resetting Across Hard Reloads & Instances
1. **What is happening:** `opportunityCache` in `frontend/lib/firestore.ts` is a module-scoped browser JS variable with a 5-minute TTL.
2. **Component / Operation:** `frontend/lib/firestore.ts` (`let opportunityCache`, `inflightOpportunitiesPromise`).
3. **Why it generates unnecessary reads:** Hard refreshes (`F5`), opening links in new tabs, browser tab discards, or separate user sessions start with `opportunityCache = null`, forcing a brand-new `800+` doc download. It also provides **zero cross-user sharing**—1,000 concurrent users each download the entire collection independently.
4. **Growth impact:** At 1,000 concurrent users and 10,000 records, cold visits generate `10,000,000` reads (`~$6.00` per single wave on Firestore Blaze) and severe bandwidth egress.
5. **Classification:** **Application Architecture problem** (client-local caching cannot replace shared server-side caching).
6. **Replacement:** Shared backend caching (in-process LRU on backend server, scaling to Redis if multi-instance) + HTTP CDN caching for public reads.

#### Issue 4: Explorer Search & Match-Score Sorting Limited to Current 20-Item Page
1. **What is happening:** `OpportunitiesExplorer` fetches 20 items from Firestore ordered by `createdAt` or `deadline`. Then keyword search (`debouncedSearchQuery`), deadline window (`deadlineFilter`), `minMatchScore`, and `Highest Match Score` sorting execute in memory **only on those 20 records**.
2. **Component / Operation:** `frontend/components/opportunities/OpportunitiesExplorer.tsx` (`opportunitiesWithScores`, `filteredOpportunities`, `sortedAndFilteredOpportunities`).
3. **Why it generates unnecessary reads / poor UX:** Users searching `"Python"` or sorting by `"Highest Match Score"` miss matching items on pages 2–40, or get empty pages after client-side post-filtering. Conversely, fixing this in Firestore without a backend would force reverting to full-collection scans or creating dozens of composite indexes.
4. **Growth impact:** As database grows from `800` $\rightarrow$ `100,000`, searching only within the newest 20 items renders search and match sorting practically broken.
5. **Classification:** **Database Limitation + Architecture problem**. Firestore lacks native substring/full-text search (`LIKE`/`tsvector`), multi-inequality joins, and dynamic per-user score sorting.
6. **Root Cause:** Using a NoSQL document store directly from the browser for multi-faceted search and personalized ranking.
7. **Replacement:** Backend API querying PostgreSQL with `tsvector` + `pg_trgm` FTS, SQL `WHERE` filters, `JOIN recommendation_results`, and `LIMIT/OFFSET` or keyset pagination.

#### Issue 5: Admin Metrics & Crawler Read Amplification
1. **What is happening:**
   - Admin `Data Quality` tab calls `getOpportunities()` to compute completeness and hash duplicates across the entire collection, and `archiveExpiredOpportunities()` updates expired documents one-by-one in a loop.
   - Crawler (`crawler/src/services/firestore.ts`) executes **2 Firestore reads per crawled item** (`isDuplicateHash` query + `docRef.get()` in `upsertOpportunity`) $\rightarrow$ `~812 × 2 = ~1,624` reads every 12 hours (`~3,250` reads/day, `~100K` reads/month just from cron!).
2. **Classification:** **Application Architecture + Database Query-Design problem**.
3. **Replacement:** SQL `COUNT(*) FILTER (...)`, `GROUP BY`, `ON CONFLICT (id) DO UPDATE` / `hash` unique constraints, and a single bulk `UPDATE opportunities SET is_active = false WHERE deadline < CURRENT_DATE`.

---

## 4. Solution Comparison

### Options Evaluated

- **Option A: Optimize Existing Firebase Architecture** — Keep Firestore + Firebase Auth, add Next.js Route Handlers (or Cloud Functions) with `firebase-admin`, move matching/caching to the backend, add Algolia/Typesense for search, and refactor Dashboard/Feed queries.
- **Option B: Migrate to PostgreSQL using Supabase** — Use Supabase managed PostgreSQL as primary DB, either keeping Firebase Auth or adopting Supabase Auth, plus a backend API layer (or Supabase Edge/Next.js APIs).
- **Option C: PostgreSQL (Neon) + Independently Managed Backend Service** — Use **Neon Serverless PostgreSQL** as primary DB, a standalone **Node.js + Fastify (TypeScript)** backend API (on Railway/Render/Fly.io), **Vercel** for Next.js frontend, and **Firebase Auth** (token verification via `firebase-admin`) in Phase 1.
- **Option D: Serverless Next.js Monolith (Vercel + Neon + Next.js Route Handlers)** — Same Neon PostgreSQL DB, but backend APIs live inside Next.js App Router Route Handlers (`/api/*`) deployed together on Vercel (with external crawler via GitHub Actions).

### 14-Criterion Architecture Comparison

| Criterion | Option A: Optimized Firebase + Search SaaS | Option B: Supabase PostgreSQL (BaaS) | Option C: Neon PostgreSQL + Fastify Backend *(Recommended)* | Option D: Neon PostgreSQL + Next.js Route Handlers |
|---|---|---|---|---|
| **Scalability** | High for simple key/doc lookups; complex queries hit Firestore index limits; requires external search at scale. | High (Postgres scales to millions of rows with read replicas & Supavisor pooling). | **High** (Neon autoscaling compute + PgBouncer pooling + persistent Node.js server scaling). | High for stateless APIs; constrained by serverless cold starts & Vercel function timeouts (`10s` Hobby / `60s` Pro). |
| **DB Read/Write Economics** | Billed **per document read/write** (`50k/day` free, then `$0.06/100k`). A single list/admin bug burns budget. | Flat `$25/mo` Pro (`8GB`, `250GB` egress) or Free (`500MB`, pauses after 7 days inactivity). | **Optimal**: Usage-based compute (`$0` Free without 7-day pause; `~$5–$15/mo` Launch); zero per-row read fees! | Same Neon DB economics, but serverless invocations trigger cold starts/DB wake-ups per edge hit. |
| **Query Performance** | Fast single-doc reads; weak joins, aggregations, and multi-filter search. | Native SQL joins, `COUNT`/`GROUP BY`, `tsvector` + `pg_trgm` (`<20ms`). | **Native SQL joins, GIN/trigram search, precomputed score joins (`<15ms`) + persistent TCP pool.** | Native SQL, but HTTP/serverless pooling adds slight latency per cold invocation. |
| **Developer Experience** | High friction maintaining composite index JSON + external search sync. | Great SQL + Studio UI + Drizzle/Prisma support. | **Excellent**: Full TypeScript + Drizzle/Prisma ORM + Neon copy-on-write DB branching per PR. | Excellent single-repo DX; harder to run background/async jobs safely within HTTP requests. |
| **Authentication** | Native Firebase Auth (`50k MAU` free). | Supabase Auth (`50k MAU` free, `$25/mo` Pro `100k MAU`), requires auth migration if switching. | **Keep Firebase Auth (`50k MAU` free)** via backend JWT verification (`0` user migration disruption). | Keep Firebase Auth via backend JWT verification in Route Handlers. |
| **Security** | Security Rules + Admin SDK if backend added. | Row-Level Security (RLS) +/or backend RBAC. | **Strict API boundary**: DB inaccessible to browser; centralized Fastify JWT + RBAC + Zod validation + rate limiting. | Centralized in Next.js Route Handlers; risk of accidental server/client import leaks if careless. |
| **Data Relationships** | Weak (denormalized subcollections, manual client joins). | **Strong relational ACID foreign keys & joins.** | **Strong relational ACID foreign keys, cascading deletes, unique hash constraints.** | Strong relational ACID foreign keys & joins. |
| **Filtering & Search** | Requires external Typesense/Meilisearch (`+$20–$22/mo`) for substring/typo search. | Native Postgres `tsvector` + `pg_trgm` + `pgvector` included at `$0` extra. | **Native Postgres `tsvector` + `pg_trgm` + arbitrary SQL `WHERE`/`ORDER BY` at `$0` extra.** | Native Postgres `tsvector` + `pg_trgm`. |
| **Caching Support** | Needs Upstash Redis or Next.js cache. | Needs Redis or edge cache for multi-region. | **In-process LRU cache in Fastify (`$0/mo`)** + HTTP cache headers; easy Upstash Redis upgrade later. | No reliable in-memory cache across serverless Lambdas; requires Upstash Redis sooner. |
| **Deployment Complexity** | Low–Medium (higher if adding Typesense + Cloud Functions). | Low–Medium. | **Medium (Clean)**: Vercel (Frontend) + Railway/Render (Fastify API) + Neon (DB) + GitHub Actions (Crawler). | **Low**: Single Vercel deploy + Neon + GitHub Actions. |
| **Maintenance** | High cognitive load around read budgets & index sprawl. | Low–Medium (watch Free tier 7-day auto-pause). | **Low**: Standard SQL migrations, clear backend/frontend boundary, zero read-quota panic. | Low initially; painful when adding background workers or long tasks. |
| **Long-Term Cost** | Unpredictable at high read volumes + mandatory Blaze + `~$20/mo` Search SaaS. | `$25/mo` (Pro) + compute add-ons. | **`$0/mo` Dev/MVP → `~$10–$25/mo` Small Prod** (predictable, no per-read surprises). | `$0/mo` Hobby (non-commercial only!) → `$20/mo/seat` Vercel Pro if commercial. |
| **Vendor Lock-in** | High (Firestore proprietary APIs, Rules, Indexes). | Low–Medium (standard Postgres; medium if coupled to Supabase SDK/RLS). | **Very Low**: Standard PostgreSQL + standard HTTP REST JSON API + portable Node.js service. | Low DB lock-in; moderate Vercel serverless coupling. |
| **Migration Complexity** | Low (stay on Firestore, refactor queries/backend). | Medium–High (data + potentially Auth migration). | **Medium (Safe & Phased)**: Data ETL to Postgres while keeping Firebase Auth intact. | Medium (Data ETL to Postgres while keeping Firebase Auth). |

### Primary Recommendation: **Option C — Neon PostgreSQL + Standalone Fastify (TypeScript) Backend + Firebase Auth (Phase 1)**

**Why Option C is the best fit for CareerRadarAI 2.0:**
1. **Solves the exact problem permanently:** Relational SQL (`JOIN`, `COUNT`, `WHERE`, `tsvector`, `pg_trgm`) eliminates per-read billing anxiety and replaces 9+ rigid Firestore composite indexes + client-side filtering with a single database that handles filtering, search, pagination, admin aggregations, and application tracking natively.
2. **Zero-pause Free Tier & Branching:** Unlike Supabase Free (which pauses projects after 7 days of inactivity), Neon Free only scales compute to zero after 5 minutes of idle and wakes automatically when the 12-hour crawler or a user connects. Copy-on-write branches give clean isolated dev/staging databases.
3. **True Backend Separation without Serverless Constraints:** Running Fastify on a persistent container (Railway/Render/Fly.io) provides built-in in-process LRU caching (`$0` vs paying for Redis immediately), persistent connection pooling, clean rate limiting, and non-blocking async recomputation of match scores when profiles update or crawlers finish—capabilities that struggle inside Vercel serverless `10s` limits.
4. **Preserves Existing Users:** Keeping Firebase Auth behind a backend JWT verifier avoids forcing existing students to reset passwords or re-link Google accounts during database migration.

*(Pragmatic note: Option D—Next.js Route Handlers—is a valid temporary stepping stone if you want zero extra backend host during initial prototyping, using the exact same Neon schema and API contracts, before extracting to Fastify when background scoring or commercial Vercel limits apply.)*

---

## 5. Recommended Architecture (CareerRadarAI 2.0)

### 5.1 High-Level Target System Diagram

```mermaid
flowchart TB
    subgraph Ext["External Opportunity Sources"]
        S1["Devfolio API"]
        S2["Unstop API"]
        S3["HackerEarth (CLIST / Kontests)"]
        S4["Internshala Scraper"]
    end

    subgraph Jobs["Ingestion & Scheduled Jobs (GitHub Actions / Worker)"]
        CRON["Scheduled Trigger (0 */12 * * *)"]
        CRAWL["Independent Crawler Service\nFetch -> Validate -> Normalize -> SHA-256 Dedupe"]
        WH["POST /internal/ingestion/sync-complete"]
    end

    subgraph Data["Data & Auth Infrastructure"]
        PG[("Neon Managed PostgreSQL\n- opportunities\n- users & user_profiles\n- saved_opportunities\n- applications\n- recommendation_results\n- notifications\n- crawler_logs")]
        FAUTH["Firebase Authentication\n(Client Sign-In -> JWT ID Token)"]
    end

    subgraph API["Backend API Layer (Node.js + Fastify + TypeScript)"]
        MW["Auth Middleware (firebase-admin verifyIdToken)\n+ Rate Limiter + Zod Validation"]
        CACHE["In-Process LRU Cache\n(Public feeds, facets, detail pages)\n[Upgradeable to Upstash Redis]"]
        REC["Recommendation Engine v2\nEvent-driven precomputed scoring\n-> recommendation_results"]
        ROUTES["REST API v1:\n/opportunities, /feed, /dashboard,\n/profile, /bookmarks, /applications,\n/notifications, /admin"]
        MON["Structured Logging & Error Tracking\n(Pino + Sentry)"]
    end

    subgraph Client["Next.js 16 Frontend (Vercel + CDN)"]
        UI["App Router Pages\n/, /opportunities, /opportunities/[id],\n/dashboard, /profile, /admin"]
    end

    S1 & S2 & S3 & S4 --> CRAWL
    CRON --> CRAWL
    CRAWL -->|"Direct SQL Upsert (Pooler)\n& Log source_sync_status"| PG
    CRAWL -->|"Notify new/updated IDs"| WH --> REC
    REC <-->|"Read active opps & profiles\nWrite recommendation_results"| PG

    Client <-->|"Sign-in / Refresh JWT"| FAUTH
    UI -->|"HTTPS REST + Bearer ID Token"| MW --> ROUTES
    ROUTES <--> CACHE
    ROUTES <--> PG
    ROUTES --> MON
```

### 5.2 Dedicated Sub-Flow Diagrams

#### Flow 1: Opportunity Ingestion Flow
```mermaid
sequenceDiagram
    participant GA as GitHub Actions (12h Cron)
    participant CR as Crawler Service
    participant SRC as External APIs/HTML
    participant DB as Neon PostgreSQL
    participant API as Fastify Backend

    GA->>CR: Trigger ingestion run
    CR->>DB: INSERT crawler_logs (status='running')
    par Fetch Sources Independently (Promise.allSettled)
        CR->>SRC: Fetch Devfolio (retry/backoff)
        CR->>SRC: Fetch Unstop (paginated)
        CR->>SRC: Fetch HackerEarth (CLIST/Kontests)
        CR->>SRC: Scrape Internshala (Cheerio)
    end
    Note over CR: Failed sources log error without aborting others
    CR->>CR: Validate schema, estimate deadlines, compute SHA-256 hash
    CR->>DB: Bulk UPSERT opportunities ON CONFLICT (external_key / hash)
    CR->>DB: UPDATE expired active opportunities (is_active = false)
    CR->>DB: UPDATE crawler_logs & source_sync_status (inserted/updated/skipped)
    CR->>API: POST /internal/ingestion/complete (with HMAC secret)
    API->>API: Invalidate public feed/explorer LRU cache
    API-->>DB: Async batch-score new/updated opps -> recommendation_results
```

#### Flow 2: Normal User Request (Explorer Search & Filter)
```mermaid
sequenceDiagram
    actor U as Student User
    participant FE as Next.js Explorer (/opportunities)
    participant API as Fastify Backend (/api/v1/opportunities)
    participant LRU as In-Process LRU Cache
    participant DB as Neon PostgreSQL

    U->>FE: Search "React", Filter: Internship, Sort: Match Score, Page 1
    FE->>API: GET /api/v1/opportunities?q=React&category=Internship&sort=match&page=1&limit=20 (Bearer JWT)
    API->>API: Verify JWT & Check Rate Limit
    alt Public sort (latest / deadline) & cache hit
        API->>LRU: Lookup cache key
        LRU-->>API: Return cached 20 items + total count
    else Personalized sort or cache miss
        API->>DB: SQL WHERE is_active & category & FTS/trigram JOIN recommendation_results ORDER BY score DESC LIMIT 20 OFFSET 0
        DB-->>API: Return exact 20 rows + total count + facet counts
    end
    API-->>FE: JSON { items: [...20], pagination: { page: 1, hasMore: true, total: 142 } }
```

#### Flow 3: Personalized Recommendation Generation
```mermaid
sequenceDiagram
    actor U as Student User
    participant FE as Profile Page (/profile)
    participant API as Fastify Backend
    participant REC as Match Engine v2 Worker
    participant DB as Neon PostgreSQL

    U->>FE: Updates skills=["TypeScript","Next.js"], careerGoal="Frontend"
    FE->>API: PUT /api/v1/profile (Bearer JWT)
    API->>DB: UPDATE user_profiles + user_preferences
    API->>REC: Trigger asynchronous rescoreUser(userId)
    API-->>FE: 200 OK (Updated profile + rescore status)
    REC->>DB: SELECT active opportunities (is_active = true AND deadline >= CURRENT_DATE)
    REC->>REC: Run deterministic weighted scoring (40/25/15/10/10)
    REC->>DB: DELETE stale & UPSERT top 150 rows into recommendation_results
    Note over FE,DB: Subsequent GET /api/v1/feed reads top 6 per category in <5ms
```

#### Flow 4: User Application Tracking
```mermaid
sequenceDiagram
    actor U as Student User
    participant FE as Dashboard / Card
    participant API as Fastify Backend
    participant DB as Neon PostgreSQL

    U->>FE: Changes status to "interview"
    FE->>FE: Optimistic UI update
    FE->>API: PUT /api/v1/applications/:opportunityId { status: "interview" }
    API->>API: Verify JWT -> extract user_id
    API->>DB: INSERT INTO applications (user_id, opportunity_id, status) ON CONFLICT (user_id, opportunity_id) DO UPDATE
    DB-->>API: Updated application row
    API-->>FE: 200 OK { opportunityId, status: "interview", updatedAt }
```

---

## 6. Database and Schema Design

### 6.1 Primary Database & Hosting Recommendation
- **Database:** **PostgreSQL 16+** (with extensions `pg_trgm` for fuzzy/substring search and `pgcrypto` for UUID generation).
- **Hosting:** **Neon PostgreSQL** (Serverless Postgres with built-in PgBouncer connection pooling, copy-on-write dev/staging branches, and point-in-time recovery).
- **Dev vs. Prod Environments:**
  - `main` branch in Neon = Production database (protected, automated PITR backups).
  - `staging` / `dev` branches in Neon = Isolated copy-on-write branches forked from schema/anonymized data for safe migrations and crawler testing.

### 6.2 Complete Relational SQL Schema

```sql
-- Enable extensions for fuzzy search and UUIDs
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. USERS (Core Identity mapped cleanly from Firebase UID)
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    firebase_uid    VARCHAR(128) UNIQUE NOT NULL,       -- Preserves existing Firebase Auth UID
    email           VARCHAR(255) UNIQUE NOT NULL,
    role            VARCHAR(20) NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at   TIMESTAMPTZ
);

-- 2. USER PROFILES (1:1 with users, drives AI Match Engine v2)
CREATE TABLE user_profiles (
    user_id            UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    full_name          VARCHAR(150) NOT NULL DEFAULT '',
    college            VARCHAR(200) NOT NULL DEFAULT '',
    branch             VARCHAR(120) NOT NULL DEFAULT '',
    academic_year      VARCHAR(40)  NOT NULL DEFAULT '',
    skills             TEXT[]       NOT NULL DEFAULT '{}',
    interests          TEXT[]       NOT NULL DEFAULT '{}',
    career_goal        VARCHAR(150) NOT NULL DEFAULT '',
    preferred_domains  TEXT[]       NOT NULL DEFAULT '{}',
    completeness_pct   SMALLINT     NOT NULL DEFAULT 0 CHECK (completeness_pct BETWEEN 0 AND 100),
    updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 3. USER PREFERENCES (Notification & Feed settings)
CREATE TABLE user_preferences (
    user_id                UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email_alerts_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    deadline_alert_hours   INT     NOT NULL DEFAULT 48,
    preferred_categories   TEXT[]  NOT NULL DEFAULT '{}',
    hide_expired           BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. OPPORTUNITIES (Core catalog)
CREATE TABLE opportunities (
    id                    VARCHAR(160) PRIMARY KEY,     -- Preserves legacy "{source}_{externalId}" IDs
    source                VARCHAR(40)  NOT NULL,        -- devfolio | unstop | hackerearth | internshala | manual
    external_id           VARCHAR(128) NOT NULL,
    title                 VARCHAR(300) NOT NULL,
    category              VARCHAR(32)  NOT NULL CHECK (category IN ('Internship', 'Hackathon', 'Scholarship', 'Fellowship', 'Competition')),
    organizer             VARCHAR(200) NOT NULL,
    deadline              DATE         NOT NULL,
    is_deadline_estimated BOOLEAN      NOT NULL DEFAULT FALSE,
    description           TEXT         NOT NULL DEFAULT '',
    apply_url             TEXT         NOT NULL,
    tags                  TEXT[]       NOT NULL DEFAULT '{}',
    fingerprint_hash      CHAR(64)     NOT NULL,        -- SHA-256 deduplication hash
    is_active             BOOLEAN      NOT NULL DEFAULT TRUE,
    views_count           INT          NOT NULL DEFAULT 0,
    search_vector         TSVECTOR GENERATED ALWAYS AS (
                              setweight(to_tsvector('english', COALESCE(title, '')), 'A') ||
                              setweight(to_tsvector('english', COALESCE(organizer, '')), 'B') ||
                              setweight(to_tsvector('english', COALESCE(description, '')), 'C')
                          ) STORED,
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_source_external UNIQUE (source, external_id),
    CONSTRAINT uq_fingerprint_hash UNIQUE (fingerprint_hash)
);

-- 5. SAVED OPPORTUNITIES (Bookmarks M:N Join Table)
CREATE TABLE saved_opportunities (
    user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opportunity_id  VARCHAR(160) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    saved_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, opportunity_id)
);

-- 6. APPLICATIONS (Pipeline Tracker M:N Join Table)
CREATE TABLE applications (
    user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opportunity_id  VARCHAR(160) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    status          VARCHAR(20)  NOT NULL CHECK (status IN ('applied', 'interview', 'offer', 'rejected')),
    notes           TEXT,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, opportunity_id)
);

-- 7. RECOMMENDATION RESULTS (Precomputed Match Scores per user)
CREATE TABLE recommendation_results (
    user_id          UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opportunity_id   VARCHAR(160) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    match_score      SMALLINT     NOT NULL CHECK (match_score BETWEEN 0 AND 100),
    match_reasons    TEXT[]       NOT NULL DEFAULT '{}',
    breakdown        JSONB        NOT NULL,               -- {skillsScore, interestScore, categoryScore, goalScore, completenessScore}
    computed_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, opportunity_id)
);

-- 8. NOTIFICATIONS (Deadline alerts & match digests)
CREATE TABLE notifications (
    id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    opportunity_id  VARCHAR(160) REFERENCES opportunities(id) ON DELETE SET NULL,
    type            VARCHAR(40)  NOT NULL,                -- 'deadline_soon' | 'new_high_match' | 'system'
    title           VARCHAR(200) NOT NULL,
    body            TEXT         NOT NULL,
    is_read         BOOLEAN      NOT NULL DEFAULT FALSE,
    sent_email_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 9. CRAWLER LOGS & SOURCE SYNC STATUS
CREATE TABLE crawler_runs (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    trigger_type    VARCHAR(30) NOT NULL,                 -- 'cron' | 'manual' | 'admin_proxy'
    status          VARCHAR(20) NOT NULL CHECK (status IN ('running', 'completed', 'partial_failure', 'failed')),
    total_fetched   INT         NOT NULL DEFAULT 0,
    total_inserted  INT         NOT NULL DEFAULT 0,
    total_updated   INT         NOT NULL DEFAULT 0,
    total_skipped   INT         NOT NULL DEFAULT 0,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at     TIMESTAMPTZ
);

CREATE TABLE source_sync_status (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id          UUID        NOT NULL REFERENCES crawler_runs(id) ON DELETE CASCADE,
    source          VARCHAR(40) NOT NULL,
    status          VARCHAR(20) NOT NULL CHECK (status IN ('success', 'failed')),
    fetched_count   INT         NOT NULL DEFAULT 0,
    inserted_count  INT         NOT NULL DEFAULT 0,
    updated_count   INT         NOT NULL DEFAULT 0,
    skipped_count   INT         NOT NULL DEFAULT 0,
    error_message   TEXT,
    duration_ms     INT
);

-- INDEXES FOR HIGH-SPEED QUERIES
CREATE INDEX idx_opp_active_created   ON opportunities (is_active, created_at DESC);
CREATE INDEX idx_opp_active_deadline  ON opportunities (is_active, deadline ASC);
CREATE INDEX idx_opp_category_active  ON opportunities (category, is_active, deadline ASC);
CREATE INDEX idx_opp_source_active    ON opportunities (source, is_active, created_at DESC);
CREATE INDEX idx_opp_tags_gin         ON opportunities USING GIN (tags);
CREATE INDEX idx_opp_search_gin       ON opportunities USING GIN (search_vector);
CREATE INDEX idx_opp_title_trgm       ON opportunities USING GIN (title gin_trgm_ops);

CREATE INDEX idx_rec_user_score       ON recommendation_results (user_id, match_score DESC);
CREATE INDEX idx_saved_user_date      ON saved_opportunities (user_id, saved_at DESC);
CREATE INDEX idx_app_user_status      ON applications (user_id, status, updated_at DESC);
CREATE INDEX idx_notif_user_unread    ON notifications (user_id, is_read, created_at DESC);
```

### 6.3 Why Every Table Should Be Relational
- **`saved_opportunities`, `applications`, `recommendation_results`, `notifications`** represent true many-to-many or 1-to-many relationships between `users` and `opportunities`. Using foreign keys with `ON DELETE CASCADE` guarantees zero orphaned bookmarks or stale application trackers if an opportunity or user is removed.
- **`opportunities`** benefits from `UNIQUE (fingerprint_hash)` and `UNIQUE (source, external_id)` enforced **atomically by the database engine**—eliminating the race conditions and double-read overhead of Firestore's `isDuplicateHash()` check.
- **Data Integrity & Backups:** `CHECK` constraints enforce valid categories, statuses, and score bounds (`0–100`) at the storage layer. Neon Launch provides 7-day point-in-time recovery (PITR) + automated daily logical `pg_dump` snapshots to cold storage (e.g., GitHub/S3/R2) for disaster recovery.

---

## 7. API Design

### 7.1 Backend Framework Selection

| Framework | Pros for CareerRadarAI 2.0 | Cons for CareerRadarAI 2.0 | Verdict |
|---|---|---|---|
| **Next.js Route Handlers (`/api/*`)** | Single repo/deployment on Vercel; zero extra hosting cost in Hobby dev. | Vercel Hobby forbids commercial use; `10s` serverless timeout limits background match scoring; no shared in-memory LRU cache across Lambda invocations; DB connection churn without HTTP driver. | Good fallback for strict `$0` prototype, weaker for Phase 2 scale. |
| **Node.js + Fastify + TypeScript** *(Recommended)* | **2–3× faster HTTP throughput than Express; built-in JSON Schema/Zod serialization; persistent process enables free in-memory LRU cache & steady Postgres pool; clean separation of concerns; effortless async scoring hooks.** | Requires deploying one extra service (Railway/Render/Fly.io `~$5–$7/mo`). | **Primary Choice** |
| **Node.js + Express** | Familiar ecosystem, minimal learning curve. | Lacks native schema validation, async error handling ergonomics (in Express 4), and built-in structured logging (`pino`) compared to Fastify. | Viable alternative if team prefers Express. |
| **NestJS** | Strong enterprise DI/module structure and OpenAPI decorators. | Heavy decorator/DI boilerplate slows down a lean team; unnecessary abstraction for ~15 REST endpoints. | Overengineered for MVP/v2. |

### 7.2 Core REST API Endpoints (`/api/v1`)

All protected endpoints expect `Authorization: Bearer <firebase_id_token>`. Rate limiting is enforced per IP (`100 req/min` public) and per UID (`200 req/min` authenticated) via `@fastify/rate-limit`.

#### 1. `GET /api/v1/opportunities` (Explorer Pagination, Search, Filter & Sort)
- **Query Params:** `q`, `categories` (csv), `sources` (csv), `active` (`true|false`), `deadlineWindow` (`7d|30d|any`), `minMatch` (`0-100`), `sort` (`match|deadline_asc|deadline_desc|latest`), `page` (default `1`), `limit` (max `50`, default `20`).
- **Response (`200 OK`):**
```json
{
  "items": [
    {
      "id": "unstop_1754324",
      "title": "Full Stack Developer Internship",
      "category": "Internship",
      "organizer": "Acme Tech",
      "source": "unstop",
      "deadline": "2026-12-28",
      "isDeadlineEstimated": false,
      "applyUrl": "https://unstop.com/...",
      "tags": ["React", "TypeScript", "Node.js"],
      "isActive": true,
      "matchScore": 92,
      "matchReasons": ["Matches React skill", "Matches TypeScript skill"],
      "isSaved": true,
      "trackerStatus": "applied"
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 148, "hasMore": true },
  "facets": {
    "categories": { "Internship": 88, "Hackathon": 42, "Competition": 18 },
    "sources": { "unstop": 54, "internshala": 72, "devfolio": 22 }
  }
}
```

#### 2. `GET /api/v1/feed` (Homepage Personalized Carousels & Quick Stats)
- **Auth:** Optional (returns public carousels + blurred preview placeholders for guests; returns personalized carousels + stats for logged-in users).
- **Response (`200 OK`):**
```json
{
  "stats": {
    "totalActive": 842,
    "internshipsAvailable": 612,
    "savedCount": 7,
    "highMatchCount": 43
  },
  "profileCompleteness": 100,
  "missingFields": [],
  "sections": {
    "continueApplications": [...],
    "savedForLater": [...],
    "recommendedForYou": [...],
    "bestMatches": [...],
    "internshipsForYou": [...],
    "hackathonsAndCompetitions": [...],
    "newThisWeek": [...],
    "recentlyAdded": [...]
  }
}
```

#### 3. `GET /api/v1/opportunities/:id` (Detail + Similarity + View Increment)
- **Behavior:** Returns opportunity details, user's 5-part match breakdown, `isSaved`, `trackerStatus`, and top 5 similar opportunities computed via SQL tag/category similarity. Increments `views_count` (deduplicated via short-lived token/session header).

#### 4. `GET /api/v1/dashboard` (Consolidated Dashboard Endpoint)
- **Behavior:** Single SQL transaction/query bundle returning summary counts, saved opportunity cards, tracked applications board (`Saved`, `Applied`, `Interview`, `Offer`, `Rejected`), and top 3 recommended opportunities. **Replaces 4 redundant full-collection scans with 1 lightweight endpoint.**

#### 5. `GET /api/v1/profile` & `PUT /api/v1/profile`
- **Request (`PUT`):** `{ fullName, college, branch, year, skills, interests, careerGoal, preferredDomains }`
- **Response (`200 OK`):** Returns updated profile, recalculated `completenessPct`, and triggers background `rescoreUser(userId)`.

#### 6. Bookmarks & Application Tracker
- `POST /api/v1/bookmarks/:opportunityId` & `DELETE /api/v1/bookmarks/:opportunityId`
- `PUT /api/v1/applications/:opportunityId` (`{ "status": "interview", "notes": "Round 1 technical scheduled" }`) & `DELETE /api/v1/applications/:opportunityId`

#### 7. Notifications & Preferences
- `GET /api/v1/notifications?unreadOnly=true` / `PATCH /api/v1/notifications/:id/read`
- `GET /api/v1/preferences` / `PUT /api/v1/preferences`

#### 8. Admin & Internal Endpoints (`role = 'admin'` or HMAC secret)
- `POST /api/v1/admin/opportunities` (Manual creation + hash deduplication check)
- `POST /api/v1/admin/archive-expired` (Single SQL bulk update: `UPDATE opportunities SET is_active = false WHERE deadline < CURRENT_DATE AND is_active = true`)
- `GET /api/v1/admin/quality-metrics` (Single SQL aggregation returning source quality, completeness, and sync history from `crawler_runs` / `source_sync_status`)
- `POST /internal/ingestion/complete` (Authenticated via `X-Ingestion-Signature` HMAC-SHA256 from crawler; invalidates LRU caches and queues incremental recommendation scoring)

---

## 8. Authentication Strategy

### Decision: **Keep Firebase Authentication (for CareerRadarAI 2.0 Launch), Enforced Server-Side**
1. **Why not migrate Auth immediately?**
   - Migrating user credentials (bcrypt/scrypt password hashes + Google OAuth linkages) between Firebase Auth and Supabase Auth introduces unnecessary account-lockout risk and complexity while providing zero immediate functional benefit.
   - Firebase Auth is **free up to 50,000 MAUs** for Email/Password and Google OAuth, and is already battle-tested in `frontend/contexts/AuthProvider.tsx`.
2. **How Security Improves in v2:**
   - **Currently (Insecure Pattern):** Admin access checks an email array (`ADMIN_EMAILS`) in client-side React code, and Firestore rules must trust client-side SDK writes.
   - **In v2 (Zero-Trust Backend):**
     1. Frontend signs in via Firebase Web SDK and attaches `idToken = await user.getIdToken()` in `Authorization: Bearer <token>`.
     2. Fastify middleware verifies the JWT cryptographically via `firebase-admin` (`auth.verifyIdToken(token)`).
     3. On first authenticated API call, the backend auto-provisions/links the row in `users (firebase_uid, email, role)`.
     4. Admin checks (`role === 'admin'`) happen strictly on the backend database record—never in browser code.
   - **Future Portability:** Because all PostgreSQL tables reference an internal `users.id` UUID (mapped to `firebase_uid`), swapping Firebase Auth for Supabase Auth, Clerk, or Auth.js later requires **zero database schema changes**—only updating the `firebase_uid` / auth middleware adapter.

---

## 9. Crawler Architecture

### 9.1 Evolution of the Existing Crawler (`crawler/`)
The existing modular structure (`fetchers/`, `normalizers/`, `services/`) is solid and should be **preserved** with four targeted upgrades:
1. **Fault-Isolated Fetching (`Promise.allSettled`):** Today, `Promise.all` means an unhandled throw in one fetcher could abort the entire run. Switching to `Promise.allSettled` guarantees that if Internshala or HackerEarth fails, Devfolio and Unstop still ingest cleanly while logging `partial_failure` in `crawler_runs` and `source_sync_status`.
2. **Database Target Swap (`services/postgres.ts`):** Replace `firebase-admin` reads/writes with `pg` (or Drizzle/Prisma) connected to Neon's pooled URL (`DATABASE_URL`).
   - Replace `isDuplicateHash()` + `docRef.get()` (2 reads/item) with single-round-trip bulk SQL `INSERT ... ON CONFLICT (source, external_id) DO UPDATE ...` + hash conflict filtering (`WHERE NOT EXISTS` / `ON CONFLICT (fingerprint_hash) DO NOTHING`).
3. **Structured Ingestion Logging & Post-Sync Webhook:** Record exact per-source metrics (`fetched`, `inserted`, `updated`, `skipped`, `duration_ms`, `error_message`) into PostgreSQL, automatically archive expired listings (`deadline < CURRENT_DATE`), and call `POST /internal/ingestion/complete` on the Fastify backend to trigger cache invalidation and incremental user scoring.
4. **Scheduler Choice:**
   - **Keep GitHub Actions (`cron: '0 */12 * * *'` + `workflow_dispatch`) for CareerRadarAI 2.0.** It costs **$0/mo** on public repos (and fits easily inside the 2,000 free min/mo on private repos since a bulk SQL ingestion takes `<30–60s` instead of 15+ minutes of sequential Firestore writes!), requires zero always-on worker VM, and keeps the crawler cleanly decoupled from the web backend.
   - **Move to a dedicated worker queue (BullMQ / Trigger.dev / Cloud Run Jobs)** only if scraping frequency increases to hourly or requires headless Playwright browsers.

---

## 10. Recommendation Engine (Hybrid Precomputed + Event-Driven)

### Preserving Deterministic Match Engine v2
We preserve the exact 5-factor formula (`Skills 40% + Interests 25% + Category 15% + Goal/Domains 10% + Completeness 10%`) and boundary-safe `matchesPhrase()` tokenizer so match scores remain explainable, deterministic, and `$0` LLM cost.

### Running & Scaling Without Scanning 100K Rows Per Request
1. **Where it runs:** In a shared TypeScript module inside the **Fastify backend** (eliminating client-side bundle bloat and protecting matching weights).
2. **Hybrid Execution Model (Event-Driven Precomputation):**
   - **Never compute across all opportunities on `GET /feed` or `GET /opportunities`.**
   - **Step A — SQL Candidate Pre-Filter:** Even at `100,000` total historical opportunities, **active** opportunities (`is_active = true AND deadline >= CURRENT_DATE`) typically number `1,000–5,000`. A fast SQL query retrieves active opportunities once into a short-lived shared batch or pre-filters using `tags && user_skills` + category filters.
   - **Step B — Persist Top Results:** Score active opportunities against the user profile and persist the top `200` matches (or all matches $\ge 40\%$) into `recommendation_results (user_id, opportunity_id, match_score, match_reasons, breakdown)`.
   - **Trigger 1 (Profile Update):** When `PUT /api/v1/profile` succeeds, asynchronously recompute `recommendation_results` for that single user (`<50ms` for 2,000 active opportunities in V8!).
   - **Trigger 2 (Crawler Sync Webhook):** When the crawler inserts/updates $M$ new opportunities (e.g., 50–350 items), the backend scores **only those $M$ new/updated opportunities** against active users (users active in the last 30 days) and upserts into `recommendation_results`. Inactive users are marked `recommendations_stale = true` and lazily rescored on their next login.
   - **Step C — Query-Time Joins:** `GET /api/v1/feed` and `GET /api/v1/opportunities?sort=match` simply execute an indexed `LEFT JOIN recommendation_results` in `<10ms`.
3. **Future AI/Semantic Upgrade Path:** The `JSONB breakdown` column and `pgvector` support in Neon allow seamlessly blending vector embedding similarity into `recommendation_results` in v2.5 without changing API contracts or frontend code.

---

## 11. Caching Strategy

### Do We Need Redis Right Now? **No.**
For `< 1,000` concurrent users running on a single Fastify backend instance, introducing managed Redis adds an extra external network hop, connection management, and either idle limits (`500K` free commands/mo on Upstash) or `$10+/mo` fixed overhead—for gains that an **in-process LRU cache** (`lru-cache`, max `50 MB`) handles locally in `<0.1ms` at `$0/mo`.

| Data Category | Cacheable? | Location & Strategy | TTL & Invalidation |
|---|---|---|---|
| **Public Explorer Pages (`latest` / `deadline` sorts without user state)** | **Yes** | Fastify in-process LRU + CDN `s-maxage=60, stale-while-revalidate=300` | **5 min TTL**; explicitly cleared on `POST /internal/ingestion/complete` & admin mutations. |
| **Opportunity Detail Public Metadata (`GET /opportunities/:id`)** | **Yes** | Fastify LRU (`opp:{id}`) | **10 min TTL**; invalidated on admin/crawler update for that `id`. |
| **Public Guest Feed (`GET /feed` unauthenticated)** | **Yes** | Fastify LRU (`guest_feed`) | **5 min TTL**; invalidated on ingestion webhook. |
| **Explorer Facet Counts** | **Yes** | Fastify LRU (`facets:active`) | **5 min TTL**; invalidated on ingestion webhook / archival. |
| **User-Specific Bookmarks, Applications, Profile, Notifications** | **No** *(or tiny 30s private cache)* | Direct PostgreSQL primary-key / indexed read (`<3ms`) | Always fresh on write to guarantee immediate optimistic/reload consistency. |
| **Personalized Feed (`GET /feed` authenticated)** | **Optional short cache** | Per-user `feed:{uid}` in LRU (`60s TTL`), or direct indexed SQL `JOIN` (`<8ms`) | Invalidated immediately on user profile update, bookmark, or status change. |

**When to add Upstash Redis:** Add Upstash Redis (`PAYG $0.20/100K commands` or `$10/mo` Fixed) **only when** scaling the Fastify backend to `>= 2` horizontal replicas (so replicas share rate-limit counters and cache invalidation) or introducing BullMQ background queues.

---

## 12. Complete Database Migration Strategy (Firestore $\rightarrow$ Neon PostgreSQL)

### 12.1 Managed PostgreSQL Provider Choice
- **Neon PostgreSQL vs. Supabase PostgreSQL:**
  - **Neon PostgreSQL (Recommended):** `$0/mo` Free tier with **100 CU-hours**, **1 GB** storage, **10 branches**, and **no 7-day forced pause** (auto-sleeps compute after 5 min idle and auto-wakes in `<500ms` on query); seamless usage-based **Launch** plan (`$0.106/CU-hr`, `$0.35/GB-mo`, `7-day` PITR history, `500 GB` transfer, typically `~$10–$15/mo`). Ideal when keeping Firebase Auth.
  - **Supabase PostgreSQL (Runner-Up):** Better only if you decide to replace Firebase Auth with Supabase Auth and use Supabase File Storage in one dashboard. Its Free tier **auto-pauses completely after 1 week of inactivity** (requiring manual dashboard restore), and production **Pro** starts at `$25/mo` flat.

### 12.2 Safe 14-Step Migration Plan

1. **Provision Neon Database:** Create `careerradar-prod` (and `staging` branch) in Neon (`ap-south-1` / Mumbai or `us-east-1` matching backend region).
2. **Apply Relational Schema:** Run versioned SQL migrations (via Drizzle Kit or Prisma Migrate) creating all 10 tables, `CHECK` constraints, `UNIQUE` constraints, and GIN/B-Tree indexes.
3. **Export Existing Firestore Records:** Run a standalone Node.js export script (`firebase-admin`) dumping `opportunities`, `users`, `users/*/saved_opportunities`, and `users/*/applications` to encrypted local NDJSON staging files, plus verify Firebase Auth user list (`admin.auth().listUsers()`) for email mapping.
4. **Transform Documents to Relational Rows:**
   - Map Firestore `Timestamp`s (`_seconds`) to ISO-8601 `TIMESTAMPTZ`.
   - Normalize missing/invalid `deadline` values, deduplicate any duplicate `fingerprint_hash` entries discovered during the audit (keeping the newest/most complete record and remapping any bookmarks/applications pointing to discarded duplicates!).
   - Preserve exact legacy `opportunities.id` (`devfolio_...`, `unstop_...`, `internshala_...`) so all existing shared URLs (`/opportunities/[id]`) continue working with zero broken links.
5. **Import `opportunities`:** Batch insert (`500` rows/transaction) into PostgreSQL `opportunities` with `ON CONFLICT DO NOTHING`.
6. **Import `users` & `user_profiles`:** Cross-reference `firebase_uid` from Firebase Auth export + `users/{uid}` Firestore profile docs; generate deterministic or fresh `UUID`s in `users.id` keyed by `firebase_uid` (preserving `firebase_uid` identically), calculate `completeness_pct`, and insert `user_profiles` + default `user_preferences`.
7. **Migrate `saved_opportunities`:** Map `(firebase_uid -> users.id, opp_id)` and bulk insert into `saved_opportunities`, filtering out or logging any orphan IDs pointing to deleted opportunities.
8. **Migrate `applications`:** Map `(firebase_uid -> users.id, opp_id, status, created_at, updated_at)` and bulk insert into `applications`.
9. **Handle Authentication Migration (Zero-Disruption):** No password hashes or OAuth links need to be exported or reset! Users keep logging in through Firebase Auth; the new backend maps `decodedToken.uid` $\rightarrow$ `users.firebase_uid` seamlessly.
10. **Verify Data Integrity:** Run automated verification queries comparing source vs. destination counts:
    - Total active/expired opportunities per `source` and `category`
    - Total users, profiles, bookmarks, and applications per `status`
    - Spot-check 25 random users' bookmarks, tracker states, and calculated match scores (v1 client vs. v2 backend parity check: exact 0%–100% score equality!).
11. **Deploy & Shadow-Test New Backend:** Deploy Fastify API connected to Neon; run automated integration + load tests and manual staging QA against the migrated data.
12. **Cutover Strategy (Read-Only Window vs. Dual-Write):**
    - **Recommended: Brief 5-Minute Maintenance Cutover Window** (instead of complex dual-write). Why? CareerRadarAI is a student discovery tool—a 5-minute maintenance banner during off-peak hours (e.g., 3:00 AM IST) eliminates distributed dual-write consistency bugs!
    - **Steps:** Pause GitHub Actions crawler $\rightarrow$ put frontend in brief maintenance / read-only mode $\rightarrow$ run incremental delta export from Firestore (any writes since initial sync) $\rightarrow$ deploy crawler targeting Neon + deploy frontend pointing to Fastify API.
13. **Monitor Production System:** Watch Fastify error logs, latency (`p95 < 100ms`), Neon compute metrics, and zero Firestore opportunity read growth for 72 hours.
14. **Retire Firestore:** Keep Firestore frozen as a read-only backup for 14–30 days; once verified, remove `firebase/firestore` client imports from `frontend/` and delete/archive the Firestore collections while keeping Firebase Auth active.

### 12.3 Rollback Procedure
Because Firestore remains untouched during the 14–30 day cool-down window (and Vercel supports instant 1-click deployment rollback to the previous frontend commit), if any critical issue occurs within the first 24 hours:
1. Revert Vercel frontend deployment to the previous Firestore-connected build.
2. Re-enable the Firestore crawler branch in GitHub Actions.
3. Export any new user signups/bookmarks created in Postgres during the window and replay them into Firestore.

---

## 13. Deployment Architecture & Hosting Recommendations

```mermaid
flowchart LR
    USER["Students / Browsers"] -->|HTTPS| VERCEL["Vercel\nNext.js 16 Frontend + Edge CDN"]
    VERCEL -->|REST JSON + Firebase JWT| API["Render / Railway\nFastify TypeScript API\n(In-process LRU + Match Engine)"]
    USER <-->|Auth SDK| FAUTH["Firebase Authentication\n(Google Cloud)"]
    API -->|verifyIdToken| FAUTH
    API -->|TLS Pooled SQL| NEON[("Neon PostgreSQL\nMain + Staging Branches\nPITR Backups")]
    GH["GitHub Actions\n12h Cron Crawler"] -->|TLS Pooled SQL| NEON
    GH -->|Signed Webhook| API
    API & GH --> SENTRY["Sentry + BetterStack / Pino Logs"]
```

| Service | Recommended Provider | Region | Environment & Secret Management |
|---|---|---|---|
| **Frontend** | **Vercel** | Global Edge CDN | `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_FIREBASE_*` in Vercel Env Vars (Preview vs. Production). |
| **Backend API** | **Railway** (Hobby) or **Render** (Starter always-on) | Closest to DB (e.g., Singapore / Frankfurt / US-East matching Neon region) | `DATABASE_URL` (pooled), `FIREBASE_SERVICE_ACCOUNT`, `INGESTION_WEBHOOK_SECRET`, `CORS_ORIGIN`. |
| **Database** | **Neon PostgreSQL** | Single primary region matching Backend API (`<2ms` RTT) | Separate Neon branches for `dev`, `staging`, and `main` (prod). |
| **Crawler** | **GitHub Actions** | GitHub-hosted `ubuntu-latest` | `DATABASE_URL`, `INGESTION_WEBHOOK_SECRET`, `CLIST_USERNAME`, `CLIST_API_KEY` in GitHub Secrets. |
| **Monitoring & Backups** | **Sentry** (Free tier) + **Neon PITR** + Scheduled `pg_dump` | Cloud | Alerts on HTTP 5xx, `p95 > 500ms`, or `crawler_runs.status = 'failed'`. |

---

## 14. Scalability Strategy & Growth Projections

### Behavior Across Opportunity & Traffic Milestones

| Scale Milestone | Expected Behavior & Bottlenecks | Required Action |
|---|---|---|
| **1,000 – 10,000 Opportunities / 100 Concurrent Users** | Active rows `~1,000–3,000`. PostgreSQL `tsvector` + GIN indexes respond in `<15ms`. Single Fastify instance (`512 MB RAM`) handles `100` concurrent users effortlessly with in-process LRU cache. | **No extra infrastructure needed.** Standard SQL indexes + Neon PgBouncer + LRU cache. |
| **50,000 Opportunities / 1,000 Concurrent Users** | Historical expired rows accumulate. `is_active = true` partial indexes (`WHERE is_active = true`) keep active queries tiny (`~5K` rows). Scoring `5K` active opps per user takes `~15–40ms`, so async background scoring prevents API blocking. | Add **partial indexes** (`WHERE is_active = true`), upgrade backend to `1 GB RAM`, and consider **Upstash Redis** if scaling to `2+` API replicas. |
| **100,000+ Opportunities / 10,000 Concurrent Users** | Substring/typo search (`pg_trgm`) and heavy multi-facet aggregations can saturate primary Postgres CPU under `10,000` concurrent users. Synchronous scoring on profile updates would queue up. | 1. Introduce **Read Replica** in Neon for `GET` traffic.<br>2. Introduce **Upstash Redis + BullMQ** worker queue for scoring & email notifications.<br>3. Introduce **Typesense or Meilisearch Cloud** (`~$20–$22/mo`) synced via ingestion webhook.<br>4. Archive opportunities expired `> 180` days to cold table (`opportunities_archive`). |

### What We Need Immediately vs. Later
- **Immediate (Day 1 of v2.0):** Relational schema + composite/GIN indexes, Neon built-in PgBouncer pooling, keyset/offset SQL pagination (`20/page`), Fastify in-process LRU cache, Vercel CDN for static assets, Sentry error tracking, Zod input validation, and rate limiting.
- **Later (Triggered by Metrics):** Upstash Redis (at `>= 2` backend replicas), BullMQ worker service (when adding bulk email alerts / LLM resume parsing), Typesense/Meilisearch (at `> 50K` active searchable docs or `p95` search latency `> 150ms`), and DB read replicas (at `> 2,000` concurrent users).

---

## 15. Cost Analysis (Verified Pricing & Assumptions)

*Assumptions: Pricing based on published 2025/2026 provider tiers; standard Email/Google auth `<50K MAUs`; `crawler` runs `~1 min` twice daily (`~60 min/mo` on GitHub Actions).*

| Component | Phase 0: Development / Hobby | Phase 1: Small Production (1K–5K MAU, <1K concurrent) | Phase 2: Growing Traffic (25K–50K MAU, 1K–5K concurrent) |
|---|---|---|---|
| **Frontend (Vercel)** | **$0/mo** (Hobby — *non-commercial only*) | **$0/mo** (Non-commercial) or **$20/mo** (Pro, 1 seat, commercial allowed) | **$20/mo** (Vercel Pro, 1 TB bandwidth included) |
| **Backend API (Fastify)** | **$0/mo** (Railway Free `$1` credit / Render Free) | **$5–$7/mo** (Railway Hobby `$5/mo` or Render Starter `$7/mo` always-on) | **$15–$25/mo** (2 small replicas or 1 GB–2 GB RAM instances) |
| **PostgreSQL (Neon)** | **$0/mo** (Free: `1 GB` storage, `100 CU-hrs/mo`, no 7-day pause) | **$5–$15/mo** (Launch: `$0.106/CU-hr`, `$0.35/GB`, `7-day` PITR) | **$25–$45/mo** (Higher active CU-hours + history + read compute) |
| **Authentication (Firebase Auth)** | **$0/mo** (`<50,000 MAU` free) | **$0/mo** (`<50,000 MAU` free) | **$0/mo** (up to `50K MAU`; `$0.0055/MAU` beyond `50K`) |
| **Crawler (GitHub Actions)** | **$0/mo** | **$0/mo** (public repo or within 2,000 free min/mo) | **$0/mo** |
| **Caching (LRU $\rightarrow$ Upstash Redis)** | **$0/mo** (In-process LRU) | **$0/mo** (In-process LRU) | **$0–$10/mo** (Upstash Free `500K` cmds $\rightarrow$ `$10/mo` Fixed / PAYG) |
| **Search (Postgres FTS $\rightarrow$ Meilisearch)** | **$0/mo** (Postgres `tsvector` + `pg_trgm`) | **$0/mo** (Postgres `tsvector` + `pg_trgm`) | **$0–$20/mo** (Postgres FTS until `50K+` active docs; `$20/mo` Meilisearch XS if needed) |
| **Estimated Monthly Total** | **$0 / month** | **$10 – $42 / month** *(depending on Vercel Hobby vs Pro)* | **$60 – $120 / month** |

*Compare this to keeping Firestore at growing traffic: without a backend, even 10,000 daily users loading 10,000 opportunities once per day = `100M reads/day` = **~$60/day (~$1,800/month)** on Blaze.*

---

## 16. Implementation Roadmap

Each phase is designed to run alongside the live Firestore MVP without breaking existing users until final cutover.

### Phase 1: Database & Migration Tooling (Foundation)
- **Objectives:** Stand up Neon PostgreSQL (`main` & `staging`), define schema, and validate Firestore $\rightarrow$ Postgres data migration.
- **Create:** `backend/` workspace (`package.json`, `tsconfig.json`), `backend/src/db/schema.sql` (or Drizzle schema), `backend/scripts/migrate-from-firestore.ts`, `backend/scripts/verify-migration.ts`.
- **Modify:** None (live app untouched).
- **Testing & Completion Criteria:** Migration script runs idempotently against Neon `staging`; 100% row-count parity for opportunities, users, bookmarks, and applications; zero orphaned FKs.
- **Risks:** Duplicate `fingerprint_hash` entries in legacy Firestore records. *Mitigation:* Remap references from duplicates to the canonical surviving `opportunity_id` during ETL.

### Phase 2: Backend API, Auth Middleware & Match Engine v2
- **Objectives:** Build the Fastify REST API, Firebase JWT verification, PostgreSQL queries, LRU cache, and precomputed Match Engine.
- **Create:** `backend/src/app.ts`, `backend/src/middleware/auth.ts` (`firebase-admin` token verifier), `backend/src/services/match-score.ts`, `backend/src/services/recommendation-worker.ts`, `backend/src/routes/{opportunities,feed,dashboard,profile,bookmarks,applications,admin,internal}.ts`, `backend/src/lib/cache.ts`.
- **Modify:** None in `frontend/` yet.
- **Testing & Completion Criteria:** Integration tests (`vitest`/`supertest`) verify pagination, FTS search, auth rejection on invalid JWT, RBAC on `/admin/*`, and exact match-score parity with legacy `frontend/lib/match-score.ts`.
- **Risks:** Slow cold start if user lacks `recommendation_results`. *Mitigation:* On-demand synchronous fallback restricted strictly to active opportunities (`limit 500` or tag-filtered) + persist immediately.

### Phase 3: Crawler Dual-Target & PostgreSQL Cutover
- **Objectives:** Point the ingestion pipeline at Neon PostgreSQL with bulk upserts, fault isolation, and cache-invalidation webhooks.
- **Modify:** `crawler/src/index.ts` (`Promise.allSettled`), `crawler/src/services/firestore.ts` $\rightarrow$ replace/add `crawler/src/services/postgres.ts`, `.github/workflows/sync-opportunities.yml`.
- **Create:** `crawler/src/services/webhook.ts`.
- **Testing & Completion Criteria:** `DRY_RUN=false` crawler run inserts/updates opportunities into Neon `staging`, logs `crawler_runs` & `source_sync_status`, archives expired items in 1 SQL statement, and triggers `POST /internal/ingestion/complete`.
- **Risks:** HackerEarth API downtime. *Mitigation:* Isolated source error handling logs failure in `source_sync_status` without failing Devfolio/Unstop/Internshala.

### Phase 4: Frontend API Integration & Cleanup
- **Objectives:** Switch Next.js frontend pages from direct Firestore SDK reads to the Fastify REST API while preserving all UI/Framer Motion components.
- **Create:** `frontend/lib/api-client.ts` (typed `fetch` wrapper attaching Firebase ID token).
- **Modify:** `frontend/components/opportunities/{PersonalizedFeed,OpportunitiesExplorer,OpportunityDetailClient}.tsx`, `frontend/components/auth/DashboardContent.tsx`, `frontend/app/{profile,admin}/page.tsx`, `frontend/lib/firestore.ts` (deprecate/remove opportunity read paths).
- **Testing & Completion Criteria:** Full end-to-end Playwright/manual QA across guest feed, logged-in feed, Explorer search/filters/pagination, Detail view, bookmarks, Kanban tracker, Profile save + rescore, and Admin dashboard; `0` client Firestore `opportunities` queries in network tab.
- **Risks:** CORS or token expiration edge cases. *Mitigation:* Automatic `user.getIdToken(true)` retry on `401` in `api-client.ts` + strict `CORS_ORIGIN`.

### Phase 5: Cutover, Notifications & Post-Launch Monitoring
- **Objectives:** Perform final delta sync, cut over production traffic, retire Firestore DB reads, and launch deadline notifications.
- **Create:** `backend/src/services/notifications.ts` (scheduled 48h/24h deadline alert job via Resend/SendGrid).
- **Modify:** Remove unused `firebase/firestore` code and `frontend/app/api/proxy-devfolio` once Fastify handles admin Devfolio sync.
- **Completion Criteria:** 72h clean production telemetry (`p95 < 100ms`, 0 critical Sentry errors, automated 12h crawler running cleanly on Neon).

---

## 17. Final Architecture Decision

1. **Should we keep Firebase, optimize it, or migrate away?**
   **Migrate the primary database away from Cloud Firestore to PostgreSQL**, while **keeping Firebase Authentication temporarily**. Although optimizing Firestore behind a backend would reduce the immediate read spike, Firestore's per-read pricing, lack of joins, lack of native full-text search, and rigid composite index requirements remain fundamentally misaligned with a multi-filter, relational, analytics-heavy career platform.
2. **If migrating, which database should we choose?**
   **Neon PostgreSQL.** It provides standard PostgreSQL (`tsvector`, `pg_trgm`, `pgvector`, foreign keys, constraints), built-in PgBouncer pooling, copy-on-write branching for dev/staging, and a `$0` Free tier that **does not pause after 7 days of inactivity**, scaling smoothly into usage-based Launch pricing (`~$5–$15/mo`).
3. **Should we use Supabase Auth or keep Firebase Authentication?**
   **Keep Firebase Authentication in CareerRadarAI 2.0.** It is free up to `50,000 MAUs`, already integrated into the frontend, and avoids risky password/OAuth migration for existing users. Verify Firebase JWT tokens on the backend and map `firebase_uid` to an internal PostgreSQL `users.id` UUID so auth remains swappable later.
4. **Should the backend be inside Next.js or separate?**
   **Separate backend service (Node.js + Fastify + TypeScript)** hosted on Railway or Render. It enforces a hard boundary between frontend and database, sustains persistent DB connection pools, provides free in-process LRU caching, avoids serverless execution limits for async match scoring, and avoids Vercel Hobby commercial restrictions on API compute.
5. **Do we need Redis?**
   **Not immediately.** Use an in-process LRU cache inside the Fastify backend (`$0/mo`, `<0.1ms` latency) for public feeds, facets, and detail pages. Introduce **Upstash Redis** only when scaling horizontally to `2+` backend instances or adding BullMQ queues.
6. **Do we need a dedicated search engine?**
   **Not immediately.** PostgreSQL's native **`tsvector` Full-Text Search + `pg_trgm` trigram GIN indexes** handle keyword search, ranking, and basic typo tolerance cleanly up to `50,000+` active records at `$0` extra cost. Add Typesense or Meilisearch Cloud only beyond `50K–100K` active records.
7. **Should recommendation scoring be live or precomputed?**
   **Precomputed (event-driven) in `recommendation_results`**, triggered asynchronously when a user updates their profile (`rescoreUser`) or when the crawler ingests new opportunities (`rescoreNewOpportunities`), with a fast active-only synchronous fallback for brand-new users. This eliminates full-catalog scans on every request.
8. **How should the crawler communicate with the database?**
   **Directly with PostgreSQL** (via Neon's pooled connection string using bulk `INSERT ... ON CONFLICT` upserts) for throughput and independence, followed by a single signed **webhook call (`POST /internal/ingestion/complete`)** to the Fastify backend to clear caches and trigger incremental recommendation scoring.
9. **What should the final production architecture look like?**
   **Vercel** (Next.js 16 Frontend + CDN) $\rightarrow$ **Railway/Render** (Fastify TypeScript API + LRU Cache + Match Engine v2) $\rightarrow$ **Neon PostgreSQL** (Primary DB + PITR Backups), paired with **Firebase Auth** (JWT verification) and **GitHub Actions** (12-hour fault-isolated Crawler).
10. **What is the most cost-effective way to build this without compromising future scalability?**
    Use `$0` Dev/MVP tiers (**Vercel Hobby** for non-commercial dev, **Neon Free**, **Firebase Auth <50K MAU**, **GitHub Actions**, **Fastify in-process LRU**, **Postgres FTS**) and step up to **`~$10–$42/mo`** in early production (Neon Launch + Railway/Render Starter always-on + Vercel Pro if commercial). Every component scales horizontally or vertically without rewrites.
11. **What should we implement first?**
    **Phase 1 & 2 first:** Stand up Neon PostgreSQL, write and test the idempotent Firestore-to-Postgres migration script on a `staging` branch, and build the `/api/v1/dashboard`, `/api/v1/feed`, and `/api/v1/opportunities` Fastify endpoints—because those directly eliminate the `8K`–`508K` Firestore read bleed without breaking the live site.
12. **What should we absolutely avoid?**
    - **Do not** call any database SDK directly from browser React components ever again.
    - **Do not** deploy microservices, Kubernetes, Kafka, Redis, or Meilisearch on Day 1—monolithic Fastify + PostgreSQL scales comfortably past `50,000` opportunities and `1,000+` concurrent users.
    - **Do not** attempt an unverified "big-bang" Firestore deletion or force-migrate Firebase Auth passwords during the database cutover.
    - **Do not** trust client-supplied `userId`, `matchScore`, or `ADMIN_EMAILS` arrays—enforce JWT verification, RBAC, and scoring strictly on the backend.

---

## 18. Phase 0 Completion Addendum (Current Verified Baseline)

> [!NOTE]
> Sections 1–17 above preserve the approved CareerRadarAI 2.0 target blueprint. **Neon PostgreSQL migration has not started.** This addendum records the verified Phase 0A + Phase 0B safety and isolation baseline implemented on branch `chore/career-radar-2.0-phase-0`.

### Completed Pre-Migration Safety & Stabilization Baseline

1. **Firestore Rules & Local Emulator Isolation:**
   - Tracked verbatim security rules in [`firestore.rules`](../firestore.rules) and configured local Firestore Emulator (`127.0.0.1:8080`, UI `4000`) in [`firebase.json`](../firebase.json).
   - Client initialization in [`frontend/lib/firebase/config.ts`](../frontend/lib/firebase/config.ts) strictly isolates `next dev` to the emulator and fails closed (`[Firebase Safety Guard]`) instead of hitting production Firestore; `getFirebaseAuth()` remains unchanged.
2. **Crawler Safety & CI Branch Guard:**
   - [`crawler/src/services/firestore.ts`](../crawler/src/services/firestore.ts) enforces `ALLOW_PROD_CRAWLER_WRITE=true` for production writes or validated `FIRESTORE_EMULATOR_HOST` for local emulator testing.
   - [`.github/workflows/sync-opportunities.yml`](../.github/workflows/sync-opportunities.yml) restricts `ALLOW_PROD_CRAWLER_WRITE` to `'true'` only when `github.ref == 'refs/heads/main'`.
3. **Targeted Firestore Reads (Pre-Postgres Reductions):**
   - [`frontend/lib/firestore.ts`](../frontend/lib/firestore.ts) adds `getOpportunitiesByIds()` (`documentId()` `in` chunked at `30`), gates `[Firestore Audit]` logs and `window.__FIRESTORE_AUDIT__` to development only, and moves `incrementOpportunityViews()` off direct client `updateDoc` calls.
   - [`frontend/components/auth/DashboardContent.tsx`](../frontend/components/auth/DashboardContent.tsx) (`SavedOpportunitiesSection`, `ApplicationTrackerBoard`) loads bookmarked and tracked records via `getOpportunitiesByIds()` instead of `getOpportunities()`.
   - [`frontend/components/opportunities/OpportunitiesExplorer.tsx`](../frontend/components/opportunities/OpportunitiesExplorer.tsx) removes the redundant `bookmark-updated` $\rightarrow$ `fetchApplications` listener.
4. **Server-Only View Counter & Card Safety:**
   - Added Next.js Route Handler `POST /api/opportunities/[id]/view` using server-only `firebase-admin` ([`admin.ts`](../frontend/lib/firebase/admin.ts), [`view-counter.ts`](../frontend/lib/server/view-counter.ts)) so client browsers cannot write directly to `/opportunities/{id}`, without weakening `firestore.rules`. Production deployments must configure `FIREBASE_SERVICE_ACCOUNT` (or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`) server-side; otherwise the route fails closed with HTTP `503`.
   - Added [`getCategoryStyle()`](../frontend/lib/categories.ts) fallback styling in `OpportunityCard` and `OpportunityDetailClient` to handle unexpected categories safely.
5. **Deferred Items & Testing Limits:**
   - `PersonalizedFeed`, `AIRecommendationsCount`, `AIRecommendationsSection`, `AdminPage` quality metrics, and Firestore `archiveExpiredOpportunities` / stats helpers still execute `getOpportunities()` until Neon PostgreSQL and backend recommendations are implemented in later phases.
   - Production Firestore read counts were not measured live during Phase 0B; verification used local synthetic Firestore Emulator datasets (`0` `firestore.googleapis.com` network calls confirmed in browser and Node integration suites). Authenticated browser UI flows on `/dashboard` and `/profile` remain unverified live pending an interactive authenticated test session.