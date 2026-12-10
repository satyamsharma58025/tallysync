ALTER TABLE "connections" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "circuit_open_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "max_concurrent" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "rate_limit_per_minute" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_max_concurrent_check" CHECK ("connections"."max_concurrent" > 0);--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_rate_limit_check" CHECK ("connections"."rate_limit_per_minute" > 0);