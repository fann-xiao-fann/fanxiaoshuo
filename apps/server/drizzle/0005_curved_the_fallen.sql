CREATE TABLE "book_reference_bindings" (
	"book_id" uuid PRIMARY KEY NOT NULL,
	"blueprint_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reference_blueprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference_book_id" uuid,
	"title" varchar(200) NOT NULL,
	"platform_flavor" varchar(32) DEFAULT 'other' NOT NULL,
	"genre" varchar(80) DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"blueprint_json" jsonb NOT NULL,
	"analyzed_chapters" integer DEFAULT 0 NOT NULL,
	"model_ref" varchar(256),
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"estimated_cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reference_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(200) NOT NULL,
	"author" varchar(120) DEFAULT '' NOT NULL,
	"platform" varchar(32) DEFAULT 'other' NOT NULL,
	"genre" varchar(80) DEFAULT '' NOT NULL,
	"tags_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"synopsis" text DEFAULT '' NOT NULL,
	"source_type" varchar(32) NOT NULL,
	"metrics_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"chapter_count" integer DEFAULT 0 NOT NULL,
	"total_word_count" integer DEFAULT 0 NOT NULL,
	"has_blueprint" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reference_chapters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference_book_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"title" varchar(200) NOT NULL,
	"content_text" text DEFAULT '' NOT NULL,
	"word_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "book_reference_bindings" ADD CONSTRAINT "book_reference_bindings_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_reference_bindings" ADD CONSTRAINT "book_reference_bindings_blueprint_id_reference_blueprints_id_fk" FOREIGN KEY ("blueprint_id") REFERENCES "public"."reference_blueprints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_blueprints" ADD CONSTRAINT "reference_blueprints_reference_book_id_reference_books_id_fk" FOREIGN KEY ("reference_book_id") REFERENCES "public"."reference_books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_chapters" ADD CONSTRAINT "reference_chapters_reference_book_id_reference_books_id_fk" FOREIGN KEY ("reference_book_id") REFERENCES "public"."reference_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_reference_bindings_blueprint_idx" ON "book_reference_bindings" USING btree ("blueprint_id");--> statement-breakpoint
CREATE INDEX "reference_blueprints_book_idx" ON "reference_blueprints" USING btree ("reference_book_id");--> statement-breakpoint
CREATE INDEX "reference_blueprints_platform_idx" ON "reference_blueprints" USING btree ("platform_flavor");--> statement-breakpoint
CREATE INDEX "reference_books_platform_idx" ON "reference_books" USING btree ("platform");--> statement-breakpoint
CREATE INDEX "reference_books_updated_idx" ON "reference_books" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reference_chapters_book_index_unique" ON "reference_chapters" USING btree ("reference_book_id","chapter_index");