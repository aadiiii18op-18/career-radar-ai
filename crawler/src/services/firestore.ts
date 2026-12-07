import * as admin from "firebase-admin";
import * as fs from "fs";
import * as path from "path";
import type { Opportunity } from "../types/opportunity";

let db: admin.firestore.Firestore | null = null;
let verifiedEmulatorTarget: string | null = null;

const ALLOWED_EMULATOR_HOSTS = new Set(["127.0.0.1", "localhost"]);

export type FirestoreTargetConfig =
  | { mode: "emulator"; host: string; port: number; target: string }
  | { mode: "production" };

/**
 * Validates whether the current process is authorized to access Firestore,
 * enforcing strict emulator validation or explicit production write opt-in.
 * GitHub Actions alone does NOT authorize production writes.
 */
export function assertFirestoreAuthorized(
  operation = "firestore access"
): FirestoreTargetConfig {
  const rawEmulatorEnv = process.env.FIRESTORE_EMULATOR_HOST;

  if (rawEmulatorEnv !== undefined) {
    const trimmed = rawEmulatorEnv.trim();
    if (!trimmed) {
      throw new Error(
        `[Crawler Safety Guard] FIRESTORE_EMULATOR_HOST is set but empty during ${operation}. Provide "<host>:<port>" (e.g. "127.0.0.1:8080") or unset it.`
      );
    }

    const parts = trimmed.split(":");
    if (parts.length !== 2) {
      throw new Error(
        `[Crawler Safety Guard] Invalid FIRESTORE_EMULATOR_HOST "${trimmed}" during ${operation}. Expected "<host>:<port>" with host "127.0.0.1" or "localhost".`
      );
    }

    const [host, portStr] = parts;
    if (!ALLOWED_EMULATOR_HOSTS.has(host)) {
      throw new Error(
        `[Crawler Safety Guard] Invalid emulator hostname "${host}" during ${operation}. Must be strictly "127.0.0.1" or "localhost".`
      );
    }

    if (!/^\d+$/.test(portStr)) {
      throw new Error(
        `[Crawler Safety Guard] Invalid emulator port "${portStr}" during ${operation}. Must be an integer between 1 and 65535.`
      );
    }

    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(
        `[Crawler Safety Guard] Invalid emulator port "${portStr}" during ${operation}. Must be between 1 and 65535.`
      );
    }

    return { mode: "emulator", host, port, target: `${host}:${port}` };
  }

  // Production target requires explicit opt-in regardless of CI/local environment.
  if (process.env.ALLOW_PROD_CRAWLER_WRITE !== "true") {
    throw new Error(
      `[Crawler Safety Guard] Blocked ${operation} against production Firestore. Production writes require ALLOW_PROD_CRAWLER_WRITE=true, or set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 for local emulator testing.`
    );
  }

  return { mode: "production" };
}

/**
 * Verifies the configured local Firestore Emulator is reachable before issuing reads/writes.
 * Fails immediately instead of waiting on gRPC retries or falling back to production.
 */
export async function verifyEmulatorReachable(
  host: string,
  port: number
): Promise<void> {
  const target = `${host}:${port}`;
  if (verifiedEmulatorTarget === target) {
    return;
  }

  try {
    const res = await fetch(`http://${target}/`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) {
      throw new Error(`Unexpected HTTP status ${res.status}`);
    }
    verifiedEmulatorTarget = target;
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `[Crawler Safety Guard] Firestore Emulator at ${target} is unavailable (${reason}). Refusing to fall back to production Firestore.`
    );
  }
}

/**
 * Resets cached module state for isolated automated tests only.
 */
export function resetFirestoreStateForTests(): void {
  db = null;
  verifiedEmulatorTarget = null;
}

/**
 * Initializes Firestore admin instance lazily with strict emulator/production isolation.
 */
export function initFirestore(): admin.firestore.Firestore {
  const targetConfig = assertFirestoreAuthorized("initFirestore");

  if (db) return db;

  if (admin.apps.length > 0) {
    db = admin.firestore();
    return db;
  }

  const projectIdEnv =
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "career-radar-ai";

  // Emulator mode: never load production service account credentials
  if (targetConfig.mode === "emulator") {
    admin.initializeApp({
      projectId: projectIdEnv,
    });
    console.log(
      `[Firestore Service] Initialized Admin SDK for local Firestore Emulator at ${targetConfig.target} (project: ${projectIdEnv}).`
    );
    db = admin.firestore();
    return db;
  }

  // Production mode (explicitly authorized via ALLOW_PROD_CRAWLER_WRITE=true)
  // 1. Check direct env variable JSON string
  const serviceAccountEnv = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountEnv) {
    let serviceAccount: admin.ServiceAccount;
    try {
      serviceAccount = JSON.parse(serviceAccountEnv) as admin.ServiceAccount;
    } catch {
      throw new Error(
        "[Firestore Service] Failed to parse FIREBASE_SERVICE_ACCOUNT JSON environment variable."
      );
    }

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
    console.log(
      "[Firestore Service] Initialized using FIREBASE_SERVICE_ACCOUNT environment variable."
    );
    db = admin.firestore();
    return db;
  }

  // 2. Check explicit GOOGLE_APPLICATION_CREDENTIALS or repository-local serviceAccountKey.json
  const candidateKeyPaths = [
    process.env.GOOGLE_APPLICATION_CREDENTIALS,
    path.join(__dirname, "../../serviceAccountKey.json"),
    path.join(__dirname, "../serviceAccountKey.json"),
    path.join(process.cwd(), "serviceAccountKey.json"),
  ].filter(Boolean) as string[];

  for (const keyPath of candidateKeyPaths) {
    if (fs.existsSync(keyPath)) {
      let serviceAccount: admin.ServiceAccount;
      try {
        serviceAccount = JSON.parse(
          fs.readFileSync(keyPath, "utf8")
        ) as admin.ServiceAccount;
      } catch {
        throw new Error(
          `[Firestore Service] Failed to parse service account JSON file (${path.basename(keyPath)}).`
        );
      }

      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
      console.log(
        `[Firestore Service] Initialized using local service account key file (${path.basename(keyPath)}).`
      );
      db = admin.firestore();
      return db;
    }
  }

  // 3. Fallback to Application Default Credentials / project ID
  admin.initializeApp({
    projectId: projectIdEnv,
  });
  console.log(
    "[Firestore Service] Initialized using project ID / ADC:",
    projectIdEnv
  );
  db = admin.firestore();
  return db;
}

async function getAuthorizedFirestoreDb(
  operation: string
): Promise<admin.firestore.Firestore> {
  const targetConfig = assertFirestoreAuthorized(operation);
  const firestoreDb = initFirestore();
  if (targetConfig.mode === "emulator") {
    await verifyEmulatorReachable(targetConfig.host, targetConfig.port);
  }
  return firestoreDb;
}

/**
 * Check if an opportunity fingerprint hash already exists in Firestore.
 * This is used for cross-source deduplication.
 */
export async function isDuplicateHash(hash: string): Promise<boolean> {
  const firestoreDb = await getAuthorizedFirestoreDb("isDuplicateHash");
  const snap = await firestoreDb
    .collection("opportunities")
    .where("hash", "==", hash)
    .limit(1)
    .get();

  return !snap.empty;
}

/**
 * Upserts a normalized opportunity into the opportunities collection.
 * Uses source_externalId as the document ID to guarantee idempotency.
 * Preserves the original createdAt timestamp if the document already exists.
 */
export async function upsertOpportunity(
  opportunity: Opportunity
): Promise<"inserted" | "updated" | "skipped"> {
  const firestoreDb = await getAuthorizedFirestoreDb("upsertOpportunity");
  const docRef = firestoreDb.collection("opportunities").doc(opportunity.id);
  const docSnap = await docRef.get();

  const now = admin.firestore.FieldValue.serverTimestamp();

  if (docSnap.exists) {
    const existing = docSnap.data();

    // Check if any key fields changed: deadline, description, tags, title, organizer, url, isDeadlineEstimated
    const deadlineChanged = existing?.deadline !== opportunity.deadline;
    const descriptionChanged = existing?.description !== opportunity.description;
    const titleChanged = existing?.title !== opportunity.title;
    const organizerChanged = existing?.organizer !== opportunity.organizer;
    const urlChanged = existing?.url !== opportunity.url;
    const isDeadlineEstimatedChanged =
      existing?.isDeadlineEstimated !== opportunity.isDeadlineEstimated;

    // Compare tags array
    const existingTags = Array.isArray(existing?.tags) ? existing.tags : [];
    const newTags = Array.isArray(opportunity.tags) ? opportunity.tags : [];
    const tagsChanged =
      existingTags.length !== newTags.length ||
      !newTags.every((t: string) => existingTags.includes(t));

    if (
      !deadlineChanged &&
      !descriptionChanged &&
      !titleChanged &&
      !organizerChanged &&
      !urlChanged &&
      !tagsChanged &&
      !isDeadlineEstimatedChanged
    ) {
      return "skipped";
    }

    // Update: only update mutable fields and set updatedAt (exclude createdAt & id)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { createdAt, id, ...updateData } = opportunity;
    await docRef.set(
      {
        ...updateData,
        updatedAt: now,
      },
      { merge: true }
    );
    console.log(
      `[Firestore Service] Updated opportunity: ${opportunity.id} (${opportunity.title})`
    );
    return "updated";
  } else {
    // Create: set both createdAt and updatedAt.
    await docRef.set({
      ...opportunity,
      createdAt: now,
      updatedAt: now,
    });
    console.log(
      `[Firestore Service] Created opportunity: ${opportunity.id} (${opportunity.title})`
    );
    return "inserted";
  }
}
