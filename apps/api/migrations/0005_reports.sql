CREATE TABLE `report_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`ruleId` text NOT NULL,
	`period` text NOT NULL,
	`reason` text NOT NULL,
	`limitMicros` integer NOT NULL,
	`confirmed` integer NOT NULL,
	`estimated` integer NOT NULL,
	`pending` integer NOT NULL,
	`missing` integer NOT NULL,
	`active` integer NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ruleId`) REFERENCES `report_rules`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_alert_once` ON `report_alerts` (`appId`,`ruleId`,`period`,`reason`,`limitMicros`);--> statement-breakpoint
CREATE TABLE `report_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`jobId` text NOT NULL,
	`actor` text NOT NULL,
	`reason` text NOT NULL,
	`reference` text NOT NULL,
	`previous` integer,
	`actualMicros` integer NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_reference` ON `report_changes` (`appId`,`jobId`,`reference`);--> statement-breakpoint
CREATE TABLE `report_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`scope` text NOT NULL,
	`target` text NOT NULL,
	`cycle` text NOT NULL,
	`limitMicros` integer NOT NULL,
	`enabled` integer NOT NULL,
	`actor` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_scope` ON `report_rules` (`appId`,`cycle`,`scope`,`target`);