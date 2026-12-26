CREATE TABLE `model_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`providerAccountId` text NOT NULL,
	`model` text NOT NULL,
	`capability` text NOT NULL,
	`actor` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`providerAccountId`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `model_approval` ON `model_approvals` (`providerAccountId`,`model`,`capability`);--> statement-breakpoint
ALTER TABLE `provider_accounts` ADD `baseUrl` text;