-- Files attached to a task, so far QI 1:1s: handouts (PDF) and data snapshots
-- (PNG, JPG), up to 10 MB each, kept in the database behind the tracker's
-- sign-in. Additive: the version still running during a deploy ignores it.
CREATE TABLE IF NOT EXISTS "task_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"task_instance_id" text NOT NULL REFERENCES "task_instances"("id") ON DELETE CASCADE,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"data" bytea NOT NULL,
	"uploaded_by" text REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_attachments_task_idx" ON "task_attachments" ("task_instance_id");
