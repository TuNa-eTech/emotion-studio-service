CREATE TABLE `agent_tests` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`actor` text NOT NULL,
	`provider` text NOT NULL,
	`providerAccountId` text NOT NULL,
	`model` text NOT NULL,
	`mapping` text NOT NULL,
	`checks` text NOT NULL,
	`costMicros` integer DEFAULT 0 NOT NULL,
	`reservedMicros` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`finishedAt` integer,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agent_test_day` ON `agent_tests` (`appId`,`createdAt`);--> statement-breakpoint
ALTER TABLE `agent_calls` ADD `httpStatus` integer;--> statement-breakpoint
ALTER TABLE `agent_turns` ADD `costMicros` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE agent_turns SET costMicros = (SELECT coalesce(sum(costMicros),0) FROM agent_calls WHERE agent_calls.jobId=agent_turns.jobId);
