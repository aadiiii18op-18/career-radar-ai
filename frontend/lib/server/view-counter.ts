import { FieldValue } from "firebase-admin/firestore";
import {
  FirebaseAdminConfigError,
  getAdminFirestore,
} from "@/lib/firebase/admin";

const OPPORTUNITY_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_BURST_PER_IP = 30;
const MAX_CACHE_ENTRIES = 5_000;

const pairCooldownMap = new Map<string, number>();
const ipBurstMap = new Map<string, { count: number; resetAt: number }>();

export interface ViewIncrementResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

/**
 * Validates opportunity document IDs to prevent path traversal,
 * Firestore reserved doc names, or malformed identifiers.
 */
export function validateOpportunityId(rawId: unknown): string | null {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    trimmed.startsWith("__") ||
    !OPPORTUNITY_ID_REGEX.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function pruneExpiredRateLimits(now: number): void {
  if (pairCooldownMap.size >= MAX_CACHE_ENTRIES) {
    for (const [key, expiresAt] of pairCooldownMap) {
      if (expiresAt <= now) {
        pairCooldownMap.delete(key);
      }
    }
    if (pairCooldownMap.size >= MAX_CACHE_ENTRIES) {
      pairCooldownMap.clear();
    }
  }

  if (ipBurstMap.size >= MAX_CACHE_ENTRIES) {
    for (const [ip, entry] of ipBurstMap) {
      if (entry.resetAt <= now) {
        ipBurstMap.delete(ip);
      }
    }
    if (ipBurstMap.size >= MAX_CACHE_ENTRIES) {
      ipBurstMap.clear();
    }
  }
}

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const firstHop = forwarded.split(",")[0]?.trim();
    if (firstHop) return firstHop;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "local";
}

function checkRateLimit(clientIp: string, opportunityId: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  pruneExpiredRateLimits(now);

  const burstEntry = ipBurstMap.get(clientIp);
  if (burstEntry && burstEntry.resetAt > now) {
    if (burstEntry.count >= MAX_BURST_PER_IP) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((burstEntry.resetAt - now) / 1000)),
      };
    }
  } else {
    ipBurstMap.set(clientIp, { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS });
  }

  const pairKey = `${clientIp}:${opportunityId}`;
  const cooldownUntil = pairCooldownMap.get(pairKey);
  if (cooldownUntil && cooldownUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((cooldownUntil - now) / 1000)),
    };
  }

  pairCooldownMap.set(pairKey, now + RATE_LIMIT_WINDOW_MS);
  const currentBurst = ipBurstMap.get(clientIp);
  if (currentBurst) {
    currentBurst.count += 1;
  }

  return { allowed: true };
}

/**
 * Resets in-memory view counter rate-limit state for unit/integration tests only.
 */
export function resetViewCounterRateLimitForTests(): void {
  pairCooldownMap.clear();
  ipBurstMap.clear();
}

/**
 * Executes validated, server-only atomic view count increment for an opportunity.
 * Only touches `views` via `FieldValue.increment(1)` and rejects arbitrary field writes.
 */
export async function handleOpportunityViewIncrement(params: {
  rawId: string;
  headers: Headers;
  rawBody: string;
}): Promise<ViewIncrementResult> {
  // 1. Cross-origin guard when Origin header is present
  const origin = params.headers.get("origin");
  if (origin) {
    const requestHost =
      params.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      params.headers.get("host")?.trim();
    try {
      const originHost = new URL(origin).host;
      if (requestHost && originHost !== requestHost) {
        return {
          status: 403,
          body: { error: "Cross-origin requests are not allowed." },
        };
      }
    } catch {
      return {
        status: 400,
        body: { error: "Malformed Origin header." },
      };
    }
  }

  // 2. Reject arbitrary payload fields (endpoint accepts empty body or {})
  if (params.rawBody.length > 1024) {
    return {
      status: 413,
      body: { error: "Request payload too large." },
    };
  }
  const trimmedBody = params.rawBody.trim();
  if (trimmedBody.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmedBody);
    } catch {
      return {
        status: 400,
        body: { error: "Invalid JSON payload." },
      };
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length > 0
    ) {
      return {
        status: 400,
        body: { error: "Arbitrary payload fields are not accepted by this endpoint." },
      };
    }
  }

  // 3. Validate opportunity ID format strictly
  const opportunityId = validateOpportunityId(params.rawId);
  if (!opportunityId) {
    return {
      status: 400,
      body: { error: "Invalid opportunity ID." },
    };
  }

  // 4. Obtain server-only Admin Firestore instance BEFORE consuming cooldown on 503
  let db;
  try {
    db = await getAdminFirestore();
  } catch (err: unknown) {
    if (err instanceof FirebaseAdminConfigError) {
      const status = err.code === "EMULATOR_UNAVAILABLE" || err.code === "ADMIN_NOT_CONFIGURED" ? 503 : 403;
      return {
        status,
        body: { error: err.message, code: err.code },
      };
    }
    return {
      status: 500,
      body: { error: "Failed to initialize Firestore Admin client." },
    };
  }

  // 5. Rate-limit repeated increments from the same IP + opportunity pair
  const clientIp = extractClientIp(params.headers);
  const rateLimit = checkRateLimit(clientIp, opportunityId);
  if (!rateLimit.allowed) {
    return {
      status: 429,
      body: { error: "Too many view increment requests. Please try again later." },
      headers: {
        "Retry-After": String(rateLimit.retryAfterSec ?? 60),
      },
    };
  }

  // 6. Atomically verify existence and increment ONLY `views`
  try {
    const docRef = db.collection("opportunities").doc(opportunityId);
    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) {
        return { found: false as const };
      }
      const existingViews = snap.data()?.views;
      const nextViews = (typeof existingViews === "number" ? existingViews : 0) + 1;
      tx.update(docRef, { views: FieldValue.increment(1) });
      return { found: true as const, views: nextViews };
    });

    if (!txResult.found) {
      return {
        status: 404,
        body: { error: "Opportunity not found." },
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        id: opportunityId,
        views: txResult.views,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to increment opportunity views.";
    console.error("[View Counter API] Error updating views:", message);
    return {
      status: 500,
      body: { error: "Failed to increment opportunity views." },
    };
  }
}
