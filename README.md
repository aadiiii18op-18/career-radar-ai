# CareerRadarAI

**An AI-assisted career discovery, matching, and application tracking platform built for students and early-career developers.**

CareerRadarAI aggregates internships, hackathons, scholarships, fellowships, and competitions from multiple platforms into a unified dark-themed web application powered by **Next.js**, **Firebase**, **Framer Motion**, and an automated **TypeScript ingestion pipeline**.

---

## Table of Contents

1. [Purpose & Problem Statement](#purpose--problem-statement)
2. [Core Features](#core-features)
3. [System Architecture](#system-architecture)
4. [How the System Works](#how-the-system-works)
   - [1. Multi-Source Ingestion Crawler](#1-multi-source-ingestion-crawler)
   - [2. Firestore Data Model & Composite Indexes](#2-firestore-data-model--composite-indexes)
   - [3. AI Match Scoring Engine v2](#3-ai-match-scoring-engine-v2)
   - [4. Web Application & Routes](#4-web-application--routes)
   - [5. Automated Sync Pipeline (GitHub Actions)](#5-automated-sync-pipeline-github-actions)
5. [Tech Stack](#tech-stack)
6. [Repository Structure](#repository-structure)
7. [Getting Started (Local Setup)](#getting-started-local-setup)
8. [Deploying Firestore Indexes & Automation](#deploying-firestore-indexes--automation)

---

## Purpose & Problem Statement

Students frequently miss high-value internships, hackathons, fellowships, and competitions because listings are fragmented across separate portals (Internshala, Devfolio, Unstop, HackerEarth, etc.). Finding relevant roles requires repetitive manual filtering across dozens of tabs, while tracking submissions often falls back to ad-hoc spreadsheets.

**CareerRadarAI solves this with three pillars:**
- **Unified Aggregation:** Automated ingestion from multiple opportunity platforms with cross-source SHA-256 deduplication.
- **Personalized Ranking:** Deterministic client-side AI match scoring (`0–100%`) with human-readable match reasons tailored to each student's profile.
- **End-to-End Workflow:** Server-paginated exploration, bookmarking, detail views with similar opportunity suggestions, and a pipeline application tracker (`Saved` → `Applied` → `Interview` → `Offer` / `Rejected`).

---

## Core Features

- **Personalized Home Feed (`/`):**
  - **Authenticated View:** Displays greeting banner, profile completion prompt, animated stats counters (`Total Opportunities`, `Internships Available`, `Saved Opportunities`, `High Match Roles`), and 8 horizontal recommendation carousels (`Continue Your Applications`, `Saved For Later`, `Recommended For You`, `Best Match Opportunities`, `Internships For You`, `Hackathons & Competitions`, `New This Week`, `Recently Added`).
  - **Guest View:** Landing hero, preview carousels, and blurred/locked AI recommendation previews prompting sign-up.
- **Cursor-Paginated Explorer (`/opportunities`):**
  - Real Firestore cursor pagination (`limit(21)` + `startAfter` cursor for 20 cards/page + lookahead).
  - Multi-filter sidebar & mobile drawer: keyword search (debounced), categories (`Internship`, `Hackathon`, `Scholarship`, `Fellowship`, `Competition`), sources (`devfolio`, `unstop`, `hackerearth`, `internshala`, `manual`), active-only toggle, deadline window, minimum match score slider, and sorting (`Highest Match Score`, `Deadline Soonest`, `Deadline Latest`, `Latest Added`).
  - Full URL query parameter synchronization for shareable filtered views.
- **Opportunity Detail Page (`/opportunities/[id]`):**
  - Full description, deadline urgency indicator (with `(Est.)` badge for estimated deadlines), AI match score breakdown across all 5 scoring dimensions, bookmark & tracker controls, atomic view counter (`increment(1)` guarded by `sessionStorage`), and up to 5 **Similar Opportunities** ranked by category, tag overlap, source, and organizer.
- **Student Command Center (`/dashboard`) & Profile (`/profile`):**
  - Manage academic details (`fullName`, `college`, `branch`, `year`), skills, interests, career goal, and preferred domains via interactive tag chips.
  - View bookmarked opportunities, top AI recommendations, and an interactive Kanban-style Application Tracker board.
- **Admin & Data Quality Portal (`/admin`):**
  - Email-allowlisted admin interface for manual opportunity creation, one-click mock seeding, Devfolio proxy sync (`/api/proxy-devfolio`), source-wise data quality metrics, duplicate fingerprint hash audits, and soft-archival of expired listings (`isActive: false`).

---

## System Architecture

```mermaid
flowchart TB
    subgraph Sources["External Opportunity Sources"]
        DF["Devfolio REST API"]
        UN["Unstop Public API"]
        HE["HackerEarth (CLIST / Kontests API)"]
        IS["Internshala HTML Pages"]
    end

    subgraph Ingestion["Ingestion Layer (crawler/ + GitHub Actions)"]
        CRON["GitHub Actions Schedule (0 */12 * * *)"]
        FETCH["Parallel Fetchers (Axios + Cheerio)"]
        NORM["Normalizers & Deadline Estimators"]
        HASH["SHA-256 Fingerprint Deduplicator"]
        ADMIN_SDK["Firebase Admin SDK Upsert"]
    end

    subgraph Firebase["Firebase Cloud Backend"]
        AUTH["Firebase Authentication (Email/Password & Google OAuth)"]
        FS[("Cloud Firestore\n- opportunities\n- users/{uid}\n  - saved_opportunities\n  - applications")]
        IDX["Composite Indexes (firestore.indexes.json)"]
    end

    subgraph Frontend["Next.js 16 App Router Frontend (frontend/)"]
        FEED["PersonalizedFeed (/)"]
        EXP["OpportunitiesExplorer (/opportunities)"]
        DET["OpportunityDetailClient (/opportunities/[id])"]
        DASH["DashboardContent (/dashboard) & Profile (/profile)"]
        ADM["Admin Portal (/admin) + /api/proxy-devfolio"]
        AI["AI Match Engine v2 (lib/match-score.ts)"]
        LIB["Firestore Data Layer (lib/firestore.ts)"]
    end

    DF & UN & HE & IS --> FETCH
    CRON --> FETCH
    FETCH --> NORM --> HASH --> ADMIN_SDK --> FS
    IDX -.-> FS

    AUTH <--> Frontend
    FEED & EXP & DET & DASH & ADM --> LIB
    LIB <--> FS
    FEED & EXP & DET & DASH --> AI
```

---

## How the System Works

### 1. Multi-Source Ingestion Crawler

Located in [`crawler/`](crawler/), the ingestion orchestrator ([`crawler/src/index.ts`](crawler/src/index.ts)) fetches opportunities in parallel across four sources:

| Source | Mechanism | Category Mapping | Deadline Handling |
|---|---|---|---|
| **Devfolio** | `api.devfolio.co/api/hackathons` (`filter=application_open`, retry with exponential backoff) | `Hackathon` | Uses `reg_ends_at` / `ends_at` / `starts_at`; falls back to `+14 days` (`isDeadlineEstimated: true`) |
| **Unstop** | `unstop.com/api/public/opportunity/search-new` across `hackathons`, `competitions`, `internships` (up to 5 pages × 15 items) | `Hackathon`, `Competition`, `Internship` | Uses `end_regn_dt` / `end_date`; falls back to `+21 days` (`isDeadlineEstimated: true`) |
| **HackerEarth** | Prioritizes `clist.by/api/v1/contest/` when `CLIST_USERNAME` & `CLIST_API_KEY` exist; falls back to `kontests.net/api/v1/hackerearth`; static mocks only in `DRY_RUN` | `Hackathon` or `Competition` | Uses `end` / `end_time`; falls back to `+14 days` (`isDeadlineEstimated: true`) |
| **Internshala** | HTML scraping with `cheerio` across 5 tech categories (`web-development`, `software-development`, `machine-learning`, `data-science`, `ui-ux-design`, max 3 pages each) | `Internship` | Estimates `postingDate + 21 days` from relative posting labels (`isDeadlineEstimated: true`) |

**Deduplication & Idempotent Upsert:**
1. Every opportunity generates a SHA-256 fingerprint hash in [`crawler/src/normalizers/devfolio.ts`](crawler/src/normalizers/devfolio.ts):
   ```ts
   sha256(`${normalizedTitle}_${normalizedOrganizer}`)
   ```
2. Before inserting, [`isDuplicateHash()`](crawler/src/services/firestore.ts) queries Firestore (`where("hash", "==", hash).limit(1)`) to prevent cross-source duplicates.
3. [`upsertOpportunity()`](crawler/src/services/firestore.ts) uses deterministic document IDs (`{source}_{externalId}`), compares mutable fields (`title`, `organizer`, `description`, `deadline`, `url`, `tags`, `isDeadlineEstimated`), preserves original `createdAt`, and returns `"inserted"`, `"updated"`, or `"skipped"`.

---

### 2. Firestore Data Model & Composite Indexes

#### Collections

- **`opportunities/{oppId}`**
  ```ts
  {
    id: string;                  // e.g. "devfolio_...", "unstop_...", "internshala_..."
    title: string;
    category: "Internship" | "Hackathon" | "Scholarship" | "Fellowship" | "Competition";
    organizer: string;
    deadline: string;            // ISO date "YYYY-MM-DD"
    description: string;
    applyUrl: string;
    url?: string;
    source?: string;             // "devfolio" | "unstop" | "hackerearth" | "internshala" | "manual"
    externalId?: string;
    isActive?: boolean;
    isDeadlineEstimated?: boolean;
    tags?: string[];
    hash?: string;               // SHA-256 deduplication fingerprint
    views?: number;
    createdAt?: Timestamp;
    updatedAt?: Timestamp;
  }
  ```
- **`users/{uid}`**
  ```ts
  {
    fullName: string;
    college: string;
    branch: string;
    year: string;                // "1st Year" .. "4th Year" | "PG / Masters"
    skills: string[];
    interests: string[];
    careerGoal?: string;
    preferredDomains?: string[];
    updatedAt?: Timestamp;
  }
  ```
- **`users/{uid}/saved_opportunities/{opportunityId}`** → `{ savedAt: Timestamp }`
- **`users/{uid}/applications/{opportunityId}`** → `{ opportunityId: string, status: "applied" | "interview" | "offer" | "rejected", createdAt, updatedAt }`

#### Composite Indexes ([`firestore.indexes.json`](firestore.indexes.json))

To support Firestore-side cursor pagination (`getOpportunitiesPaginated`) with `where("isActive", "==", true)` alongside `category` / `source` filters and `orderBy` sorting (`createdAt desc`, `deadline asc`, `deadline desc`), 9 composite indexes are configured in [`firestore.indexes.json`](firestore.indexes.json) and linked via [`firebase.json`](firebase.json).

---

### 3. AI Match Scoring Engine v2

Implemented in [`frontend/lib/match-score.ts`](frontend/lib/match-score.ts), `calculateMatchScore(profile, opp)` computes a deterministic `0–100` compatibility score and human-readable reasons across 5 weighted dimensions:

| Dimension | Max Weight | Evaluation Logic |
|---|---|---|
| **Skills Match** | **40%** | Percentage of `profile.skills` found via boundary-safe [`matchesPhrase()`](frontend/lib/match-score.ts) in `title + description + tags + category` (prevents `"C"` matching `"C++"` or `"Java"` matching `"JavaScript"`). |
| **Interests Match** | **25%** | Percentage of `profile.interests` matched in opportunity text via `matchesPhrase()`. |
| **Category Alignment** | **15%** | Maps academic `year` and technical/research interests to `Internship`, `Hackathon`, `Competition`, `Scholarship`, or `Fellowship`. |
| **Career Goal & Domains** | **10%** | `5%` for `profile.careerGoal` match + up to `5%` scaled across matched `profile.preferredDomains`. |
| **Profile Completeness** | **10%** | Scaled from [`calculateProfileCompletion()`](frontend/lib/match-score.ts) across 6 match-critical profile fields (`branch`, `year`, `skills`, `interests`, `careerGoal`, `preferredDomains`). |

---

### 4. Web Application & Routes

| Route | Access | Key Components & Purpose |
|---|---|---|
| `/` | Public / Auth-aware | Landing Hero, Features, Stats, CTA (when logged out) + [`PersonalizedFeed`](frontend/components/opportunities/PersonalizedFeed.tsx) |
| `/opportunities` | Public | [`OpportunitiesExplorer`](frontend/components/opportunities/OpportunitiesExplorer.tsx) with server cursor pagination (`20/page`), filters, and URL sync |
| `/opportunities/[id]` | Public | [`OpportunityDetailClient`](frontend/components/opportunities/OpportunityDetailClient.tsx) with score breakdown, view counter, and targeted `limit(10)` similarity query |
| `/dashboard` | Protected | [`DashboardContent`](frontend/components/auth/DashboardContent.tsx) — saved cards, top AI matches, and Kanban Application Tracker |
| `/profile` | Protected | [`profile/page.tsx`](frontend/app/profile/page.tsx) — student profile editor with skill/interest/domain chips |
| `/admin` | Protected + Email Allowlist | [`admin/page.tsx`](frontend/app/admin/page.tsx) — manual entry, Devfolio sync, data quality & duplicate audit, expired archival |
| `/login`, `/signup` | Guest-only | Email/password & Google Sign-In authentication flows |
| `/api/proxy-devfolio` | Server Route Handler | Proxies `api.devfolio.co/api/hackathons?filter=application_open&page=1` for browser admin sync |

**Read-Optimization Behavior:**
- [`getOpportunitiesPaginated()`](frontend/lib/firestore.ts) executes direct Firestore cursor queries (`limit(pageSize + 1)`, `startAfter`) with **no full-collection fallback** on index errors.
- [`getSimilarOpportunities()`](frontend/lib/firestore.ts) fetches at most `10` candidates in the same category (`where("category", "==", opp.category), limit(10)`) and ranks top 5 client-side.
- [`getOpportunities()`](frontend/lib/firestore.ts) uses a 5-minute in-memory TTL cache + in-flight Promise deduplication (`inflightOpportunitiesPromise`) for components that evaluate the full dataset (`PersonalizedFeed`, `DashboardContent`, Admin quality audit).
- Bookmark (`bookmark-updated`) and tracker (`tracker-updated`) browser events in `PersonalizedFeed` and `ApplicationTrackerBoard` sync only the lightweight user subcollections rather than re-fetching opportunities. *(Note: `SavedOpportunitiesSection` in `DashboardContent.tsx` still calls `getOpportunities()` inside `syncBookmarks()`, relying on the 5-minute in-memory cache while mounted.)*

---

### 5. Automated Sync Pipeline (GitHub Actions)

Defined in [`.github/workflows/sync-opportunities.yml`](.github/workflows/sync-opportunities.yml):
- **Schedule:** Runs automatically every 12 hours (`cron: '0 */12 * * *'`).
- **Manual Trigger:** Supports `workflow_dispatch` from the GitHub Actions UI.
- **Execution:** Installs `crawler/` dependencies with `npm ci` and runs `npm start` with `DRY_RUN=false`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID=career-radar-ai`, and `FIREBASE_SERVICE_ACCOUNT` from GitHub Secrets.

---

## Tech Stack

| Layer | Technologies & Versions |
|---|---|
| **Frontend Framework** | Next.js `16.2.7` (App Router + Turbopack), React `19.2.4`, TypeScript `^5` |
| **Styling & Animation** | Tailwind CSS `^4` (`@tailwindcss/postcss`), Framer Motion `^12.40.0`, Geist & Geist Mono fonts |
| **Backend & Database** | Firebase `^12.14.0` (Auth + Cloud Firestore), Firebase Admin SDK `^12.0.0` |
| **Crawler & Scraping** | Node.js 20, `ts-node` `^10.9.2`, `axios` `^1.6.8`, `cheerio` `^1.2.0`, Node `crypto` |
| **Linting & Automation** | ESLint `^9` (`eslint-config-next` `16.2.7`), GitHub Actions |

---

## Repository Structure

```text
CareerRadarAI/
├── .github/workflows/
│   └── sync-opportunities.yml      # 12-hour automated ingestion workflow
├── crawler/
│   ├── src/
│   │   ├── fetchers/               # devfolio.ts, unstop.ts, hackerearth.ts, internshala.ts
│   │   ├── normalizers/            # devfolio.ts (hash/sanitize), hackerearth.ts
│   │   ├── services/firestore.ts   # Admin SDK init, hash check, idempotent upsert
│   │   ├── types/opportunity.ts
│   │   └── index.ts                # Parallel ingestion orchestrator
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── app/
│   │   ├── admin/page.tsx          # Admin ingestion & data quality dashboard
│   │   ├── api/proxy-devfolio/     # Server-side proxy for Devfolio API
│   │   ├── dashboard/page.tsx      # Protected user dashboard
│   │   ├── login/ & signup/        # Auth routes
│   │   ├── opportunities/
│   │   │   ├── page.tsx            # Paginated Explorer route
│   │   │   └── [id]/page.tsx       # Opportunity detail route
│   │   ├── profile/page.tsx        # Student profile editor
│   │   ├── globals.css             # Dark mesh theme & shimmer keyframes
│   │   ├── layout.tsx              # Root layout + AuthProvider
│   │   └── page.tsx                # Homepage (Guest landing / PersonalizedFeed)
│   ├── components/
│   │   ├── auth/                   # Auth forms, guards, DashboardContent
│   │   ├── landing/                # Header, Hero, Features, Stats, CTA, Footer
│   │   └── opportunities/          # PersonalizedFeed, Explorer, Card, Detail, Motion
│   ├── contexts/AuthProvider.tsx   # Firebase Auth listener context
│   ├── lib/
│   │   ├── firebase/               # config.ts, auth.ts
│   │   ├── firestore.ts            # Queries, pagination, caching, trackers, metrics
│   │   ├── match-score.ts          # AI Match Engine v2
│   │   ├── categories.ts           # Category filter constants & badge styles
│   │   └── format-date.ts          # Deadline formatting & urgency helpers
│   ├── types/                      # opportunity.ts, profile.ts
│   ├── .env.example
│   └── package.json
├── firebase.json                   # Firestore index config reference
├── firestore.indexes.json          # 9 composite indexes for paginated Explorer queries
└── README.md
```

---

## Getting Started (Local Setup)

### Prerequisites
- **Node.js 20+** and **npm**
- A **Firebase project** with Authentication (Email/Password & Google) and Cloud Firestore enabled.

### 1. Frontend Setup

```bash
cd frontend
npm install
cp .env.example .env.local
```

Populate `frontend/.env.local` with your Firebase Web SDK credentials:
```env
NEXT_PUBLIC_FIREBASE_API_KEY=...
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=...
NEXT_PUBLIC_FIREBASE_PROJECT_ID=career-radar-ai
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=...
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
NEXT_PUBLIC_FIREBASE_APP_ID=...
NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=...
```

Run development server, lint, or production build:
```bash
npm run dev      # http://localhost:3000
npm run lint     # ESLint validation
npm run build    # Production build + TypeScript check
```

### 2. Crawler Setup

```bash
cd crawler
npm install
```

Provide Firebase Admin credentials using **one** of these methods (never commit key files):
- Place `serviceAccountKey.json` inside `crawler/` (already ignored in `.gitignore`), **or**
- Set `GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json`, **or**
- Set `FIREBASE_SERVICE_ACCOUNT='<minified-service-account-json>'`.

Optional HackerEarth CLIST API credentials:
```bash
export CLIST_USERNAME="your_clist_username"
export CLIST_API_KEY="your_clist_api_key"
```

Run the crawler:
```bash
# Dry run (simulates normalization without writing to Firestore)
DRY_RUN=true npm start

# Live production write (Windows PowerShell)
$env:DRY_RUN="false"; npm start

# Live production write (Linux/macOS)
DRY_RUN=false npm start
```

---

## Deploying Firestore Indexes & Automation

1. **Deploy Composite Indexes** (requires Firebase CLI):
   ```bash
   firebase deploy --only firestore:indexes
   ```
2. **Enable Automated 12-Hour Sync:**
   - In your GitHub repository, go to **Settings → Secrets and variables → Actions**.
   - Add a repository secret named `FIREBASE_SERVICE_ACCOUNT` containing your Firebase Admin service account JSON.
   - Trigger **Sync Opportunities** manually from the **Actions** tab or wait for the scheduled `0 */12 * * *` run.
