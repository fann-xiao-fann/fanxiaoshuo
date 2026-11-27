CREATE TABLE "story_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"entry_type" varchar(32) NOT NULL,
	"entity_name" varchar(120) NOT NULL,
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"evidence" text DEFAULT '' NOT NULL,
	"last_chapter_id" uuid,
	"last_chapter_title" varchar(120) DEFAULT '' NOT NULL,
	"source" varchar(16) DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chapter_summaries" ADD COLUMN "embedding" vector;--> statement-breakpoint
ALTER TABLE "chapter_summaries" ADD COLUMN "embedding_model_ref" text;--> statement-breakpoint
ALTER TABLE "llm_models" ADD COLUMN "model_kind" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD COLUMN "audit_report_json" jsonb;--> statement-breakpoint
ALTER TABLE "story_ledger_entries" ADD CONSTRAINT "story_ledger_entries_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_ledger_entries" ADD CONSTRAINT "story_ledger_entries_last_chapter_id_chapters_id_fk" FOREIGN KEY ("last_chapter_id") REFERENCES "public"."chapters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "story_ledger_book_type_entity_unique" ON "story_ledger_entries" USING btree ("book_id","entry_type","entity_name");--> statement-breakpoint
CREATE INDEX "story_ledger_book_type_status_idx" ON "story_ledger_entries" USING btree ("book_id","entry_type","status");