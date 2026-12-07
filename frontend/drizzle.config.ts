import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "drizzle-kit";

const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envLocalPath);
}

const directUrl = process.env.DATABASE_URL?.trim();
if (directUrl) {
  const parsed = new URL(directUrl);
  if (parsed.hostname.includes("-pooler.")) {
    throw new Error(
      `[Drizzle Config Guard] DATABASE_URL ("${parsed.hostname}") must be the direct Neon connection without "-pooler.".`
    );
  }
}

export default defineConfig({
  schema: "./lib/server/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: directUrl ?? "",
  },
  strict: true,
  verbose: true,
});
