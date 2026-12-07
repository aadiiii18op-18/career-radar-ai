import { Client } from "pg";

export interface MigrationTargetVerification {
  hostname: string;
  databaseName: string;
  projectId: string | null;
  branchId: string | null;
  branchName: string | null;
  verifiedBy: "neon_api" | "explicit_branch_id";
}

/**
 * Validates that `DATABASE_URL` is a direct (non-pooled) connection string.
 * Never logs or includes credentials in error output.
 */
export function parseDirectMigrationUrl(rawUrl: string | undefined): URL {
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error(
      "[Migration Safety Guard] DATABASE_URL is not set. Migrations require the direct (non-pooled) connection string."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(
      "[Migration Safety Guard] DATABASE_URL is not a valid PostgreSQL connection URL."
    );
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(
      "[Migration Safety Guard] DATABASE_URL must use the postgresql:// scheme."
    );
  }

  if (parsed.hostname.includes("-pooler.")) {
    throw new Error(
      `[Migration Safety Guard] DATABASE_URL points to a pooled endpoint ("${parsed.hostname}"). Migrations must use the direct connection string without "-pooler.".`
    );
  }

  return parsed;
}

/**
 * Enforces strict verification before executing any DDL against Neon:
 * 1. Confirms `DATABASE_URL` is direct (no `-pooler`).
 * 2. Inspects connected PostgreSQL `current_database()`, `neon.project_id`, and `neon.branch_id`.
 * 3. Positively verifies the branch is the dedicated `dev` branch via `NEON_API_KEY`
 *    Control Plane branch lookup OR explicit `NEON_DEV_BRANCH_ID` match (with optional
 *    `NEON_DEV_HOST` confirmation). Aborts immediately if unverified.
 */
export async function verifyNeonDevBranch(): Promise<MigrationTargetVerification> {
  const rawDirectUrl = process.env.DATABASE_URL;
  const directUrl = parseDirectMigrationUrl(rawDirectUrl);
  const databaseFromUrl = directUrl.pathname.replace(/^\//, "");

  // Ensure pooled runtime variable, when configured, does not accidentally match production
  if (process.env.DATABASE_URL_POOLED) {
    const pooledParsed = new URL(process.env.DATABASE_URL_POOLED.trim());
    if (!pooledParsed.hostname.includes("-pooler.")) {
      throw new Error(
        `[Migration Safety Guard] DATABASE_URL_POOLED ("${pooledParsed.hostname}") must include "-pooler.".`
      );
    }
  }

  const client = new Client({ connectionString: rawDirectUrl });
  await client.connect();

  let connectedDb = "";
  let branchId: string | null = null;
  let projectId: string | null = null;

  try {
    const res = await client.query<{
      db: string;
      branch_id: string | null;
      project_id: string | null;
    }>(
      `SELECT
         current_database() AS db,
         current_setting('neon.branch_id', true) AS branch_id,
         current_setting('neon.project_id', true) AS project_id`
    );
    connectedDb = res.rows[0]?.db ?? "";
    branchId = res.rows[0]?.branch_id || null;
    projectId = res.rows[0]?.project_id || null;
  } finally {
    await client.end();
  }

  if (!connectedDb || (databaseFromUrl && connectedDb !== databaseFromUrl)) {
    throw new Error(
      `[Migration Safety Guard] Database mismatch: expected "${databaseFromUrl}", connected to "${connectedDb}".`
    );
  }

  const optionalExpectedHost = process.env.NEON_DEV_HOST?.trim();
  if (optionalExpectedHost && optionalExpectedHost !== directUrl.hostname) {
    throw new Error(
      `[Migration Safety Guard] Hostname mismatch: connected host "${directUrl.hostname}" does not match NEON_DEV_HOST "${optionalExpectedHost}".`
    );
  }

  // Method 1: Verify branch display name directly via Neon API when NEON_API_KEY is available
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
        `[Migration Safety Guard] Neon API branch lookup failed with status ${apiRes.status} for branch "${branchId}". Aborting migration.`
      );
    }

    const payload = (await apiRes.json()) as {
      branch?: { id?: string; name?: string; default?: boolean; protected?: boolean };
    };
    const branchName = payload.branch?.name ?? null;
    if (branchName !== "dev" || payload.branch?.default === true || payload.branch?.protected === true) {
      throw new Error(
        `[Migration Safety Guard] Aborted: target Neon branch "${branchName ?? "unknown"}" (id: "${branchId}", default: ${Boolean(payload.branch?.default)}) is NOT a non-default "dev" branch.`
      );
    }

    return {
      hostname: directUrl.hostname,
      databaseName: connectedDb,
      projectId,
      branchId,
      branchName,
      verifiedBy: "neon_api",
    };
  }

  // Method 2: Explicit non-empty NEON_DEV_BRANCH_ID confirmation
  const expectedBranchId = process.env.NEON_DEV_BRANCH_ID?.trim();
  if (expectedBranchId && branchId && expectedBranchId === branchId) {
    return {
      hostname: directUrl.hostname,
      databaseName: connectedDb,
      projectId,
      branchId,
      branchName: "dev",
      verifiedBy: "explicit_branch_id",
    };
  }

  throw new Error(
    `[Migration Safety Guard] Aborted before running SQL migrations: connected endpoint "${directUrl.hostname}" (database: "${connectedDb}", project_id: "${projectId ?? "unknown"}", neon.branch_id: "${branchId ?? "unknown"}") cannot be positively identified as the dedicated "dev" branch. Neon PostgreSQL SQL does not expose branch names directly; configure NEON_API_KEY or set NEON_DEV_BRANCH_ID to the verified dev branch ID in frontend/.env.local.`
  );
}
