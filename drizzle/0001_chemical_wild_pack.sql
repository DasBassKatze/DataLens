CREATE INDEX `csrf_expiry` ON `csrf_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `datasets_owner` ON `datasets` (`owner`);--> statement-breakpoint
CREATE INDEX `events_owner_dataset` ON `events` (`owner`,`dataset_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `jobs_claim` ON `jobs` (`status`,`expires_at`,`lease_until`);--> statement-breakpoint
CREATE INDEX `jobs_owner` ON `jobs` (`owner`,`dataset_id`);--> statement-breakpoint
CREATE INDEX `proposals_owner_expiry` ON `proposals` (`owner`,`expires_at`);--> statement-breakpoint
CREATE INDEX `rates_expiry` ON `rate_buckets` (`expires_at`);--> statement-breakpoint
CREATE INDEX `sessions_expiry` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `uploads_owner_expiry` ON `uploads` (`owner`,`expires_at`);--> statement-breakpoint
CREATE INDEX `versions_owner_dataset` ON `versions` (`owner`,`dataset_id`,`created_at`);