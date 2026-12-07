import {
  doc,
  documentId,
  getDoc,
  setDoc,
  collection,
  getDocs,
  deleteDoc,
  addDoc,
  query,
  orderBy,
  serverTimestamp,
  where,
  limit,
  startAfter,
  type DocumentData,
  type DocumentSnapshot,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import type { Opportunity } from "@/types/opportunity";
import { getFirebaseDb } from "@/lib/firebase/config";
import type { UserProfile } from "@/types/profile";

export type { DocumentSnapshot };

export const FIRESTORE_IN_QUERY_LIMIT = 30;

const IS_DEV = process.env.NODE_ENV === "development";

function auditLog(...args: unknown[]): void {
  if (IS_DEV) {
    console.log(...args);
  }
}

// Global execution counters for development read audit debugging
export const executionCounters = {
  getOpportunities: 0,
  getOpportunitiesByIds: 0,
  getOpportunitiesPaginated: 0,
  getOpportunitiesPaginatedFallbacks: 0,
  getSimilarOpportunities: 0,
  getOpportunityById: 0,
  getSavedOpportunities: 0,
  getApplications: 0,
  getProfile: 0,
  totalFirestoreDocsRead: 0,
};

if (IS_DEV && typeof window !== "undefined") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).__FIRESTORE_AUDIT__ = executionCounters;
}

function mapDocToOpportunity(
  d: QueryDocumentSnapshot<DocumentData> | DocumentSnapshot<DocumentData>
): Opportunity {
  const data = d.data() || {};
  return {
    id: d.id,
    title: data.title ?? "",
    category: data.category ?? "Internship",
    organizer: data.organizer ?? "",
    deadline: data.deadline ?? "",
    description: data.description ?? "",
    applyUrl: data.applyUrl ?? data.url ?? "",
    url: data.url,
    source: data.source,
    externalId: data.externalId,
    updatedAt: data.updatedAt,
    isActive: data.isActive,
    tags: data.tags,
    hash: data.hash,
    createdAt: data.createdAt,
    views: data.views,
    isDeadlineEstimated: data.isDeadlineEstimated,
  };
}

// In-Memory Cache & In-Flight Promise for full opportunity dataset (e.g. Feed / AI Matching)
interface OpportunityCache {
  data: Opportunity[];
  timestamp: number;
}
let opportunityCache: OpportunityCache | null = null;
let inflightOpportunitiesPromise: Promise<Opportunity[]> | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function invalidateOpportunityCache(): void {
  opportunityCache = null;
  inflightOpportunitiesPromise = null;
}

/**
 * Fetch the profile document for a given user UID.
 * Returns null if the document does not exist yet.
 */
export async function getProfile(uid: string): Promise<UserProfile | null> {
  if (IS_DEV) {
    executionCounters.getProfile++;
    executionCounters.totalFirestoreDocsRead += 1;
    auditLog(`[Firestore Audit] getProfile() [DOC READ: 1] User: ${uid} (Total profile calls: ${executionCounters.getProfile})`);
  }
  
  const ref = doc(getFirebaseDb(), "users", uid);
  const snap = await getDoc(ref);

  if (!snap.exists()) return null;

  const data = snap.data();
  return {
    fullName:   data.fullName   ?? "",
    college:    data.college    ?? "",
    branch:     data.branch     ?? "",
    year:       data.year       ?? "",
    skills:     data.skills     ?? [],
    interests:  data.interests  ?? [],
    careerGoal: data.careerGoal ?? "",
    preferredDomains: data.preferredDomains ?? [],
    updatedAt:  data.updatedAt?.toDate?.() ?? undefined,
  };
}

/**
 * Create or merge the profile document for a given user UID.
 * merge: true ensures no existing fields are deleted on partial save.
 */
export async function saveProfile(
  uid: string,
  profile: Omit<UserProfile, "updatedAt">
): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", uid);
  await setDoc(
    ref,
    { ...profile, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

/**
 * Save an opportunity for a user.
 */
export async function saveOpportunity(uid: string, opportunityId: string): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", uid, "saved_opportunities", opportunityId);
  await setDoc(ref, { savedAt: serverTimestamp() });
}

/**
 * Unsave/remove a bookmarked opportunity for a user.
 */
export async function unsaveOpportunity(uid: string, opportunityId: string): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", uid, "saved_opportunities", opportunityId);
  await deleteDoc(ref);
}

/**
 * Fetch all saved opportunity IDs for a user.
 */
export async function getSavedOpportunities(uid: string): Promise<string[]> {
  const colRef = collection(getFirebaseDb(), "users", uid, "saved_opportunities");
  const snap = await getDocs(colRef);
  if (IS_DEV) {
    executionCounters.getSavedOpportunities++;
    executionCounters.totalFirestoreDocsRead += snap.docs.length;
    auditLog(`[Firestore Audit] getSavedOpportunities() [SUBCOLLECTION READ] Docs read: ${snap.docs.length} (Total calls: ${executionCounters.getSavedOpportunities})`);
  }
  return snap.docs.map((d) => d.id);
}

const getTimestampMs = (val: unknown): number => {
  if (!val) return 0;
  const tsObj = val as { toDate?: () => Date; seconds?: number };
  if (typeof tsObj.toDate === "function") return tsObj.toDate().getTime();
  if (typeof tsObj.seconds === "number") {
    return tsObj.seconds * 1000;
  }
  if (val instanceof Date) return val.getTime();
  if (typeof val === "string" || typeof val === "number") {
    return new Date(val).getTime() || 0;
  }
  return 0;
};

const inflightByIdsPromises = new Map<string, Promise<Opportunity[]>>();

/**
 * Fetch only the specified opportunities by document ID using chunked Firestore `in` queries.
 * - Handles empty arrays without querying Firestore.
 * - Deduplicates IDs while preserving the original requested order.
 * - Safely omits missing documents.
 */
export async function getOpportunitiesByIds(ids: string[]): Promise<Opportunity[]> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of ids) {
    const trimmed = typeof rawId === "string" ? rawId.trim() : "";
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      uniqueIds.push(trimmed);
    }
  }

  if (uniqueIds.length === 0) {
    return [];
  }

  const dedupKey = uniqueIds.join("\0");
  const existingPromise = inflightByIdsPromises.get(dedupKey);
  if (existingPromise) {
    if (IS_DEV) {
      auditLog(`[Firestore Audit] getOpportunitiesByIds() [IN-FLIGHT DEDUP: 0 extra reads] IDs: ${uniqueIds.length}`);
    }
    return existingPromise;
  }

  const fetchPromise = (async () => {
    try {
      const colRef = collection(getFirebaseDb(), "opportunities");
      const chunks: string[][] = [];
      for (let i = 0; i < uniqueIds.length; i += FIRESTORE_IN_QUERY_LIMIT) {
        chunks.push(uniqueIds.slice(i, i + FIRESTORE_IN_QUERY_LIMIT));
      }

      const snapshots = await Promise.all(
        chunks.map((chunk) => getDocs(query(colRef, where(documentId(), "in", chunk))))
      );

      const byId = new Map<string, Opportunity>();
      let docsRead = 0;
      for (const snap of snapshots) {
        docsRead += snap.docs.length;
        for (const d of snap.docs) {
          byId.set(d.id, mapDocToOpportunity(d));
        }
      }

      if (IS_DEV) {
        executionCounters.getOpportunitiesByIds++;
        executionCounters.totalFirestoreDocsRead += docsRead;
        auditLog(
          `[Firestore Audit] query=getOpportunitiesByIds requested=${uniqueIds.length} chunks=${chunks.length} docsReturned=${docsRead}`
        );
      }

      return uniqueIds
        .map((id) => byId.get(id))
        .filter((opp): opp is Opportunity => opp !== undefined);
    } finally {
      inflightByIdsPromises.delete(dedupKey);
    }
  })();

  inflightByIdsPromises.set(dedupKey, fetchPromise);
  return fetchPromise;
}

/**
 * Fetch all opportunities with in-memory TTL caching and inflight request deduplication.
 * Prevents multiple parallel components (e.g. on Dashboard) from downloading the DB multiple times.
 */
export async function getOpportunities(options?: { forceFresh?: boolean }): Promise<Opportunity[]> {
  if (IS_DEV) {
    executionCounters.getOpportunities++;
  }
  const now = Date.now();
  if (!options?.forceFresh && opportunityCache && now - opportunityCache.timestamp < CACHE_TTL_MS) {
    if (IS_DEV) {
      auditLog(`[Firestore Audit] getOpportunities() [CACHE HIT: 0 reads]. Cached items: ${opportunityCache.data.length} (Total calls: ${executionCounters.getOpportunities})`);
    }
    return opportunityCache.data;
  }

  if (inflightOpportunitiesPromise) {
    if (IS_DEV) {
      auditLog(`[Firestore Audit] getOpportunities() [IN-FLIGHT DEDUP: 0 extra reads]. Sharing promise with concurrent caller.`);
    }
    return inflightOpportunitiesPromise;
  }

  inflightOpportunitiesPromise = (async () => {
    try {
      if (IS_DEV) {
        auditLog(`[Firestore Audit] getOpportunities() [NETWORK READ: FULL COLLECTION SCAN] Fetching collection /opportunities from Firestore...`);
      }
      const colRef = collection(getFirebaseDb(), "opportunities");
      const snap = await getDocs(colRef);
      if (IS_DEV) {
        executionCounters.totalFirestoreDocsRead += snap.docs.length;
        auditLog(`[Firestore Audit] getOpportunities() [NETWORK READ COMPLETED] Docs read: ${snap.docs.length} (Cumulative total docs read: ${executionCounters.totalFirestoreDocsRead})`);
      }

      const opps: Opportunity[] = snap.docs.map(mapDocToOpportunity);

      opps.sort((a, b) => getTimestampMs(b.createdAt) - getTimestampMs(a.createdAt));
      opportunityCache = { data: opps, timestamp: Date.now() };
      return opps;
    } finally {
      inflightOpportunitiesPromise = null;
    }
  })();

  return inflightOpportunitiesPromise;
}

export interface PaginatedOpportunitiesResult {
  opportunities: Opportunity[];
  firstDoc: DocumentSnapshot | null;
  lastDoc: DocumentSnapshot | null;
  hasMore: boolean;
}

export interface PaginationParams {
  pageSize?: number;
  startAfterDoc?: DocumentSnapshot | null;
  categories?: string[];
  sources?: string[];
  showOnlyActive?: boolean;
  sortBy?: string;
}

/**
 * Real Firestore-side cursor pagination (limit: 20 per request).
 * Queries Firestore directly using limit and startAfter cursor.
 */
export async function getOpportunitiesPaginated(
  params: PaginationParams = {}
): Promise<PaginatedOpportunitiesResult> {
  if (IS_DEV) {
    executionCounters.getOpportunitiesPaginated++;
  }
  const pageSize = params.pageSize || 20;
  const colRef = collection(getFirebaseDb(), "opportunities");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const constraints: any[] = [];

  // Filter: Category
  if (params.categories && params.categories.length === 1) {
    constraints.push(where("category", "==", params.categories[0]));
  } else if (params.categories && params.categories.length > 1 && params.categories.length <= 10) {
    constraints.push(where("category", "in", params.categories));
  }

  // Filter: Source
  if (params.sources && params.sources.length === 1) {
    constraints.push(where("source", "==", params.sources[0]));
  } else if (params.sources && params.sources.length > 1 && params.sources.length <= 10) {
    constraints.push(where("source", "in", params.sources));
  }

  // Filter: Active status
  if (params.showOnlyActive) {
    constraints.push(where("isActive", "==", true));
  }

  // Sorting
  if (params.sortBy === "Deadline Soonest") {
    constraints.push(orderBy("deadline", "asc"));
  } else if (params.sortBy === "Deadline Latest") {
    constraints.push(orderBy("deadline", "desc"));
  } else {
    // Default / Latest Added
    constraints.push(orderBy("createdAt", "desc"));
  }

  // Pagination Cursor
  if (params.startAfterDoc) {
    constraints.push(startAfter(params.startAfterDoc));
  }

  // Limit: fetch pageSize + 1 to determine if next page exists
  constraints.push(limit(pageSize + 1));

  try {
    const q = query(colRef, ...constraints);
    const snap = await getDocs(q);
    if (IS_DEV) {
      executionCounters.totalFirestoreDocsRead += snap.docs.length;
      auditLog(`[Firestore Audit] query=getOpportunitiesPaginated docsReturned=${snap.docs.length} fullCollectionFallback=false (Total paginated calls: ${executionCounters.getOpportunitiesPaginated})`);
    }

    const hasMore = snap.docs.length > pageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;

    const opportunities: Opportunity[] = pageDocs.map(mapDocToOpportunity);

    return {
      opportunities,
      firstDoc: pageDocs.length > 0 ? pageDocs[0] : null,
      lastDoc: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
    };
  } catch (err: unknown) {
    if (IS_DEV) {
      executionCounters.getOpportunitiesPaginatedFallbacks++;
      auditLog(`[Firestore Audit] query=getOpportunitiesPaginated ERROR: ${err instanceof Error ? err.message : String(err)} fullCollectionFallback=false`);
      auditLog(`[Firestore Audit] [COMPOSITE INDEX REQUIRED] If this is an index error, create the index in Firebase Console.`);
    }
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`Paginated query failed: ${errorMsg}`);
    return {
      opportunities: [],
      firstDoc: null,
      lastDoc: null,
      hasMore: false,
    };
  }
}

/**
 * Create a new opportunity in Firestore.
 */
export async function createOpportunity(
  opportunity: Omit<Opportunity, "id">
): Promise<string> {
  const colRef = collection(getFirebaseDb(), "opportunities");
  const docRef = await addDoc(colRef, {
    ...opportunity,
    createdAt: serverTimestamp(),
  });
  return docRef.id;
}

export type ApplicationStatus = "applied" | "interview" | "offer" | "rejected";

export interface Application {
  opportunityId: string;
  status: ApplicationStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

/**
 * Fetch all applications for a user.
 */
export async function getApplications(uid: string): Promise<Application[]> {
  const colRef = collection(getFirebaseDb(), "users", uid, "applications");
  const snap = await getDocs(colRef);
  if (IS_DEV) {
    executionCounters.getApplications++;
    executionCounters.totalFirestoreDocsRead += snap.docs.length;
    auditLog(`[Firestore Audit] getApplications() [SUBCOLLECTION READ] Docs read: ${snap.docs.length} (Total calls: ${executionCounters.getApplications})`);
  }
  return snap.docs.map((d) => {
    const data = d.data();
    return {
      opportunityId: d.id,
      status: data.status,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
    };
  });
}

/**
 * Set/update application status.
 */
export async function setApplicationStatus(
  uid: string,
  opportunityId: string,
  status: ApplicationStatus
): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", uid, "applications", opportunityId);
  const snap = await getDoc(ref);
  const now = serverTimestamp();

  if (snap.exists()) {
    await setDoc(ref, { status, updatedAt: now }, { merge: true });
  } else {
    await setDoc(ref, { opportunityId, status, createdAt: now, updatedAt: now });
  }
}

/**
 * Remove an application from tracker.
 */
export async function removeApplication(uid: string, opportunityId: string): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", uid, "applications", opportunityId);
  await deleteDoc(ref);
}

/**
 * Check if a fingerprint hash already exists in Firestore.
 * Used for cross-source deduplication on the client.
 */
export async function isDuplicateHash(hash: string): Promise<boolean> {
  const colRef = collection(getFirebaseDb(), "opportunities");
  const q = query(colRef, where("hash", "==", hash));
  const snap = await getDocs(q);
  return !snap.empty;
}

/**
 * Upserts a normalized opportunity into the opportunities collection.
 * Uses source_externalId as document ID. Preserves createdAt.
 */
export async function upsertOpportunity(opportunity: Opportunity): Promise<"inserted" | "updated"> {
  const ref = doc(getFirebaseDb(), "opportunities", opportunity.id);
  const snap = await getDoc(ref);
  const now = serverTimestamp();

  if (snap.exists()) {
    // Exclude createdAt and id from update
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { createdAt: _createdAt, id: _id, ...updateData } = opportunity;
    await setDoc(ref, { ...updateData, updatedAt: now }, { merge: true });
    return "updated";
  } else {
    await setDoc(ref, { ...opportunity, createdAt: now, updatedAt: now });
    return "inserted";
  }
}

/**
 * Soft archives opportunities whose deadline is in the past.
 * Sets isActive to false. Returns count of archived documents.
 */
export async function archiveExpiredOpportunities(): Promise<number> {
  const opportunities = await getOpportunities();
  const todayStr = new Date().toISOString().split("T")[0];
  
  const expiredActive = opportunities.filter(
    (opp) => opp.deadline < todayStr && opp.isActive !== false
  );
  
  let count = 0;
  for (const opp of expiredActive) {
    const ref = doc(getFirebaseDb(), "opportunities", opp.id);
    await setDoc(ref, { isActive: false }, { merge: true });
    count++;
  }
  return count;
}

export interface OpportunityStats {
  total: number;
  active: number;
  expired: number;
  bySource: Record<string, number>;
  byCategory: Record<string, number>;
}

/**
 * Calculates overall counts, status counts, source distribution, and category distribution.
 * Accepts an optional pre-fetched opportunities array to avoid redundant full-collection reads.
 */
export async function getOpportunityStats(providedOpportunities?: Opportunity[]): Promise<OpportunityStats> {
  const opportunities = providedOpportunities || await getOpportunities();
  const todayStr = new Date().toISOString().split("T")[0];
  
  const stats: OpportunityStats = {
    total: opportunities.length,
    active: 0,
    expired: 0,
    bySource: {},
    byCategory: {},
  };
  
  opportunities.forEach((opp) => {
    const isExpired = opp.deadline < todayStr || opp.isActive === false;
    if (isExpired) {
      stats.expired++;
    } else {
      stats.active++;
    }
    
    const source = opp.source || "manual";
    stats.bySource[source] = (stats.bySource[source] || 0) + 1;
    
    stats.byCategory[opp.category] = (stats.byCategory[opp.category] || 0) + 1;
  });
  
  return stats;
}

export interface DataQualityMetrics {
  missingTitle: number;
  missingDescription: number;
  missingDeadline: number;
  missingOrganizer: number;
  missingUrl: number;
  completenessPercentage: number;
}

/**
 * Checks for missing critical opportunity fields and computes database completeness metric.
 * Accepts an optional pre-fetched opportunities array to avoid redundant full-collection reads.
 */
export async function getDataQualityMetrics(providedOpportunities?: Opportunity[]): Promise<DataQualityMetrics> {
  const opportunities = providedOpportunities || await getOpportunities();
  const metrics: DataQualityMetrics = {
    missingTitle: 0,
    missingDescription: 0,
    missingDeadline: 0,
    missingOrganizer: 0,
    missingUrl: 0,
    completenessPercentage: 100,
  };
  
  if (opportunities.length === 0) return metrics;
  
  const totalFields = opportunities.length * 5;
  let populatedFields = 0;
  
  opportunities.forEach((opp) => {
    const hasTitle = opp.title && opp.title.trim() !== "" && opp.title !== "N/A";
    const hasDesc = opp.description && opp.description.trim() !== "";
    const hasDeadline = opp.deadline && opp.deadline.trim() !== "";
    const hasOrganizer = opp.organizer && opp.organizer.trim() !== "" && opp.organizer !== "Devfolio Event" && opp.organizer !== "Unstop Event";
    const hasUrl = opp.applyUrl && opp.applyUrl.trim() !== "";
    
    if (hasTitle) populatedFields++; else metrics.missingTitle++;
    if (hasDesc) populatedFields++; else metrics.missingDescription++;
    if (hasDeadline) populatedFields++; else metrics.missingDeadline++;
    if (hasOrganizer) populatedFields++; else metrics.missingOrganizer++;
    if (hasUrl) populatedFields++; else metrics.missingUrl++;
  });
  
  metrics.completenessPercentage = Math.round((populatedFields / totalFields) * 100);
  return metrics;
}

export interface DuplicateReport {
  totalUniqueHashes: number;
  duplicateHashesCount: number;
  duplicateRecordsCount: number;
  duplicateGroups: Array<{
    hash: string;
    opportunities: Opportunity[];
  }>;
}

/**
 * Scans the database using fingerprint hashes to identify and group duplicate opportunity listings.
 * Accepts an optional pre-fetched opportunities array to avoid redundant full-collection reads.
 */
export async function getDuplicateReport(providedOpportunities?: Opportunity[]): Promise<DuplicateReport> {
  const opportunities = providedOpportunities || await getOpportunities();
  const hashGroups: Record<string, Opportunity[]> = {};
  
  opportunities.forEach((opp) => {
    if (opp.hash && opp.hash.trim() !== "") {
      if (!hashGroups[opp.hash]) {
        hashGroups[opp.hash] = [];
      }
      hashGroups[opp.hash].push(opp);
    }
  });
  
  const report: DuplicateReport = {
    totalUniqueHashes: Object.keys(hashGroups).length,
    duplicateHashesCount: 0,
    duplicateRecordsCount: 0,
    duplicateGroups: [],
  };
  
  Object.entries(hashGroups).forEach(([hash, group]) => {
    if (group.length > 1) {
      report.duplicateHashesCount++;
      report.duplicateRecordsCount += group.length;
      report.duplicateGroups.push({
        hash,
        opportunities: group,
      });
    }
  });
  
  return report;
}

/**
 * Fetch a single opportunity by ID.
 */
export async function getOpportunityById(id: string): Promise<Opportunity | null> {
  if (IS_DEV) {
    executionCounters.getOpportunityById++;
    executionCounters.totalFirestoreDocsRead += 1;
    auditLog(`[Firestore Audit] getOpportunityById() [DOC READ: 1] ID: ${id} (Total calls: ${executionCounters.getOpportunityById})`);
  }

  const ref = doc(getFirebaseDb(), "opportunities", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return mapDocToOpportunity(snap);
}

/**
 * Atomically increment views for an opportunity via the server-side Route Handler.
 * Direct client-side updates to `/opportunities/{id}` are blocked by Firestore rules.
 */
export async function incrementOpportunityViews(id: string): Promise<void> {
  const trimmedId = id.trim();
  if (!trimmedId || typeof window === "undefined") {
    return;
  }

  try {
    const response = await fetch(
      `/api/opportunities/${encodeURIComponent(trimmedId)}/view`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: "{}",
        keepalive: true,
      }
    );

    if (!response.ok && response.status !== 429 && response.status !== 503) {
      console.warn(
        `View increment returned status ${response.status} for opportunity "${trimmedId}".`
      );
    }
  } catch (err) {
    console.error("Failed to increment views:", err);
  }
}

/**
 * Returns up to 5 opportunities ranked by similarity to the current opportunity.
 * Targeted category query: reads at most 10 documents instead of the whole collection.
 */
export async function getSimilarOpportunities(opportunity: Opportunity): Promise<Opportunity[]> {
  if (IS_DEV) {
    executionCounters.getSimilarOpportunities++;
  }
  try {
    if (IS_DEV) {
      auditLog(`[Firestore Audit] getSimilarOpportunities() [TARGETED CATEGORY QUERY: limit 10] Category: ${opportunity.category} (Total calls: ${executionCounters.getSimilarOpportunities})`);
    }
    const colRef = collection(getFirebaseDb(), "opportunities");
    const q = query(
      colRef,
      where("category", "==", opportunity.category),
      limit(10)
    );
    const snap = await getDocs(q);
    if (IS_DEV) {
      executionCounters.totalFirestoreDocsRead += snap.docs.length;
      auditLog(`[Firestore Audit] getSimilarOpportunities() [SUCCESS: ${snap.docs.length} READS]`);
    }
    const candidates = snap.docs
      .map(mapDocToOpportunity)
      .filter((o) => o.id !== opportunity.id);

    const tagsA = opportunity.tags || [];
    const scored = candidates.map((o) => {
      let score = 0;
      if (o.category === opportunity.category) {
        score += 10;
      }
      
      const tagsB = o.tags || [];
      const overlap = tagsA.filter((t) => tagsB.includes(t)).length;
      score += overlap * 3;
      
      if (o.source && opportunity.source && o.source.toLowerCase() === opportunity.source.toLowerCase()) {
        score += 2;
      }
      
      if (o.organizer && opportunity.organizer && o.organizer.toLowerCase().trim() === opportunity.organizer.toLowerCase().trim()) {
        score += 5;
      }
      
      return { opp: o, score };
    });
    
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 5).map((x) => x.opp);
  } catch (err) {
    console.error("Failed to fetch similar opportunities:", err);
    return [];
  }
}

