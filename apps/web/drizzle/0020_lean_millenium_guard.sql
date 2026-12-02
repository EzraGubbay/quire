CREATE TABLE "test_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"choice" text,
	"verdict" text,
	"score" smallint,
	"comment" text,
	"fix" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_answers_verdict_ck" CHECK ("verdict" is null or "verdict" in ('correct', 'partial', 'incorrect')),
	CONSTRAINT "test_answers_score_ck" CHECK ("score" is null or "score" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "test_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_id" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"actor_login" text,
	"grading_status" text DEFAULT 'draft' NOT NULL,
	"overall" text,
	"error" text,
	"graded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_submissions_status_ck" CHECK ("grading_status" in ('draft', 'queued', 'grading', 'done', 'failed', 'chat'))
);
--> statement-breakpoint
ALTER TABLE "test_questions" ADD COLUMN "type" text;--> statement-breakpoint
ALTER TABLE "test_questions" ADD COLUMN "choices" jsonb;--> statement-breakpoint
ALTER TABLE "tests" ADD COLUMN "format" text DEFAULT 'paper' NOT NULL;--> statement-breakpoint
ALTER TABLE "tests" ADD COLUMN "grading_mode" text;--> statement-breakpoint
ALTER TABLE "test_answers" ADD CONSTRAINT "test_answers_submission_id_test_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."test_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_answers" ADD CONSTRAINT "test_answers_question_id_test_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."test_questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_submissions" ADD CONSTRAINT "test_submissions_test_id_tests_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."tests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "test_answers_submission_question_uq" ON "test_answers" USING btree ("submission_id","question_id");--> statement-breakpoint
CREATE INDEX "test_answers_question_idx" ON "test_answers" USING btree ("question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "test_submissions_test_uq" ON "test_submissions" USING btree ("test_id");