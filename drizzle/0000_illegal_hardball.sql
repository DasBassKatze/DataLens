CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`seen_at` integer NOT NULL,
	`model` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `csrf_tokens` (
	`hash` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `datasets` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`title` text NOT NULL,
	`head` text NOT NULL,
	`policy` text NOT NULL,
	`policy_revision` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`dataset_id` text NOT NULL,
	`operation` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`dataset_id` text NOT NULL,
	`base_version` text NOT NULL,
	`policy_revision` integer NOT NULL,
	`payload` text NOT NULL,
	`result` text,
	`status` text NOT NULL,
	`lease_hash` text,
	`lease_until` integer,
	`attempts` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`dataset_id` text NOT NULL,
	`base_version` text NOT NULL,
	`policy_revision` integer NOT NULL,
	`result_version` text NOT NULL,
	`blob_key` text NOT NULL,
	`bytes` integer NOT NULL,
	`row_count` integer NOT NULL,
	`column_count` integer NOT NULL,
	`plan` text NOT NULL,
	`diff` text NOT NULL,
	`token_hash` text NOT NULL,
	`status` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `quotas` (
	`owner` text PRIMARY KEY NOT NULL,
	`bytes` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rate_buckets` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`hash` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`blob_key` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`sheets` text NOT NULL,
	`bytes` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE TABLE `versions` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`owner` text NOT NULL,
	`blob_key` text NOT NULL,
	`bytes` integer NOT NULL,
	`row_count` integer NOT NULL,
	`column_count` integer NOT NULL,
	`summary` text NOT NULL,
	`created_at` integer NOT NULL
);
