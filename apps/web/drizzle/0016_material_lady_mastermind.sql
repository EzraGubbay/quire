CREATE TABLE "page_extractions" (
	"document_id" uuid NOT NULL,
	"extractor" text NOT NULL,
	"version" integer NOT NULL,
	"page_no" integer NOT NULL,
	"text" text NOT NULL,
	"flags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_extractions_pk" PRIMARY KEY("document_id","extractor","version","page_no")
);
--> statement-breakpoint
ALTER TABLE "page_extractions" ADD CONSTRAINT "page_extractions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;