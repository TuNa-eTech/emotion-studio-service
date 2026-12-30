CREATE TABLE `manual_sale_finance` (
	`appId` text NOT NULL,
	`requestKey` text PRIMARY KEY NOT NULL,
	`vndPerUsd` integer,
	`feeMinor` integer,
	`revision` integer NOT NULL,
	`actor` text NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requestKey`) REFERENCES `manual_grants`(`requestKey`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "manual_sale_fx" CHECK("manual_sale_finance"."vndPerUsd" IS NULL OR "manual_sale_finance"."vndPerUsd" BETWEEN 1000 AND 1000000),
	CONSTRAINT "manual_sale_fee" CHECK("manual_sale_finance"."feeMinor" IS NULL OR "manual_sale_finance"."feeMinor" >= 0),
	CONSTRAINT "manual_sale_revision" CHECK("manual_sale_finance"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE `manual_sale_finance_changes` (
	`appId` text NOT NULL,
	`requestKey` text NOT NULL,
	`vndPerUsd` integer,
	`feeMinor` integer,
	`revision` integer NOT NULL,
	`actor` text NOT NULL,
	`updatedAt` integer NOT NULL,
	`previousRate` integer,
	`previousFee` integer,
	`reason` text NOT NULL,
	PRIMARY KEY(`requestKey`, `revision`),
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requestKey`) REFERENCES `manual_grants`(`requestKey`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `trial_spend` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`providerAccountId` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`kind` text NOT NULL,
	`externalId` text,
	`estimatedMicros` integer,
	`actualMicros` integer,
	`status` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `trial_period` ON `trial_spend` (`appId`,`createdAt`);