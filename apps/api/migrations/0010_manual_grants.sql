CREATE TABLE `manual_grants` (
	`requestKey` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`userId` text,
	`recipientId` text,
	`receivedAt` integer,
	`cancelledAt` integer,
	`cancelledBy` text,
	`email` text NOT NULL,
	`license` text,
	`credits` integer NOT NULL,
	`payment` text,
	`referenceKey` text,
	`note` text NOT NULL,
	`actor` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recipientId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "manual_grants_amount" CHECK("manual_grants"."credits" BETWEEN 0 AND 10000000 AND ("manual_grants"."license" IS NOT NULL OR "manual_grants"."credits" > 0)),
	CONSTRAINT "manual_grants_payment" CHECK(("manual_grants"."payment" IS NULL) = ("manual_grants"."referenceKey" IS NULL)),
	CONSTRAINT "manual_grants_state" CHECK((recipientId IS NULL) = (receivedAt IS NULL)
      AND (cancelledAt IS NULL) = (cancelledBy IS NULL)
      AND (cancelledAt IS NULL OR receivedAt IS NULL)
      AND (userId IS NULL OR recipientId IS userId))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `manual_grants_reference` ON `manual_grants` (`appId`,`referenceKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `manual_grants_pending_license` ON `manual_grants` (`appId`,`email`) WHERE license IS NOT NULL AND receivedAt IS NULL AND cancelledAt IS NULL;--> statement-breakpoint
CREATE INDEX `manual_grants_app` ON `manual_grants` (`appId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `manual_grants_email` ON `manual_grants` (`appId`,`email`);