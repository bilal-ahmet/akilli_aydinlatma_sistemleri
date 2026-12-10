CREATE TABLE "dali_products" (
	"gtin" varchar(20) PRIMARY KEY NOT NULL,
	"brand" varchar(100) NOT NULL,
	"model" varchar(150) NOT NULL,
	"part_number" varchar(60),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "fixtures" ADD COLUMN "identity" jsonb;--> statement-breakpoint
ALTER TABLE "fixtures" ADD COLUMN "identity_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixtures" ADD COLUMN "previous_serial" varchar(30);--> statement-breakpoint
ALTER TABLE "fixtures" ADD COLUMN "driver_changed_at" timestamp with time zone;