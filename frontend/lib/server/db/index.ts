import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type CareerRadarDatabase = NodePgDatabase<typeof schema>;

const globalForPg = globalThis as typeof globalThis & {
  __careerRadarPgPool?: Pool;
  __careerRadarDrizzleDb?: CareerRadarDatabase;
};

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error(
      "PostgreSQL database client must only be imported and executed on the server."
    );
  }
}

/**
 * Validates the runtime pooled Neon connection string without ever exposing
 * credentials in error messages or logs.
 */
export function validatePooledRuntimeUrl(rawUrl: string | undefined): URL {
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error(
      "[DB Safety Guard] DATABASE_URL_POOLED is not configured. Runtime handlers require the pooled Neon connection string."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(
      "[DB Safety Guard] DATABASE_URL_POOLED is not a valid PostgreSQL URL."
    );
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(
      "[DB Safety Guard] DATABASE_URL_POOLED must use the postgresql:// scheme."
    );
  }

  if (
    parsed.hostname.endsWith(".neon.tech") &&
    !parsed.hostname.includes("-pooler.")
  ) {
    throw new Error(
      `[DB Safety Guard] DATABASE_URL_POOLED host "${parsed.hostname}" is missing "-pooler." for Neon pooled runtime access.`
    );
  }

  return parsed;
}

/**
 * Returns a lazy, HMR-cached `pg.Pool` configured with serverless limits
 * using the pooled Neon connection string (`DATABASE_URL_POOLED`).
 */
export function getPool(): Pool {
  assertServerOnly();

  if (globalForPg.__careerRadarPgPool) {
    return globalForPg.__careerRadarPgPool;
  }

  const rawUrl = process.env.DATABASE_URL_POOLED;
  validatePooledRuntimeUrl(rawUrl);

  const pool = new Pool({
    connectionString: rawUrl,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });

  if (process.env.NODE_ENV !== "production") {
    globalForPg.__careerRadarPgPool = pool;
  }

  return pool;
}

/**
 * Returns the lazy, server-only Drizzle ORM database instance backed by the
 * pooled Neon connection string (`DATABASE_URL_POOLED`).
 */
export function getDb(): CareerRadarDatabase {
  assertServerOnly();

  if (globalForPg.__careerRadarDrizzleDb) {
    return globalForPg.__careerRadarDrizzleDb;
  }

  const db = drizzle(getPool(), { schema });
  if (process.env.NODE_ENV !== "production") {
    globalForPg.__careerRadarDrizzleDb = db;
  }

  return db;
}

export * from "./schema";
