import assert from "node:assert/strict";
import * as admin from "firebase-admin";
import * as fs from "node:fs";
import type { Opportunity } from "../../types/opportunity";
import {
  assertFirestoreAuthorized,
  initFirestore,
  isDuplicateHash,
  resetFirestoreStateForTests,
  upsertOpportunity,
  verifyEmulatorReachable,
} from "../firestore";

const syntheticOpportunity: Opportunity = {
  id: "synthetic_test_001",
  source: "devfolio",
  externalId: "test_001",
  title: "Synthetic Hackathon 2026",
  organizer: "Test Org",
  category: "Hackathon",
  description: "Synthetic opportunity for crawler safety testing.",
  deadline: "2026-12-31",
  url: "https://example.com/synthetic",
  isActive: true,
  tags: ["TypeScript", "Testing"],
  hash: "synthetic_hash_001",
  isDeadlineEstimated: false,
};

function clearEnv() {
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.ALLOW_PROD_CRAWLER_WRITE;
  delete process.env.GITHUB_ACTIONS;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
}

async function cleanupAdminApps() {
  resetFirestoreStateForTests();
  await Promise.all(admin.apps.map((app) => (app ? app.delete() : Promise.resolve())));
}

async function runTests() {
  const originalEnv = { ...process.env };
  let passed = 0;

  try {
    // Test 1: Local execution without production authorization -> blocked across init & writes
    clearEnv();
    resetFirestoreStateForTests();
    assert.throws(
      () => assertFirestoreAuthorized("test"),
      /Crawler Safety Guard.*Blocked/
    );
    assert.throws(() => initFirestore(), /Crawler Safety Guard.*Blocked/);
    await assert.rejects(
      () => isDuplicateHash("abc"),
      /Crawler Safety Guard.*Blocked/
    );
    await assert.rejects(
      () => upsertOpportunity(syntheticOpportunity),
      /Crawler Safety Guard.*Blocked/
    );
    process.env.ALLOW_PROD_CRAWLER_WRITE = "false";
    await assert.rejects(
      () => upsertOpportunity(syntheticOpportunity),
      /Crawler Safety Guard.*Blocked/
    );
    console.log("PASS 1: Local execution without production authorization blocked.");
    passed++;

    // Test 2: GitHub Actions without explicit authorization -> blocked
    clearEnv();
    process.env.GITHUB_ACTIONS = "true";
    assert.throws(() => initFirestore(), /Crawler Safety Guard.*Blocked/);
    await assert.rejects(
      () => upsertOpportunity(syntheticOpportunity),
      /Crawler Safety Guard.*Blocked/
    );
    console.log("PASS 2: GitHub Actions without ALLOW_PROD_CRAWLER_WRITE=true blocked.");
    passed++;

    // Test 3: Explicit ALLOW_PROD_CRAWLER_WRITE=true -> accepted (stubbed init, no network call)
    clearEnv();
    await cleanupAdminApps();
    process.env.ALLOW_PROD_CRAWLER_WRITE = "true";
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "career-radar-ai";
    assert.deepEqual(assertFirestoreAuthorized("test"), { mode: "production" });

    // Verify initFirestore uses explicit env/project without touching any Downloads path
    const fsReadSpy = fs.readFileSync;
    let certCalled = false;
    const origInitAppDesc = Object.getOwnPropertyDescriptor(admin, "initializeApp");
    const origFirestoreDesc = Object.getOwnPropertyDescriptor(admin, "firestore");
    const origCertDesc = Object.getOwnPropertyDescriptor(admin.credential, "cert");

    try {
      let initializedWith: unknown = null;
      Object.defineProperty(admin, "initializeApp", {
        configurable: true,
        writable: true,
        value: (opts: unknown) => {
          initializedWith = opts;
          return {} as admin.app.App;
        },
      });
      Object.defineProperty(admin, "firestore", {
        configurable: true,
        value: () => ({} as admin.firestore.Firestore),
      });
      Object.defineProperty(admin.credential, "cert", {
        configurable: true,
        writable: true,
        value: () => {
          certCalled = true;
          return {} as admin.credential.Credential;
        },
      });

      // Provide synthetic JSON credential string (not real key)
      process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
        project_id: "career-radar-ai",
        client_email: "synthetic@example.iam.gserviceaccount.com",
        private_key: "synthetic-key-not-real",
      });
      initFirestore();
      assert.equal(certCalled, true);
      assert.ok(initializedWith && typeof initializedWith === "object");
      console.log("PASS 3: Explicit ALLOW_PROD_CRAWLER_WRITE=true accepted.");
      passed++;

      // Test 4a: Emulator mode NEVER loads production service account credentials
      clearEnv();
      await cleanupAdminApps();
      certCalled = false;
      initializedWith = null;
      process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
      process.env.FIREBASE_SERVICE_ACCOUNT = "INVALID_SHOULD_NOT_BE_READ";
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "career-radar-ai";
      initFirestore();
      assert.equal(certCalled, false, "Must not call credential.cert in emulator mode");
      assert.deepEqual(initializedWith, { projectId: "career-radar-ai" });
      console.log("PASS 4a: Emulator mode selected without loading production credentials.");
      passed++;
    } finally {
      if (origInitAppDesc) Object.defineProperty(admin, "initializeApp", origInitAppDesc);
      else delete (admin as unknown as Record<string, unknown>).initializeApp;

      if (origFirestoreDesc) Object.defineProperty(admin, "firestore", origFirestoreDesc);
      else delete (admin as unknown as Record<string, unknown>).firestore;

      if (origCertDesc) Object.defineProperty(admin.credential, "cert", origCertDesc);
      else delete (admin.credential as unknown as Record<string, unknown>).cert;

      assert.equal(fs.readFileSync, fsReadSpy);
      await cleanupAdminApps();
    }

    // Test 5: Invalid emulator hostname -> blocked
    for (const badHost of ["example.com:8080", "10.0.0.1:8080", "0.0.0.0:8080", "", "   "]) {
      clearEnv();
      process.env.FIRESTORE_EMULATOR_HOST = badHost;
      assert.throws(
        () => assertFirestoreAuthorized("test"),
        /Crawler Safety Guard/
      );
      await assert.rejects(
        () => upsertOpportunity(syntheticOpportunity),
        /Crawler Safety Guard/
      );
    }
    console.log("PASS 5: Invalid emulator hostnames blocked.");
    passed++;

    // Test 6: Invalid emulator port -> blocked
    for (const badPort of [
      "127.0.0.1:abc",
      "127.0.0.1:0",
      "127.0.0.1:65536",
      "127.0.0.1",
      "localhost:8080:90",
    ]) {
      clearEnv();
      process.env.FIRESTORE_EMULATOR_HOST = badPort;
      assert.throws(
        () => assertFirestoreAuthorized("test"),
        /Crawler Safety Guard/
      );
      await assert.rejects(
        () => upsertOpportunity(syntheticOpportunity),
        /Crawler Safety Guard/
      );
    }
    console.log("PASS 6: Invalid emulator ports blocked.");
    passed++;

    // Test 7: Emulator unavailable -> no production fallback
    clearEnv();
    await cleanupAdminApps();
    process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:18999";
    await assert.rejects(
      () => verifyEmulatorReachable("127.0.0.1", 18999),
      /unavailable.*Refusing to fall back to production Firestore/
    );
    await assert.rejects(
      () => upsertOpportunity(syntheticOpportunity),
      /unavailable.*Refusing to fall back to production Firestore/
    );
    console.log("PASS 7: Unavailable emulator fails closed with zero production fallback.");
    passed++;

    // Test 4b (Live Emulator Integration when executed inside firebase emulators:exec)
    if (process.env.RUN_LIVE_EMULATOR_TESTS === "true") {
      clearEnv();
      await cleanupAdminApps();
      process.env.FIRESTORE_EMULATOR_HOST = originalEnv.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "career-radar-ai";

      const resInsert = await upsertOpportunity(syntheticOpportunity);
      assert.equal(resInsert, "inserted");

      const dupFound = await isDuplicateHash(syntheticOpportunity.hash || "");
      assert.equal(dupFound, true);

      const resSkip = await upsertOpportunity(syntheticOpportunity);
      assert.equal(resSkip, "skipped");

      const resUpdate = await upsertOpportunity({
        ...syntheticOpportunity,
        title: "Synthetic Hackathon 2026 Updated",
      });
      assert.equal(resUpdate, "updated");

      console.log("PASS 4b: Live Firestore Emulator insert/dedup/skip/update round-trip verified.");
      passed++;
    }

    // Verify no hardcoded Downloads fallback remains in firestore.ts
    const firestoreSrc = fs.readFileSync(
      require.resolve("../firestore"),
      "utf8"
    );
    assert.equal(
      firestoreSrc.includes("Downloads"),
      false,
      "Hardcoded Downloads path must be removed"
    );

    console.log(`\nAll ${passed} safety test suites passed!`);
  } finally {
    await cleanupAdminApps();
    process.env = originalEnv;
  }
}

runTests().catch((err) => {
  console.error("Safety test failed:", err);
  process.exit(1);
});
