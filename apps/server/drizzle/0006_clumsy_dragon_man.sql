ALTER TABLE "workflow_runs" ADD COLUMN "template" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "blueprint_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD COLUMN "blueprint_json" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD COLUMN "deslop_report_json" jsonb;