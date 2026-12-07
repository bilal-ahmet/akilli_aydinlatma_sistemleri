ALTER TABLE "devices" ADD COLUMN "last_commission" jsonb;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "last_commission_at" timestamp with time zone;