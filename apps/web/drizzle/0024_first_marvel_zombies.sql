DROP INDEX "sessions_project_idx";--> statement-breakpoint
-- Renumber duplicates before the unique index is built (issue #121). In each (project_id, kind, number) group
-- the oldest row (created_at, then id) keeps its number. Each newer row moves to the smallest number above it
-- that no session of that project and kind uses. Nothing is deleted and nothing else on the row changes.
DO $$
DECLARE
  dup record;
  free integer;
BEGIN
  FOR dup IN
    SELECT d.id, d.project_id, d.kind, d.number
    FROM (
      SELECT s.*, row_number() OVER (PARTITION BY s.project_id, s.kind, s.number ORDER BY s.created_at, s.id) AS rn
      FROM "sessions" s
    ) d
    WHERE d.rn > 1
    ORDER BY d.project_id, d.kind, d.number, d.created_at, d.id
  LOOP
    free := dup.number + 1;
    WHILE EXISTS (
      SELECT 1 FROM "sessions" s WHERE s.project_id = dup.project_id AND s.kind = dup.kind AND s.number = free
    ) LOOP
      free := free + 1;
    END LOOP;
    UPDATE "sessions" SET number = free, updated_at = now() WHERE id = dup.id;
  END LOOP;
END $$;--> statement-breakpoint
-- The renumber queues the deferred change_log trigger, and Postgres refuses CREATE INDEX on a table with
-- pending trigger events. Fire them now, then restore deferral for the rest of the migration transaction.
SET CONSTRAINTS "change_log_sessions" IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS "change_log_sessions" DEFERRED;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_project_kind_number_uq" ON "sessions" USING btree ("project_id","kind","number");
