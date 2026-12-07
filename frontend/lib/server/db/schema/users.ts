import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    firebaseUid: text("firebase_uid").notNull().unique(),
    email: text("email"),
    role: text("role").notNull().default("user"),
    fullName: text("full_name").notNull().default(""),
    college: text("college").notNull().default(""),
    branch: text("branch").notNull().default(""),
    academicYear: text("academic_year").notNull().default(""),
    skills: text("skills").array().notNull().default(sql`'{}'::text[]`),
    interests: text("interests").array().notNull().default(sql`'{}'::text[]`),
    careerGoal: text("career_goal"),
    preferredDomains: text("preferred_domains")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    profileVersion: integer("profile_version").notNull().default(1),
    profileUpdatedAt: timestamp("profile_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("users_role_check", sql`${t.role} IN ('user', 'admin')`)]
);

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
