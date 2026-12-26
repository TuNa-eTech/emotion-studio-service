CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`userId` text NOT NULL,
	`key` text NOT NULL,
	`uploadId` text,
	`state` text NOT NULL,
	`mimeType` text NOT NULL,
	`sizeBytes` integer NOT NULL,
	`metadata` text,
	`createdAt` integer NOT NULL,
	`expiresAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "media_upload_limit" CHECK("media_assets"."sizeBytes" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_assets_key_unique` ON `media_assets` (`key`);--> statement-breakpoint
CREATE INDEX `media_owner` ON `media_assets` (`appId`,`userId`,`expiresAt`);--> statement-breakpoint
CREATE INDEX `media_expiry` ON `media_assets` (`expiresAt`);--> statement-breakpoint
CREATE TABLE `media_job_assets` (
	`jobId` text NOT NULL,
	`position` integer NOT NULL,
	`assetId` text NOT NULL,
	`role` text NOT NULL,
	`sha256` text NOT NULL,
	`durationMs` integer,
	PRIMARY KEY(`jobId`, `position`),
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "media_asset_required" CHECK(length("media_job_assets"."sha256") = 64)
);
--> statement-breakpoint
CREATE INDEX `media_in_use` ON `media_job_assets` (`assetId`,`jobId`);--> statement-breakpoint
CREATE TABLE `media_outputs` (
	`jobId` text NOT NULL,
	`position` integer NOT NULL,
	`key` text NOT NULL,
	`sizeBytes` integer,
	`mimeType` text,
	`metadata` text,
	`extensionMode` text,
	`sourceDurationMs` integer,
	`expiresAt` integer NOT NULL,
	PRIMARY KEY(`jobId`, `position`),
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_outputs_key_unique` ON `media_outputs` (`key`);--> statement-breakpoint
CREATE INDEX `media_output_expiry` ON `media_outputs` (`expiresAt`);--> statement-breakpoint
CREATE TABLE `media_parts` (
	`assetId` text NOT NULL,
	`partNumber` integer NOT NULL,
	`etag` text NOT NULL,
	PRIMARY KEY(`assetId`, `partNumber`),
	FOREIGN KEY (`assetId`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `media_safety` (
	`appId` text PRIMARY KEY NOT NULL,
	`paused` integer NOT NULL,
	`epoch` integer DEFAULT 0 NOT NULL,
	`dailyMicros` integer NOT NULL,
	`unknownCostLimitMicros` integer,
	`maxConcurrent` integer NOT NULL,
	`maxPerMinute` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `media_safety_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`actor` text NOT NULL,
	`reason` text NOT NULL,
	`settings` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `media_steps` (
	`jobId` text PRIMARY KEY NOT NULL,
	`phase` text NOT NULL,
	`outcome` text,
	`lease` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`nextAt` integer,
	`deadline` integer NOT NULL,
	`reason` text,
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `media_due` ON `media_steps` (`nextAt`);--> statement-breakpoint
CREATE TABLE `provider_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`jobId` text NOT NULL,
	`appId` text NOT NULL,
	`provider` text NOT NULL,
	`providerAccountId` text NOT NULL,
	`credentialVersion` text,
	`model` text NOT NULL,
	`externalId` text,
	`format` text NOT NULL,
	`unit` text NOT NULL,
	`units` integer NOT NULL,
	`epoch` integer NOT NULL,
	`budgetMicros` integer NOT NULL,
	`estimatedMicros` integer,
	`actualMicros` integer,
	`source` text,
	`verifiedAt` integer,
	`createdAt` integer NOT NULL,
	`submittedAt` integer,
	`closedAt` integer,
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "media_budget_required" CHECK("provider_calls"."budgetMicros" >= 0),
	CONSTRAINT "media_cost_range" CHECK("provider_calls"."units" > 0 and "provider_calls"."estimatedMicros" >= 0 and "provider_calls"."actualMicros" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_calls_jobId_unique` ON `provider_calls` (`jobId`);--> statement-breakpoint
CREATE UNIQUE INDEX `media_external_ref` ON `provider_calls` (`appId`,`providerAccountId`,`externalId`);--> statement-breakpoint
CREATE INDEX `media_active` ON `provider_calls` (`appId`,`closedAt`);--> statement-breakpoint
CREATE INDEX `media_admitted` ON `provider_calls` (`appId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `media_spend` ON `provider_calls` (`appId`,`submittedAt`);