CREATE TABLE `batch_guards` (
	`stale` integer NOT NULL,
	CONSTRAINT "studio_stale" CHECK("batch_guards"."stale" = 0)
);
--> statement-breakpoint
CREATE TABLE `credit_lots` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`sourceKey` text NOT NULL,
	`source` text NOT NULL,
	`subscriptionKey` text,
	`offerVersion` text,
	`valueCents` integer DEFAULT 0 NOT NULL,
	`startsAt` integer NOT NULL,
	`expiresAt` integer,
	`revokedAt` integer,
	`frozen` integer DEFAULT false NOT NULL,
	`activated` integer DEFAULT true NOT NULL,
	`amount` integer NOT NULL,
	`remaining` integer NOT NULL,
	`held` integer DEFAULT 0 NOT NULL,
	`spent` integer DEFAULT 0 NOT NULL,
	`expired` integer DEFAULT 0 NOT NULL,
	`reversed` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`accountId`) REFERENCES `credit_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "lot_conservation" CHECK("credit_lots"."amount" > 0 AND "credit_lots"."amount" <= 9007199254740991
    AND "credit_lots"."remaining" >= 0 AND "credit_lots"."spent" >= 0 AND "credit_lots"."expired" >= 0 AND "credit_lots"."held" >= 0 AND "credit_lots"."reversed" >= 0
    AND "credit_lots"."amount" = "credit_lots"."remaining" + "credit_lots"."held" + "credit_lots"."spent" + "credit_lots"."expired" + "credit_lots"."reversed"),
	CONSTRAINT "lot_period" CHECK(("credit_lots"."expiresAt" IS NULL OR "credit_lots"."expiresAt" > "credit_lots"."startsAt")
    AND ("credit_lots"."source" <> 'pro' OR ("credit_lots"."subscriptionKey" IS NOT NULL AND "credit_lots"."expiresAt" IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_lots_sourceKey_unique` ON `credit_lots` (`sourceKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `paid_period_unique` ON `credit_lots` (`subscriptionKey`,`startsAt`);--> statement-breakpoint
CREATE INDEX `lots_owner` ON `credit_lots` (`accountId`,`source`,`expiresAt`);--> statement-breakpoint
CREATE INDEX `lots_expiry` ON `credit_lots` (`expiresAt`,`remaining`);--> statement-breakpoint
CREATE INDEX `lots_pending` ON `credit_lots` (`activated`,`startsAt`);--> statement-breakpoint
CREATE TABLE `job_allocations` (
	`jobId` text NOT NULL,
	`lotId` text NOT NULL,
	`ordinal` integer NOT NULL,
	`held` integer NOT NULL,
	`charged` integer,
	`adjusted` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`jobId`, `lotId`),
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lotId`) REFERENCES `credit_lots`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "allocation_bounds" CHECK("job_allocations"."held" > 0 AND "job_allocations"."adjusted" >= 0 AND
    (("job_allocations"."charged" IS NULL AND "job_allocations"."adjusted" = 0) OR
    ("job_allocations"."charged" IS NOT NULL AND "job_allocations"."charged" BETWEEN "job_allocations"."adjusted" AND "job_allocations"."held")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `allocation_order` ON `job_allocations` (`jobId`,`ordinal`);--> statement-breakpoint
CREATE INDEX `allocations_lot` ON `job_allocations` (`lotId`);--> statement-breakpoint
CREATE TABLE `quota_counters` (
	`lotId` text NOT NULL,
	`kind` text NOT NULL,
	`maximum` integer NOT NULL,
	`used` integer DEFAULT 0 NOT NULL,
	`held` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`lotId`, `kind`),
	FOREIGN KEY (`lotId`) REFERENCES `credit_lots`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "quota_capacity" CHECK("quota_counters"."held" >= 0 AND "quota_counters"."used" >= 0 AND "quota_counters"."held" + "quota_counters"."used" <= "quota_counters"."maximum")
);
--> statement-breakpoint
CREATE TABLE `quota_reservations` (
	`jobId` text PRIMARY KEY NOT NULL,
	`lotId` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lotId`) REFERENCES `credit_lots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quota_period` ON `quota_reservations` (`lotId`,`kind`,`state`);--> statement-breakpoint
CREATE TABLE `ai_quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`requestKey` text,
	`digest` text NOT NULL,
	`version` text NOT NULL,
	`requiredCredits` integer NOT NULL,
	`quality` text NOT NULL,
	`refundPercent` integer NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`accountId`) REFERENCES `credit_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version`) REFERENCES `studio_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_expiry` ON `ai_quotes` (`expiresAt`);--> statement-breakpoint
CREATE TABLE `denied_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`requestKey` text NOT NULL,
	`capability` text NOT NULL,
	`code` text NOT NULL,
	`requiredCredits` integer,
	`availableCredits` integer,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`accountId`) REFERENCES `credit_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `denied_intent` ON `denied_intents` (`accountId`,`requestKey`);--> statement-breakpoint
CREATE INDEX `denied_period` ON `denied_intents` (`createdAt`,`capability`);--> statement-breakpoint
CREATE TABLE `provider_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`environment` text NOT NULL,
	`label` text NOT NULL,
	`provider` text NOT NULL,
	`enabled` integer NOT NULL,
	`revision` integer NOT NULL,
	`secretVersion` text,
	`fingerprint` text,
	`changedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_account_label` ON `provider_accounts` (`appId`,`environment`,`label`);--> statement-breakpoint
CREATE TABLE `secret_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`providerAccountId` text NOT NULL,
	`ciphertext` text NOT NULL,
	`iv` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`providerAccountId`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `secret_history` ON `secret_versions` (`providerAccountId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `studio_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`subject` text NOT NULL,
	`reason` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `studio_audit_lookup` ON `studio_audit` (`appId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `studio_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`scope` text NOT NULL,
	`revision` integer NOT NULL,
	`published` integer NOT NULL,
	`settings` text NOT NULL,
	`actor` text NOT NULL,
	`reason` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `studio_revision` ON `studio_versions` (`appId`,`scope`,`revision`);--> statement-breakpoint
CREATE INDEX `studio_published` ON `studio_versions` (`appId`,`scope`,`published`,`revision`);--> statement-breakpoint
ALTER TABLE `credit_accounts` ADD `revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_entries` ADD `lotId` text;--> statement-breakpoint
ALTER TABLE `credit_entries` ADD `balanceAfter` integer;--> statement-breakpoint
ALTER TABLE `ai_jobs` ADD `snapshot` text;--> statement-breakpoint
ALTER TABLE `ai_jobs` ADD `quoteId` text;--> statement-breakpoint
ALTER TABLE `ai_jobs` ADD `adjustedCredits` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_jobs_quoteId_unique` ON `ai_jobs` (`quoteId`);