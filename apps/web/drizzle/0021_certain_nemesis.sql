CREATE TABLE "course_indexes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"draft" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"actor_login" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_indexes_kind_ck" CHECK ("kind" in ('tree', 'relations', 'graph', 'cards', 'matrix')),
	CONSTRAINT "course_indexes_key_ck" CHECK ("key" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
	CONSTRAINT "course_indexes_title_ck" CHECK (char_length("title") between 1 and 200),
	CONSTRAINT "course_indexes_revision_ck" CHECK ("revision" >= 1),
	CONSTRAINT "course_indexes_data_ck" CHECK (jsonb_typeof("data") = 'object')
);
--> statement-breakpoint
ALTER TABLE "course_indexes" ADD CONSTRAINT "course_indexes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "course_indexes_project_key_uq" ON "course_indexes" USING btree ("project_id","key");