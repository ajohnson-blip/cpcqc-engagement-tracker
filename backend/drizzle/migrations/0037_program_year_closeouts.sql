-- Program years a CPCQC admin has closed out. An ended year stays open (its
-- December work still counts, and statuses aren't final) until it has a row
-- here; closing makes its results final for reporting to CDPHE. Reopening
-- deletes the row. Both are recorded in audit_log.
CREATE TABLE IF NOT EXISTS "program_year_closeouts" (
  "program_year" integer PRIMARY KEY NOT NULL,
  "closed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "closed_by_user_id" text,
  "open_tasks_at_close" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "program_year_closeouts" ADD CONSTRAINT "program_year_closeouts_closed_by_user_id_users_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
