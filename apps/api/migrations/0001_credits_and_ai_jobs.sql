CREATE TABLE `credit_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`userId` text NOT NULL,
	`balance` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "credit_accounts_balance_check" CHECK("credit_accounts"."balance" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_accounts_app_user_idx` ON `credit_accounts` (`appId`,`userId`);--> statement-breakpoint
CREATE TABLE `credit_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`amount` integer NOT NULL,
	`jobId` text,
	`note` text DEFAULT '' NOT NULL,
	`createdBy` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`accountId`) REFERENCES `credit_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_entries_key_unique` ON `credit_entries` (`key`);--> statement-breakpoint
CREATE INDEX `credit_entries_account_idx` ON `credit_entries` (`accountId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `ai_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`requestKey` text NOT NULL,
	`request` text NOT NULL,
	`provider` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`creditsPer1000` integer NOT NULL,
	`heldCredits` integer NOT NULL,
	`chargedCredits` integer,
	`units` integer,
	`providerRequestId` text,
	`resultKey` text,
	`error` text,
	`createdAt` integer NOT NULL,
	`startedAt` integer,
	`finishedAt` integer,
	FOREIGN KEY (`accountId`) REFERENCES `credit_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_jobs_account_request_idx` ON `ai_jobs` (`accountId`,`requestKey`);--> statement-breakpoint
CREATE INDEX `ai_jobs_status_idx` ON `ai_jobs` (`status`,`createdAt`);