import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { opportunities } from "./opportunities";
import { users } from "./users";

export const recommendationRuns = pgTable(
  "recommendation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    algorithmVersion: text("algorithm_version").notNull(),
    profileVersion: integer("profile_version").notNull(),
    catalogVersion: text("catalog_version").notNull(),
    status: text("status").notNull(),
    isCurrent: boolean("is_current").notNull().default(false),
    totalScored: integer("total_scored").notNull().default(0),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "rec_runs_status_check",
      sql`${t.status} IN ('computing', 'active', 'superseded', 'failed')`
    ),
    uniqueIndex("uq_rec_runs_current_per_user")
      .on(t.userId)
      .where(sql`${t.isCurrent} = true`),
    index("idx_rec_runs_user_computed").on(t.userId, t.computedAt.desc()),
  ]
);

export const recommendationResults = pgTable(
  "recommendation_results",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => recommendationRuns.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id")
      .notNull()
      .references(() => opportunities.id, { onDelete: "cascade" }),
    score: smallint("score").notNull(),
    skillsScore: smallint("skills_score").notNull().default(0),
    interestScore: smallint("interest_score").notNull().default(0),
    categoryScore: smallint("category_score").notNull().default(0),
    goalScore: smallint("goal_score").notNull().default(0),
    completenessScore: smallint("completeness_score").notNull().default(0),
    reasons: text("reasons").array().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [
    primaryKey({
      columns: [t.runId, t.opportunityId],
      name: "pk_recommendation_results",
    }),
    check(
      "rec_results_score_check",
      sql`${t.score} >= 0 AND ${t.score} <= 100`
    ),
    index("idx_rec_results_run_score").on(t.runId, t.score.desc(), t.opportunityId),
    index("idx_rec_results_opportunity_id").on(t.opportunityId),
  ]
);

export type RecommendationRunRow = typeof recommendationRuns.$inferSelect;
export type RecommendationResultRow = typeof recommendationResults.$inferSelect;
