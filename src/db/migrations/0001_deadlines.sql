ALTER TABLE "deliveries" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
UPDATE "deliveries" SET "expires_at" = "created_at" + interval '7 days';--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "max_age_seconds" integer DEFAULT 604800 NOT NULL;--> statement-breakpoint
CREATE INDEX "deliveries_pending_expiry" ON "deliveries" USING btree ("expires_at") WHERE "deliveries"."status" = 'pending';--> statement-breakpoint
UPDATE "attempts" SET "outcome" = 'timeout' WHERE "outcome" = 'expired';
