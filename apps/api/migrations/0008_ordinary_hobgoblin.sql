CREATE TABLE `agent_calls` (
	`jobId` text NOT NULL,
	`key` text NOT NULL,
	`ordinal` integer NOT NULL,
	`status` text NOT NULL,
	`billed` integer DEFAULT false NOT NULL,
	`estimated` integer DEFAULT true NOT NULL,
	`inputTokens` integer NOT NULL,
	`cachedTokens` integer NOT NULL,
	`outputTokens` integer DEFAULT 0 NOT NULL,
	`costMicros` integer DEFAULT 0 NOT NULL,
	`reservedMicros` integer NOT NULL,
	`failure` text,
	`providerRequestId` text,
	`startedAt` integer NOT NULL,
	`finishedAt` integer,
	PRIMARY KEY(`jobId`, `key`),
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_order` ON `agent_calls` (`jobId`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_running` ON `agent_calls` (`jobId`) WHERE status='running';--> statement-breakpoint
CREATE INDEX `agent_day` ON `agent_calls` (`startedAt`);--> statement-breakpoint
CREATE TABLE `agent_turns` (
	`jobId` text PRIMARY KEY NOT NULL,
	`feature` text NOT NULL,
	`ceilingCredits` integer NOT NULL,
	`closingAt` integer,
	`outcome` text,
	`expiresAt` integer NOT NULL,
	FOREIGN KEY (`jobId`) REFERENCES `ai_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agent_expiry` ON `agent_turns` (`expiresAt`);