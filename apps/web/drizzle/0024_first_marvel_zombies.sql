DROP INDEX "sessions_project_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_project_kind_number_uq" ON "sessions" USING btree ("project_id","kind","number");