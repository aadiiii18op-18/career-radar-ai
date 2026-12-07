import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const opportunitySources = pgTable(
  "opportunity_sources",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    baseUrl: text("base_url"),
    isEnabled: boolean("is_enabled").notNull().default(true),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastSyncStatus: text("last_sync_status"),
    lastSyncFetched: integer("last_sync_fetched").notNull().default(0),
    lastSyncInserted: integer("last_sync_inserted").notNull().default(0),
    lastSyncUpdated: integer("last_sync_updated").notNull().default(0),
    lastSyncSkipped: integer("last_sync_skipped").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "opportunity_sources_sync_status_check",
      sql`${t.lastSyncStatus} IS NULL OR ${t.lastSyncStatus} IN ('success', 'partial', 'failed')`
    ),
  ]
);

export const opportunities = pgTable(
  "opportunities",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    category: text("category").notNull(),
    organizer: text("organizer").notNull().default(""),
    deadline: date("deadline"),
    deadlineRaw: text("deadline_raw"),
    isDeadlineEstimated: boolean("is_deadline_estimated").notNull().default(false),
    description: text("description").notNull().default(""),
    applyUrl: text("apply_url").notNull(),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    contentHash: text("content_hash"),
    isActive: boolean("is_active").notNull().default(true),
    views: integer("views").notNull().default(0),
    // Uses immutable text arguments only; tags are indexed via idx_opportunities_tags_gin.
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', coalesce(${opportunities.title}, '')), 'A') || setweight(to_tsvector('english', coalesce(${opportunities.organizer}, '')), 'B') || setweight(to_tsvector('english', coalesce(${opportunities.description}, '')), 'C')`
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "opportunities_category_check",
      sql`${t.category} IN ('Internship', 'Hackathon', 'Scholarship', 'Fellowship', 'Competition')`
    ),
    check("opportunities_views_check", sql`${t.views} >= 0`),
    index("idx_opportunities_active_created").on(t.isActive, t.createdAt.desc(), t.id),
    index("idx_opportunities_active_deadline").on(
      t.isActive,
      t.deadline.asc().nullsLast(),
      t.id
    ),
    index("idx_opportunities_category_active").on(
      t.category,
      t.isActive,
      t.createdAt.desc()
    ),
    index("idx_opportunities_content_hash")
      .on(t.contentHash)
      .where(sql`${t.contentHash} IS NOT NULL`),
    index("idx_opportunities_tags_gin").using("gin", t.tags),
    index("idx_opportunities_search_gin").using("gin", t.searchVector),
  ]
);

export const opportunitySourceRecords = pgTable(
  "opportunity_source_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    opportunityId: text("opportunity_id")
      .notNull()
      .references(() => opportunities.id, { onDelete: "cascade" }),
    sourceId: text("source_id")
      .notNull()
      .references(() => opportunitySources.id, { onDelete: "restrict" }),
    externalId: text("external_id"),
    sourceUrl: text("source_url").notNull(),
    sourceTitle: text("source_title"),
    sourceDeadline: date("source_deadline"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_osr_source_external")
      .on(t.sourceId, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index("idx_osr_opportunity_source").on(t.opportunityId, t.sourceId),
  ]
);

export type OpportunitySourceRow = typeof opportunitySources.$inferSelect;
export type OpportunityRow = typeof opportunities.$inferSelect;
export type NewOpportunityRow = typeof opportunities.$inferInsert;
export type OpportunitySourceRecordRow = typeof opportunitySourceRecords.$inferSelect;
export type NewOpportunitySourceRecordRow = typeof opportunitySourceRecords.$inferInsert;
