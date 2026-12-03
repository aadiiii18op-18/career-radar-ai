# CareerRadarAI — Technical Project Report

**Project Title:** CareerRadarAI — AI-Powered Career Discovery, Matching, and Application Tracking Platform  
**Platform Stack:** Next.js 16, React 19, TypeScript, Tailwind CSS v4, Framer Motion, Firebase Auth & Cloud Firestore, Node.js Crawler  
**Database Project:** `career-radar-ai`  

---

## 1. Abstract & Executive Summary

**CareerRadarAI** is a full-stack web platform designed to centralize student career opportunities—specifically internships, hackathons, scholarships, fellowships, and competitions—into a single intelligent discovery and tracking workspace. 

In the current student ecosystem, opportunities are scattered across niche platforms such as Devfolio, Unstop, HackerEarth, and Internshala. Students spend significant time checking multiple portals manually, filtering out irrelevant roles, missing short registration deadlines, and managing application statuses across disconnected spreadsheets.

CareerRadarAI addresses these problems through a three-layer architecture:
1. **Automated Multi-Source Ingestion Engine (`crawler/`):** A TypeScript/Node.js pipeline (automated every 12 hours via GitHub Actions) that fetches opportunities from multiple APIs and web pages, normalizes them into a unified schema, estimates missing deadlines, and prevents cross-source duplicates using SHA-256 content fingerprinting.
2. **Deterministic AI Matching Engine (`frontend/lib/match-score.ts`):** A multi-factor scoring model (v2) that evaluates every opportunity against a student's skills, interests, academic year, career goal, preferred domains, and profile completeness to produce a transparent `0–100%` match score and explicit matching reasons.
3. **Interactive Discovery & Tracking Frontend (`frontend/`):** A dark-themed Next.js 16 App Router application offering a personalized home feed, cursor-paginated opportunity explorer, detail & similarity pages, a student profile builder, a Kanban-style application tracker dashboard, and an administrative data-quality portal.

---

## 2. Problem Statement & Objectives

### 2.1 Problem Statement
- **Information Fragmentation:** Students must monitor 4–6 separate portals daily to stay informed about internships, hackathons, and competitions.
- **Low Signal-to-Noise Ratio:** Existing portals list thousands of roles without cross-platform personalization based on a student's specific tech stack, academic year, and career goal.
- **Tracking Overhead:** Bookmarks and application stages (`Applied`, `Interview`, `Offer`, `Rejected`) are rarely unified across opportunities from different external platforms.
- **Duplicate Listings:** Cross-posted hackathons and internships clutter feeds when aggregated naively.

### 2.2 Core Objectives
1. Aggregate real, live opportunities automatically from major student portals into Cloud Firestore.
2. Enforce schema consistency and cross-source deduplication using cryptographic content hashing.
3. Compute deterministic, explainable match scores (`0–100%`) tailored to each student's profile.
4. Provide fast, server-paginated filtering (`20` records per page) while minimizing Firestore read costs within Spark-tier quotas.
5. Enable end-to-end opportunity bookmarking and Kanban pipeline tracking under authenticated user profiles.

---

## 3. System Architecture & Data Flow

CareerRadarAI follows a decoupled **Ingestion → Cloud Storage → Client Intelligence & Presentation** architecture:

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         1. INGESTION PIPELINE                             │
│  GitHub Actions (0 */12 * * *) / CLI (`crawler/src/index.ts`)             │
│  • Devfolio Fetcher (REST API + Exponential Backoff)                      │
│  • Unstop Fetcher (Paginated Public API: Hackathons/Competitions/Intern)  │
│  • HackerEarth Fetcher (CLIST API -> Kontests API -> Dry-run Fallback)    │
│  • Internshala Fetcher (Cheerio HTML Scraper across 5 Tech Categories)    │
│  • SHA-256 Hash Deduplicator + Deadline Estimator + Admin SDK Upsert      │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     │ Writes / Upserts
                                     ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                       2. CLOUD STORAGE & AUTH LAYER                       │
│  • Firebase Authentication (Email/Password + Google OAuth)                │
│  • Cloud Firestore (`opportunities`, `users/{uid}`, `saved_opportunities`,│
│    `applications`)                                                        │
│  • 9 Composite Indexes (`firestore.indexes.json`)                         │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     │ Queries / Reads / Writes
                                     ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                    3. FRONTEND APPLICATION (Next.js 16)                   │
│  • Data Access Layer (`lib/firestore.ts`): Cursor pagination + TTL cache  │
│  • AI Match Engine v2 (`lib/match-score.ts`): 5-factor weighted scoring   │
│  • Routes: `/`, `/opportunities`, `/opportunities/[id]`, `/dashboard`,    │
│    `/profile`, `/admin`, `/login`, `/signup`, `/api/proxy-devfolio`       │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Detailed Subsystem Design

### 4.1 Multi-Source Crawler & Deduplication (`crawler/`)
The crawler orchestrator ([`crawler/src/index.ts`](crawler/src/index.ts)) executes all four fetchers concurrently via `Promise.all()` and normalizes results into a common `Opportunity` interface:
- **Devfolio (`fetchers/devfolio.ts`, `normalizers/devfolio.ts`):** Queries `https://api.devfolio.co/api/hackathons` with `filter=application_open` and 3-attempt exponential backoff. Missing deadlines fall back to `+14 days` flagged with `isDeadlineEstimated: true`.
- **Unstop (`fetchers/unstop.ts`):** Paginates `https://unstop.com/api/public/opportunity/search-new` across `hackathons`, `competitions`, and `internships` (up to 5 pages × 15 items per category, 500ms throttling delay). Strips HTML descriptions and maps missing deadlines to `+21 days` (`isDeadlineEstimated: true`).
- **HackerEarth (`fetchers/hackerearth.ts`, `normalizers/hackerearth.ts`):** Uses `clist.by/api/v1/contest/` when API credentials (`CLIST_USERNAME`, `CLIST_API_KEY`) are provided, falls back to `kontests.net/api/v1/hackerearth`, and restricts static mock data strictly to `DRY_RUN` environments so production Firestore is never polluted.
- **Internshala (`fetchers/internshala.ts`):** Scrapes `div.individual_internship` blocks using `cheerio` across 5 technical categories (`web-development-internship`, `software-development-internship`, `machine-learning-internship`, `data-science-internship`, `ui-ux-design-internship`), extracting company, stipend, duration, skills tags, and calculating `postingDate + 21 days` deadlines (`isDeadlineEstimated: true`).

**Idempotency & Deduplication:**
- **Cross-Source Hash:** `SHA-256(normalizedTitle + "_" + normalizedOrganizer)` strips non-alphanumeric characters to detect identical events across platforms via `isDuplicateHash()`.
- **Idempotent Document Keys:** Records use `{source}_{externalId}` as Firestore document IDs. `upsertOpportunity()` checks existing fields (`title`, `organizer`, `description`, `deadline`, `url`, `tags`, `isDeadlineEstimated`) and skips unchanged documents while preserving original `createdAt` timestamps on updates.

### 4.2 Database Schema & Indexing (`firestore.indexes.json`)
Firestore stores data in two top-level collections:
1. **`opportunities/{id}`**: Stores normalized opportunity metadata, category, organizer, deadline, description, `applyUrl`, `source`, `isActive`, `isDeadlineEstimated`, `tags`, `hash`, `views`, `createdAt`, and `updatedAt`.
2. **`users/{uid}`**: Stores student profile attributes (`fullName`, `college`, `branch`, `year`, `skills`, `interests`, `careerGoal`, `preferredDomains`) alongside two user-scoped subcollections:
   - `saved_opportunities/{opportunityId}` (bookmark timestamps)
   - `applications/{opportunityId}` (application status: `applied | interview | offer | rejected`)

To enable server-side filtering (`isActive == true`, `category`, `source`) combined with sorting (`createdAt desc`, `deadline asc`, `deadline desc`) and `startAfter()` pagination, 9 composite indexes are defined in `firestore.indexes.json` and configured in `firebase.json`.

### 4.3 AI Match Scoring Engine v2 (`frontend/lib/match-score.ts`)
The matching algorithm evaluates compatibility deterministically on the client without external LLM latency or API costs:

$$\text{Match Score} = \min\left(100,\ \text{round}\left(S_{\text{skills}} + S_{\text{interests}} + S_{\text{category}} + S_{\text{goal/domains}} + S_{\text{completeness}}\right)\right)$$

Where:
1. **Skills Match (`40%`):** $(\text{Matched Skills} / \text{Total User Skills}) \times 40$. Uses boundary-safe `matchesPhrase()` so short tokens (`C`, `Java`, `React`) do not falsely match `C++`, `JavaScript`, or `Reactive`.
2. **Interests Match (`25%`):** $(\text{Matched Interests} / \text{Total User Interests}) \times 25$.
3. **Category Suitability (`15%`):** Matches `Internship` to upperclassmen (`3rd Year`, `4th Year`, `PG / Masters`), `Scholarship` to early years (`1st Year`, `2nd Year`), `Hackathon`/`Competition` to developer interests, and `Fellowship` to research/cloud/AI interests.
4. **Career Goal & Preferred Domains (`10%`):** `5%` for career goal match + up to `5%` scaled by matched preferred domains.
5. **Profile Completeness (`10%`):** Scaled by completion across 6 fields (`branch`, `year`, `skills`, `interests`, `careerGoal`, `preferredDomains`).

Recommendation strength tiers map scores to `"Excellent Match"` ($\ge 90$), `"Strong Match"` ($\ge 75$), `"Moderate Match"` ($\ge 50$), and `"Weak Match"` ($< 50$).

### 4.4 Frontend Architecture & User Workflows
- **Authentication (`contexts/AuthProvider.tsx`, `lib/firebase/auth.ts`):** Supports Email/Password and Google OAuth, exposing `user` and `loading` state globally with `ProtectedRoute` and `GuestRoute` wrappers.
- **Personalized Home Feed (`components/opportunities/PersonalizedFeed.tsx`):** Computes match scores once via `useMemo`, sorts opportunities, and displays up to 6 cards per horizontal row across 8 curated carousels. Unauthenticated visitors see locked/blurred previews on personalized rows alongside public category carousels.
- **Opportunities Explorer (`components/opportunities/OpportunitiesExplorer.tsx`):** Uses `getOpportunitiesPaginated()` (`limit(21)` with `startAfter` cursor array) to render 20 cards per page, syncing filters (`q`, `categories`, `sources`, `deadline`, `active`, `match`, `sort`) with URL query parameters.
- **Opportunity Detail (`components/opportunities/OpportunityDetailClient.tsx`):** Loads a single document (`getOpportunityById`), increments view count once per browser session (`sessionStorage` guard + atomic `increment(1)`), displays a 5-part match score breakdown, and fetches up to 10 category-matched candidates (`getSimilarOpportunities`) to rank the top 5 similar opportunities.
- **Dashboard (`components/auth/DashboardContent.tsx`):** Displays summary counters, bookmarked opportunities, top 3 AI recommendations, and an interactive Application Tracker board grouped by `Saved`, `Applied`, `Interview`, `Offer`, and `Rejected`.
- **Admin Dashboard (`app/admin/page.tsx`):** Protected by both `ProtectedRoute` and an email allowlist (`ADMIN_EMAILS`). Features manual opportunity creation, mock seeding (`lib/mock-opportunities.ts`), live Devfolio syncing via Next.js route `/api/proxy-devfolio`, data health/completeness reporting, duplicate hash auditing, and bulk soft-archiving of expired opportunities.
- **Visual Polish (`components/opportunities/MotionComponents.tsx`, `app/globals.css`):** GPU-accelerated Framer Motion animations (`AnimatedCounter`, `AnimatedMatchScore`, `ScrollReveal`, `FloatingBlob`, card hover lift) and CSS `.shimmer-sweep` skeletons, all honoring `prefers-reduced-motion`.

---

## 5. Performance & Firestore Read Optimization

During development, read auditing identified excessive Firestore reads caused by unpaginated `getDocs` calls and missing composite index errors triggering full-collection fallbacks. The following architectural optimizations were implemented:
1. **True Cursor Pagination:** `OpportunitiesExplorer` uses `getOpportunitiesPaginated()` with `limit(21)` and `startAfter(lastDoc)` — reducing Explorer page loads from ~800+ reads down to **$\le 21$ reads per page** with the full-collection fallback removed.
2. **Targeted Similarity Query:** `getSimilarOpportunities()` queries `where("category", "==", opp.category)` with `limit(10)` — reducing Detail Page reads from 801 down to **$\le 11$ reads**.
3. **In-Memory TTL Cache & Request Deduplication:** `getOpportunities()` caches full dataset reads for 5 minutes and deduplicates concurrent in-flight promises (`inflightOpportunitiesPromise`), preventing parallel Dashboard widgets or Admin metric functions from triggering redundant scans within the same SPA session.
4. **Decoupled User Event Listeners:** Updating a bookmark (`bookmark-updated`) or tracker status (`tracker-updated`) in `PersonalizedFeed` and `ApplicationTrackerBoard` refreshes only the user's `saved_opportunities` or `applications` subcollection.
   - *Current Architectural Note:* `PersonalizedFeed` (homepage) and initial cold mounts of `DashboardContent` widgets intentionally call `getOpportunities()` to score or filter across the full catalog. Additionally, `SavedOpportunitiesSection` (`syncBookmarks`) still invokes `getOpportunities()` on `bookmark-updated` (served from cache when warm), and development telemetry logging (`executionCounters`) remains active in `lib/firestore.ts`.

---

## 6. Verification & Empirical Results

### 6.1 Live Crawler Ingestion Verification
Executed `DRY_RUN=false npm start` from `crawler/` against live Firestore (`career-radar-ai`):
- **Devfolio:** 20 fetched | 6 inserted | 0 updated | 14 skipped
- **Unstop:** 150 fetched | 138 inserted | 0 updated | 12 skipped
- **HackerEarth:** 0 fetched | 0 inserted | 0 updated | 0 skipped *(live run without CLIST keys and Kontests unavailable; production mock guard prevented DB pollution)*
- **Internshala:** 642 fetched | 205 inserted | 0 updated | 437 skipped
- **Total Run Output:** **812 fetched | 349 inserted | 0 updated | 463 deduplicated/skipped** (Database holds 800+ active opportunities).

### 6.2 Build & Static Analysis Verification
Verified in `frontend/`:
- **ESLint (`npm run lint`):** Passed with **0 errors and 0 warnings**.
- **Production Build (`npm run build`):** Next.js 16.2.7 (Turbopack) compiled and type-checked all 11 static and dynamic routes cleanly with **0 TypeScript errors**.

---

## 7. Current Limitations & Future Scope (Roadmap)

### Current Limitations
1. **Personalized Feed Read Volume:** Computing AI match scores across the entire catalog on `/` requires loading the active opportunities collection into the client (`getOpportunities()`), which increases Firestore reads on cold homepage visits as the catalog scales beyond ~1,000 documents.
2. **HackerEarth Live Dependency:** Without `CLIST_USERNAME` and `CLIST_API_KEY` environment secrets configured, HackerEarth relies on the public Kontests API, which can be intermittently unavailable.
3. **Client-Side Search & Score Sorting in Explorer:** Because Firestore does not natively support full-text substring search or dynamic user-specific match score sorting, Explorer search (`searchQuery`) and `Highest Match Score` sorting apply to the currently paginated 20-item slice.

### Future Scope (CareerRadar 2.0)
1. **Server-Side Match Scoring / Pre-Indexed Search:** Move matching and full-text search to a lightweight backend service (e.g., Algolia/Typesense or Next.js Server Actions / Cloud Functions) so `/` and `/opportunities` perform sub-20-read queries regardless of database size.
2. **LLM Resume Parser:** Allow students to upload PDF resumes and automatically populate `skills`, `interests`, `branch`, and `careerGoal` using Gemini.
3. **Deadline Reminder Notifications:** Automated email or push alerts (48h / 24h before expiration) for bookmarked opportunities.
4. **AI Application Copilot:** Generate tailored hackathon pitches, SOP outlines, or cover letters from opportunity descriptions + student profiles.
5. **Teammate Matching:** Match students with complementary skills on hackathon opportunity pages.

---

## 8. Conclusion

**CareerRadarAI** successfully delivers an end-to-end, production-ready MVP uniting automated multi-platform opportunity ingestion, cryptographic deduplication, explainable AI-based matching, real Firestore cursor pagination, and personal application pipeline tracking. Built on Next.js 16 and Firebase, the system demonstrates clean separation of concerns across data acquisition, cloud indexing, client-side recommendation scoring, and modern responsive UI design.
