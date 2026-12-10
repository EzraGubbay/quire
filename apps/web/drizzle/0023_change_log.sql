CREATE TABLE "change_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"project_id" uuid NOT NULL,
	"course_slug" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "change_log_created_idx" ON "change_log" USING btree ("created_at");
--> statement-breakpoint
-- Course-scope change feed capture (S8.3). The triggers below are DEFERRABLE INITIALLY DEFERRED constraint
-- triggers, so they fire at commit. The function takes an advisory lock right before its INSERT, so ids are
-- allocated while the lock is held and the lock is released only once the commit is visible: a reader that
-- remembers `id > since` can never skip a row that commits late. Rolled-back transactions log nothing.
-- Tables are schema-qualified because pg_dump restores run with an empty search_path.
CREATE OR REPLACE FUNCTION change_log_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  noise text[] := CASE WHEN TG_TABLE_NAME = 'documents'
    THEN ARRAY['last_page', 'progress', 'reading_status'] ELSE ARRAY[]::text[] END;
  rid uuid;
  pid uuid;
  cslug text;
  op text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(OLD) = to_jsonb(NEW) THEN RETURN NULL; END IF;
    IF cardinality(noise) > 0
       AND (to_jsonb(OLD) - noise - 'updated_at') = (to_jsonb(NEW) - noise - 'updated_at')
       AND (to_jsonb(OLD) - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'updated_at') THEN
      RETURN NULL;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'projects' THEN
    IF TG_OP = 'DELETE' THEN
      IF OLD.kind <> 'course' THEN RETURN NULL; END IF;
      rid := OLD.id; cslug := OLD.slug; op := 'delete';
    ELSIF NEW.kind = 'course' THEN
      rid := NEW.id; cslug := NEW.slug; op := 'upsert';
    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.kind <> 'course' THEN RETURN NULL; END IF;
      rid := NEW.id; cslug := OLD.slug; op := 'delete';
    ELSE
      RETURN NULL;
    END IF;
    pid := rid;
  ELSE
    IF TG_OP = 'DELETE' THEN
      rid := OLD.id; pid := OLD.project_id; op := 'delete';
    ELSE
      rid := NEW.id; pid := NEW.project_id; op := 'upsert';
    END IF;
    SELECT p.slug INTO cslug FROM public.projects p WHERE p.id = pid AND p.kind = 'course';
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('change_log', 0));
  INSERT INTO public.change_log (project_id, course_slug, entity, entity_id, op)
    VALUES (pid, cslug, TG_ARGV[0], rid, op);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER change_log_projects AFTER INSERT OR UPDATE OR DELETE ON "projects" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_log_capture('course');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER change_log_sessions AFTER INSERT OR UPDATE OR DELETE ON "sessions" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_log_capture('session');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER change_log_documents AFTER INSERT OR UPDATE OR DELETE ON "documents" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_log_capture('file');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER change_log_notes AFTER INSERT OR UPDATE OR DELETE ON "notes" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_log_capture('note');
