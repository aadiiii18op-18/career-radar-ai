CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firebase_uid" text NOT NULL,
	"email" text,
	"role" text DEFAULT 'user' NOT NULL,
	"full_name" text DEFAULT '' NOT NULL,
	"college" text DEFAULT '' NOT NULL,
	"branch" text DEFAULT '' NOT NULL,
	"academic_year" text DEFAULT '' NOT NULL,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"interests" text[] DEFAULT '{}'::text[] NOT NULL,
	"career_goal" text,
	"preferred_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"profile_version" integer DEFAULT 1 NOT NULL,
	"profile_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_firebase_uid_unique" UNIQUE("firebase_uid"),
	CONSTRAINT "users_role_check" CHECK ("users"."role" IN ('user', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "opportunities" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"organizer" text DEFAULT '' NOT NULL,
	"deadline" date,
	"deadline_raw" text,
	"is_deadline_estimated" boolean DEFAULT false NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"apply_url" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce("opportunities"."title", '')), 'A') || setweight(to_tsvector('english', coalesce("opportunities"."organizer", '')), 'B') || setweight(to_tsvector('english', coalesce("opportunities"."description", '')), 'C')) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunities_category_check" CHECK ("opportunities"."category" IN ('Internship', 'Hackathon', 'Scholarship', 'Fellowship', 'Competition')),
	CONSTRAINT "opportunities_views_check" CHECK ("opportunities"."views" >= 0)
);
--> statement-breakpoint
CREATE TABLE "opportunity_source_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opportunity_id" text NOT NULL,
	"source_id" text NOT NULL,
	"external_id" text,
	"source_url" text NOT NULL,
	"source_title" text,
	"source_deadline" date,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "opportunity_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"base_url" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_sync_status" text,
	"last_sync_fetched" integer DEFAULT 0 NOT NULL,
	"last_sync_inserted" integer DEFAULT 0 NOT NULL,
	"last_sync_updated" integer DEFAULT 0 NOT NULL,
	"last_sync_skipped" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_sources_sync_status_check" CHECK ("opportunity_sources"."last_sync_status" IS NULL OR "opportunity_sources"."last_sync_status" IN ('success', 'partial', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"user_id" uuid NOT NULL,
	"opportunity_id" text NOT NULL,
	"status" text NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_applications" PRIMARY KEY("user_id","opportunity_id"),
	CONSTRAINT "applications_status_check" CHECK ("applications"."status" IN ('applied', 'interview', 'offer', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "saved_opportunities" (
	"user_id" uuid NOT NULL,
	"opportunity_id" text NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_saved_opportunities" PRIMARY KEY("user_id","opportunity_id")
);
--> statement-breakpoint
CREATE TABLE "recommendation_results" (
	"run_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"opportunity_id" text NOT NULL,
	"score" smallint NOT NULL,
	"skills_score" smallint DEFAULT 0 NOT NULL,
	"interest_score" smallint DEFAULT 0 NOT NULL,
	"category_score" smallint DEFAULT 0 NOT NULL,
	"goal_score" smallint DEFAULT 0 NOT NULL,
	"completeness_score" smallint DEFAULT 0 NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "pk_recommendation_results" PRIMARY KEY("run_id","opportunity_id"),
	CONSTRAINT "rec_results_score_check" CHECK ("recommendation_results"."score" >= 0 AND "recommendation_results"."score" <= 100)
);
--> statement-breakpoint
CREATE TABLE "recommendation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"algorithm_version" text NOT NULL,
	"profile_version" integer NOT NULL,
	"catalog_version" text NOT NULL,
	"status" text NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"total_scored" integer DEFAULT 0 NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rec_runs_status_check" CHECK ("recommendation_runs"."status" IN ('computing', 'active', 'superseded', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "opportunity_source_records" ADD CONSTRAINT "opportunity_source_records_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_source_records" ADD CONSTRAINT "opportunity_source_records_source_id_opportunity_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."opportunity_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_opportunities" ADD CONSTRAINT "saved_opportunities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_opportunities" ADD CONSTRAINT "saved_opportunities_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_results" ADD CONSTRAINT "recommendation_results_run_id_recommendation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."recommendation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_results" ADD CONSTRAINT "recommendation_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_results" ADD CONSTRAINT "recommendation_results_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_runs" ADD CONSTRAINT "recommendation_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_opportunities_active_created" ON "opportunities" USING btree ("is_active","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "idx_opportunities_active_deadline" ON "opportunities" USING btree ("is_active","deadline","id");--> statement-breakpoint
CREATE INDEX "idx_opportunities_category_active" ON "opportunities" USING btree ("category","is_active","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_opportunities_content_hash" ON "opportunities" USING btree ("content_hash") WHERE "opportunities"."content_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_opportunities_tags_gin" ON "opportunities" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "idx_opportunities_search_gin" ON "opportunities" USING gin ("search_vector");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_osr_source_external" ON "opportunity_source_records" USING btree ("source_id","external_id") WHERE "opportunity_source_records"."external_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_osr_opportunity_source" ON "opportunity_source_records" USING btree ("opportunity_id","source_id");--> statement-breakpoint
CREATE INDEX "idx_apps_user_status_updated" ON "applications" USING btree ("user_id","status","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_apps_opportunity_id" ON "applications" USING btree ("opportunity_id");--> statement-breakpoint
CREATE INDEX "idx_saved_user_saved_at" ON "saved_opportunities" USING btree ("user_id","saved_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_saved_opportunity_id" ON "saved_opportunities" USING btree ("opportunity_id");--> statement-breakpoint
CREATE INDEX "idx_rec_results_run_score" ON "recommendation_results" USING btree ("run_id","score" DESC NULLS LAST,"opportunity_id");--> statement-breakpoint
CREATE INDEX "idx_rec_results_opportunity_id" ON "recommendation_results" USING btree ("opportunity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_rec_runs_current_per_user" ON "recommendation_runs" USING btree ("user_id") WHERE "recommendation_runs"."is_current" = true;--> statement-breakpoint
CREATE INDEX "idx_rec_runs_user_computed" ON "recommendation_runs" USING btree ("user_id","computed_at" DESC NULLS LAST);