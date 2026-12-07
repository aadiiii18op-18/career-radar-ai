import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envLocalPath);
}

async function runSafetyCheck() {
  const rawDirectUrl = process.env.DATABASE_URL;
  if (!rawDirectUrl || !rawDirectUrl.trim()) {
    throw new Error(
      "[Migration Safety Guard] DATABASE_URL is missing. Direct Neon URL is required."
    );
  }

  const parsed = new URL(rawDirectUrl.trim());
  if (parsed.hostname.includes("-pooler.")) {
    throw new Error(
      `[Migration Safety Guard] DATABASE_URL ("${parsed.hostname}") must NOT use "-pooler." for migrations.`
    );
  }

  const client = new Client({ connectionString: rawDirectUrl });
  await client.connect();

  let dbName = "";
  let branchId = null;
  let projectId = null;

  try {
    const res = await client.query(
      `SELECT
         current_database() AS db,
         current_setting('neon.branch_id', true) AS branch_id,
         current_setting('neon.project_id', true) AS project_id`
    );
    dbName = res.rows[0]?.db ?? "";
    branchId = res.rows[0]?.branch_id || null;
    projectId = res.rows[0]?.project_id || null;
  } finally {
    await client.end();
  }

  const expectedDb = parsed.pathname.replace(/^\//, "");
  if (!dbName || (expectedDb && dbName !== expectedDb)) {
    throw new Error(
      `[Migration Safety Guard] Database mismatch: expected "${expectedDb}", got "${dbName}".`
    );
  }

  const neonApiKey = process.env.NEON_API_KEY?.trim();
  if (neonApiKey && projectId && branchId) {
    const apiRes = await fetch(
      `https://console.neon.tech/api/v2/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`,
      {
        headers: {
          Authorization: `Bearer ${neonApiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!apiRes.ok) {
      throw new Error(
        `[Migration Safety Guard] Neon API lookup failed (${apiRes.status}). Aborting.`
      );
    }
    const payload = await apiRes.json();
    const branchName = payload.branch?.name;
    if (
      branchName !== "dev" ||
      payload.branch?.default === true ||
      payload.branch?.protected === true
    ) {
      throw new Error(
        `[Migration Safety Guard] Refused: target branch "${branchName ?? "unknown"}" (${branchId}) is NOT an unprotected "dev" branch.`
      );
    }
    console.log(
      `[Migration Safety Guard] Verified Neon branch="dev" (branch_id=${branchId}, db=${dbName}, host=${parsed.hostname}).`
    );
    return;
  }

  const expectedBranchId = process.env.NEON_DEV_BRANCH_ID?.trim();
  if (expectedBranchId && branchId && expectedBranchId === branchId) {
    console.log(
      `[Migration Safety Guard] Verified explicit NEON_DEV_BRANCH_ID=${branchId} (db=${dbName}, host=${parsed.hostname}).`
    );
    return;
  }

  throw new Error(
    `[Migration Safety Guard] Aborted: endpoint "${parsed.hostname}" (db="${dbName}", project_id="${projectId ?? "unknown"}", neon.branch_id="${branchId ?? "unknown"}") cannot be positively identified as the dedicated "dev" branch. Refusing to run DDL without NEON_API_KEY or matching NEON_DEV_BRANCH_ID.`
  );
}

async function main() {
  const checkOnly = process.argv.includes("--check-only");
  await runSafetyCheck();

  if (checkOnly) {
    console.log("Safety check passed (--check-only); no SQL executed.");
    return;
  }

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const db = drizzle(client);
    const migrationsFolder = path.resolve(process.cwd(), "drizzle");
    await migrate(db, { migrationsFolder });
    console.log("[Migration Runner] Drizzle migrations applied cleanly to Neon dev branch.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
