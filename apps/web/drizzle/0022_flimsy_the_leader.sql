CREATE TABLE "session_companions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"recording_url" text,
	"pre_questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"chapters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"marks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actor_login" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_companions_url_ck" CHECK ("recording_url" is null or ("recording_url" like 'https://%' and char_length("recording_url") <= 2048)),
	CONSTRAINT "session_companions_lists_ck" CHECK (jsonb_typeof("pre_questions") = 'array' and jsonb_typeof("chapters") = 'array' and jsonb_typeof("marks") = 'array')
);
--> statement-breakpoint
ALTER TABLE "session_companions" ADD CONSTRAINT "session_companions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;