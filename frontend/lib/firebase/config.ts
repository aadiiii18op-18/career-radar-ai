import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  connectFirestoreEmulator,
  getFirestore,
  type Firestore,
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

function createFirebaseApp(): FirebaseApp {
  if (getApps().length > 0) {
    return getApps()[0];
  }
  return initializeApp(firebaseConfig);
}

let app: FirebaseApp | undefined;
let auth: Auth | undefined;
let db: Firestore | undefined;

const ALLOWED_EMULATOR_HOSTS = new Set(["localhost", "127.0.0.1"]);

const globalForFirestoreEmulator = globalThis as typeof globalThis & {
  __careerRadarFirestoreEmulatorConnected?: boolean;
  __careerRadarEmulatorProbeFailed?: string | null;
};

// ── Unchanged ──────────────────────────────────────────────────────────────
export function getFirebaseAuth(): Auth {
  if (typeof window === "undefined") {
    throw new Error("Firebase Auth is only available on the client.");
  }
  if (!auth) {
    app = createFirebaseApp();
    auth = getAuth(app);
  }
  return auth;
}

// ── Guarded Firestore Singleton (Emulator-isolated in development) ─────────
export function getFirebaseDb(): Firestore {
  if (typeof window === "undefined") {
    throw new Error("Firebase Firestore is only available on the client.");
  }

  if (
    process.env.NODE_ENV === "development" &&
    globalForFirestoreEmulator.__careerRadarEmulatorProbeFailed
  ) {
    throw new Error(globalForFirestoreEmulator.__careerRadarEmulatorProbeFailed);
  }

  if (!db) {
    app = createFirebaseApp();
    const firestoreInstance = getFirestore(app);

    if (process.env.NODE_ENV === "development") {
      const useEmulator =
        process.env.NEXT_PUBLIC_USE_FIRESTORE_EMULATOR === "true";
      const allowProdInDev =
        process.env.NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV === "true";

      if (useEmulator) {
        const browserHost = window.location.hostname;
        if (!ALLOWED_EMULATOR_HOSTS.has(browserHost)) {
          throw new Error(
            `[Firebase Safety Guard] Refusing to connect Firestore Emulator on non-local hostname "${browserHost}".`
          );
        }

        const emulatorHost = (
          process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST || "127.0.0.1"
        ).trim();
        if (!ALLOWED_EMULATOR_HOSTS.has(emulatorHost)) {
          throw new Error(
            `[Firebase Safety Guard] Invalid NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST "${emulatorHost}". Must be "localhost" or "127.0.0.1".`
          );
        }

        const emulatorPortRaw =
          process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT || "8080";
        const emulatorPort = Number(emulatorPortRaw);
        if (
          !Number.isInteger(emulatorPort) ||
          emulatorPort < 1 ||
          emulatorPort > 65535
        ) {
          throw new Error(
            `[Firebase Safety Guard] Invalid NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT "${emulatorPortRaw}".`
          );
        }

        if (!globalForFirestoreEmulator.__careerRadarFirestoreEmulatorConnected) {
          connectFirestoreEmulator(firestoreInstance, emulatorHost, emulatorPort);
          globalForFirestoreEmulator.__careerRadarFirestoreEmulatorConnected =
            true;
          console.info(
            `[Firebase] Firestore connected to local emulator at ${emulatorHost}:${emulatorPort}`
          );

          // Fail-closed reachability probe: ensures local dev surfaces a hard error
          // instead of silently operating in Firestore offline mode when emulator is stopped.
          const emulatorUrl = `http://${emulatorHost}:${emulatorPort}/`;
          void fetch(emulatorUrl, { mode: "no-cors" }).catch(() => {
            const msg = `[Firebase Safety Guard] Firestore Emulator is enabled (NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true) but unreachable at ${emulatorHost}:${emulatorPort}. Start it with "firebase emulators:start --only firestore".`;
            globalForFirestoreEmulator.__careerRadarEmulatorProbeFailed = msg;
            console.error(msg);
          });
        }
      } else if (!allowProdInDev) {
        throw new Error(
          "[Firebase Safety Guard] Local development refused to connect to production Firestore. Set NEXT_PUBLIC_USE_FIRESTORE_EMULATOR=true in frontend/.env.local, or explicitly set NEXT_PUBLIC_ALLOW_PROD_FIRESTORE_IN_DEV=true."
        );
      }
    }

    db = firestoreInstance;
  }
  return db;
}
