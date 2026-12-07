import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

const ADMIN_APP_NAME = "careerradar-frontend-admin";
const ALLOWED_EMULATOR_HOSTS = new Set(["127.0.0.1", "localhost"]);

export type AdminConfigErrorCode =
  | "ADMIN_NOT_CONFIGURED"
  | "EMULATOR_UNAVAILABLE"
  | "SAFETY_GUARD";

export class FirebaseAdminConfigError extends Error {
  readonly code: AdminConfigErrorCode;

  constructor(code: AdminConfigErrorCode, message: string) {
    super(message);
    this.name = "FirebaseAdminConfigError";
    this.code = code;
  }
}

function getOrCreateAdminApp(): App | null {
  return getApps().find((existing) => existing.name === ADMIN_APP_NAME) ?? null;
}

function parseEmulatorHostAndPort(): { host: string; port: number; target: string } {
  const rawHostEnv = process.env.FIRESTORE_EMULATOR_HOST?.trim();
  if (rawHostEnv) {
    const parts = rawHostEnv.split(":");
    if (parts.length !== 2) {
      throw new FirebaseAdminConfigError(
        "SAFETY_GUARD",
        `[Firebase Admin Safety Guard] Invalid FIRESTORE_EMULATOR_HOST "${rawHostEnv}". Expected "<host>:<port>".`
      );
    }
    const [host, portStr] = parts;
    const port = Number(portStr);
    if (!ALLOWED_EMULATOR_HOSTS.has(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new FirebaseAdminConfigError(
        "SAFETY_GUARD",
        `[Firebase Admin Safety Guard] Invalid emulator target "${rawHostEnv}". Host must be localhost/127.0.0.1 with valid port.`
      );
    }
    return { host, port, target: `${host}:${port}` };
  }

  const host = (process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST || "127.0.0.1").trim();
  const portRaw = process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT || "8080";
  const port = Number(portRaw);
  if (!ALLOWED_EMULATOR_HOSTS.has(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new FirebaseAdminConfigError(
      "SAFETY_GUARD",
      `[Firebase Admin Safety Guard] Invalid emulator configuration "${host}:${portRaw}".`
    );
  }
  return { host, port, target: `${host}:${port}` };
}

async function verifyEmulatorReachable(host: string, port: number): Promise<void> {
  const target = `${host}:${port}`;
  try {
    const res = await fetch(`http://${target}/`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      throw new Error(`Unexpected status ${res.status}`);
    }
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new FirebaseAdminConfigError(
      "EMULATOR_UNAVAILABLE",
      `[Firebase Admin Safety Guard] Firestore Emulator at ${target} is unavailable (${reason}). Refusing production fallback.`
    );
  }
}

function parseServerCredential(): ReturnType<typeof cert> | null {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (serviceAccountJson) {
    let parsed: { project_id?: string; client_email?: string; private_key?: string };
    try {
      parsed = JSON.parse(serviceAccountJson);
    } catch {
      throw new FirebaseAdminConfigError(
        "ADMIN_NOT_CONFIGURED",
        "Failed to parse FIREBASE_SERVICE_ACCOUNT JSON server environment variable."
      );
    }
    if (!parsed.client_email || !parsed.private_key) {
      throw new FirebaseAdminConfigError(
        "ADMIN_NOT_CONFIGURED",
        "FIREBASE_SERVICE_ACCOUNT JSON is missing client_email or private_key."
      );
    }
    return cert({
      projectId: parsed.project_id || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      clientEmail: parsed.client_email,
      privateKey: parsed.private_key,
    });
  }

  const projectId = (
    process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  )?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (projectId && clientEmail && rawPrivateKey) {
    return cert({
      projectId,
      clientEmail,
      privateKey: rawPrivateKey.replace(/\\n/g, "\n"),
    });
  }

  return null;
}

/**
 * Returns a server-only Firebase Admin Firestore instance with strict
 * local emulator isolation and fail-closed production credential checks.
 */
export async function getAdminFirestore(): Promise<Firestore> {
  if (typeof window !== "undefined") {
    throw new Error("Firebase Admin SDK must only be initialized on the server.");
  }

  const isProduction = process.env.NODE_ENV === "production";
  const useEmulatorInDev =
    !isProduction &&
    (Boolean(process.env.FIRESTORE_EMULATOR_HOST?.trim()) ||
      process.env.NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true");

  if (useEmulatorInDev) {
    const { host, port, target } = parseEmulatorHostAndPort();
    await verifyEmulatorReachable(host, port);

    process.env.FIRESTORE_EMULATOR_HOST = target;
    const projectId =
      process.env.FIREBASE_PROJECT_ID ||
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
      "career-radar-ai";

    const app =
      getOrCreateAdminApp() ??
      initializeApp(
        {
          projectId,
        },
        ADMIN_APP_NAME
      );

    return getFirestore(app);
  }

  if (!isProduction) {
    const allowProdInDev =
      process.env.ALLOW_PROD_FIRESTORE_IN_DEV === "true" ||
      process.env.NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV === "true";
    if (!allowProdInDev) {
      throw new FirebaseAdminConfigError(
        "SAFETY_GUARD",
        "[Firebase Admin Safety Guard] Development backend is blocked from accessing production Firestore without emulator."
      );
    }
  }

  const credential = parseServerCredential();
  if (!credential) {
    throw new FirebaseAdminConfigError(
      "ADMIN_NOT_CONFIGURED",
      "Firebase Admin SDK is not configured on the server. Set FIREBASE_SERVICE_ACCOUNT or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY."
    );
  }

  const app = getOrCreateAdminApp() ?? initializeApp({ credential }, ADMIN_APP_NAME);
  return getFirestore(app);
}
