DROP INDEX `model_approval`;--> statement-breakpoint
ALTER TABLE `model_approvals` ADD `mapping` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `model_approval` ON `model_approvals` (`providerAccountId`,`model`,`capability`,`mapping`);