ALTER TABLE "chat_messages" ADD COLUMN "error_kind" text;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "error_retryable" boolean;