import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { opportunities } from "./opportunities";
import { users } from "./users";

export const savedOpportunities = pgTable(
  "saved_opportunities",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id")
      .notNull()
      .references(() => opportunities.id, { onDelete: "cascade" }),
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.opportunityId], name: "pk_saved_opportunities" }),
    index("idx_saved_user_saved_at").on(t.userId, t.savedAt.desc()),
    index("idx_saved_opportunity_id").on(t.opportunityId),
  ]
);

export const applications = pgTable(
  "applications",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id")
      .notNull()
      .references(() => opportunities.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.opportunityId], name: "pk_applications" }),
    check(
      "applications_status_check",
      sql`${t.status} IN ('applied', 'interview', 'offer', 'rejected')`
    ),
    index("idx_apps_user_status_updated").on(t.userId, t.status, t.updatedAt.desc()),
    index("idx_apps_opportunity_id").on(t.opportunityId),
  ]
);

export type SavedOpportunityRow = typeof savedOpportunities.$inferSelect;
export type ApplicationRow = typeof applications.$inferSelect;
export type NewApplicationRow = typeof applications.$inferInsert;
