CREATE TABLE `billing_adjustments` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`kind` text NOT NULL,
	`polarId` text NOT NULL,
	`polarModifiedAt` text NOT NULL,
	`orderId` text NOT NULL,
	`polarDisputeId` text,
	`status` text NOT NULL,
	`reason` text,
	`amountCents` integer NOT NULL,
	`taxCents` integer NOT NULL,
	`feeCents` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`orderId`) REFERENCES `billing_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_adjustments_polar_idx` ON `billing_adjustments` (`environment`,`kind`,`polarId`);--> statement-breakpoint
CREATE INDEX `billing_adjustments_order_idx` ON `billing_adjustments` (`orderId`);--> statement-breakpoint
CREATE TABLE `billing_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text,
	`environment` text NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`targetId` text,
	`reason` text NOT NULL,
	`detail` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `billing_audit_app_idx` ON `billing_audit` (`appId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `billing_checkouts` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`environment` text NOT NULL,
	`organizationId` text NOT NULL,
	`userId` text NOT NULL,
	`requestKey` text NOT NULL,
	`kind` text NOT NULL,
	`offerId` text NOT NULL,
	`productId` text NOT NULL,
	`units` integer,
	`minUnits` integer,
	`maxUnits` integer,
	`unitPriceCents` integer NOT NULL,
	`unitCredits` integer NOT NULL,
	`status` text DEFAULT 'creating' NOT NULL,
	`polarCheckoutId` text,
	`url` text,
	`polarModifiedAt` text,
	`expiresAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`offerId`) REFERENCES `billing_offers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_checkouts_request_idx` ON `billing_checkouts` (`appId`,`environment`,`userId`,`requestKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_checkouts_polar_idx` ON `billing_checkouts` (`environment`,`polarCheckoutId`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_checkouts_open_pro_idx` ON `billing_checkouts` (`appId`,`environment`,`userId`) WHERE kind = 'pro' AND status IN ('creating', 'open', 'processing');--> statement-breakpoint
CREATE INDEX `billing_checkouts_created_idx` ON `billing_checkouts` (`appId`,`environment`,`createdAt`);--> statement-breakpoint
CREATE TABLE `billing_events` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`organizationId` text NOT NULL,
	`appId` text,
	`key` text NOT NULL,
	`source` text NOT NULL,
	`type` text NOT NULL,
	`polarId` text,
	`body` text NOT NULL,
	`signature` text,
	`signedAt` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`nextAttemptAt` integer NOT NULL,
	`lockedUntil` integer,
	`error` text,
	`receivedAt` integer NOT NULL,
	`processedAt` integer,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_events_key_idx` ON `billing_events` (`environment`,`key`);--> statement-breakpoint
CREATE INDEX `billing_events_due_idx` ON `billing_events` (`status`,`nextAttemptAt`);--> statement-breakpoint
CREATE INDEX `billing_events_app_idx` ON `billing_events` (`appId`,`environment`,`receivedAt`);--> statement-breakpoint
CREATE INDEX `billing_events_polar_idx` ON `billing_events` (`environment`,`polarId`);--> statement-breakpoint
CREATE TABLE `billing_fee_revisions` (
	`orderId` text NOT NULL,
	`polarModifiedAt` text NOT NULL,
	`feeCents` integer NOT NULL,
	`observedAt` integer NOT NULL,
	PRIMARY KEY(`orderId`, `polarModifiedAt`),
	FOREIGN KEY (`orderId`) REFERENCES `billing_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `billing_issues` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`appId` text,
	`orderId` text,
	`eventId` text,
	`polarId` text,
	`message` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolution` text,
	`resolvedBy` text,
	`resolvedAt` integer,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`orderId`) REFERENCES `billing_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`eventId`) REFERENCES `billing_events`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_issues_key_idx` ON `billing_issues` (`environment`,`key`);--> statement-breakpoint
CREATE INDEX `billing_issues_status_idx` ON `billing_issues` (`status`,`createdAt`);--> statement-breakpoint
CREATE TABLE `billing_offers` (
	`id` text PRIMARY KEY NOT NULL,
	`appId` text NOT NULL,
	`environment` text NOT NULL,
	`version` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`organizationId` text NOT NULL,
	`values` text NOT NULL,
	`updatedBy` text NOT NULL,
	`reason` text NOT NULL,
	`publishedBy` text,
	`publishedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_offers_version_idx` ON `billing_offers` (`appId`,`environment`,`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_offers_published_idx` ON `billing_offers` (`appId`,`environment`) WHERE status = 'published';--> statement-breakpoint
CREATE TABLE `billing_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`organizationId` text NOT NULL,
	`polarOrderId` text NOT NULL,
	`polarModifiedAt` text NOT NULL,
	`appId` text,
	`userId` text,
	`checkoutId` text,
	`offerId` text,
	`kind` text,
	`polarSubscriptionId` text,
	`polarCustomerId` text NOT NULL,
	`productId` text,
	`billingReason` text NOT NULL,
	`status` text NOT NULL,
	`paid` integer NOT NULL,
	`currency` text NOT NULL,
	`units` integer,
	`subtotalCents` integer NOT NULL,
	`discountCents` integer NOT NULL,
	`netCents` integer NOT NULL,
	`taxCents` integer NOT NULL,
	`totalCents` integer NOT NULL,
	`refundedCents` integer NOT NULL,
	`refundedTaxCents` integer NOT NULL,
	`feeCents` integer,
	`fulfillment` text DEFAULT 'waiting' NOT NULL,
	`credits` integer DEFAULT 0 NOT NULL,
	`reversalTarget` integer DEFAULT 0 NOT NULL,
	`reversedCredits` integer DEFAULT 0 NOT NULL,
	`lotFrozen` integer DEFAULT false NOT NULL,
	`periodStart` integer,
	`periodEnd` integer,
	`polarCreatedAt` integer NOT NULL,
	`paidAt` integer,
	`grantedAt` integer,
	`checkedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`checkoutId`) REFERENCES `billing_checkouts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`offerId`) REFERENCES `billing_offers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "billing_orders_reversed_check" CHECK("billing_orders"."reversedCredits" >= 0 AND "billing_orders"."reversedCredits" <= "billing_orders"."credits")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_orders_polar_idx` ON `billing_orders` (`environment`,`polarOrderId`);--> statement-breakpoint
CREATE INDEX `billing_orders_app_idx` ON `billing_orders` (`appId`,`environment`,`polarCreatedAt`);--> statement-breakpoint
CREATE INDEX `billing_orders_user_idx` ON `billing_orders` (`userId`,`polarCreatedAt`);--> statement-breakpoint
CREATE INDEX `billing_orders_subscription_idx` ON `billing_orders` (`environment`,`polarSubscriptionId`);--> statement-breakpoint
CREATE TABLE `billing_periods` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`polarSubscriptionId` text NOT NULL,
	`orderId` text NOT NULL,
	`startsAt` integer NOT NULL,
	`endsAt` integer NOT NULL,
	`endedAt` integer,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`orderId`) REFERENCES `billing_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_periods_orderId_unique` ON `billing_periods` (`orderId`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_periods_start_idx` ON `billing_periods` (`environment`,`polarSubscriptionId`,`startsAt`);--> statement-breakpoint
CREATE TABLE `billing_settings` (
	`appId` text NOT NULL,
	`environment` text NOT NULL,
	`salesEnabled` integer DEFAULT false NOT NULL,
	`updatedBy` text NOT NULL,
	`updatedAt` integer NOT NULL,
	PRIMARY KEY(`appId`, `environment`),
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `billing_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`organizationId` text NOT NULL,
	`polarSubscriptionId` text NOT NULL,
	`polarModifiedAt` text NOT NULL,
	`polarCustomerId` text NOT NULL,
	`appId` text NOT NULL,
	`userId` text NOT NULL,
	`checkoutId` text NOT NULL,
	`offerId` text NOT NULL,
	`status` text NOT NULL,
	`cancelAtPeriodEnd` integer NOT NULL,
	`periodStart` integer NOT NULL,
	`periodEnd` integer NOT NULL,
	`endedAt` integer,
	`checkedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`appId`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`checkoutId`) REFERENCES `billing_checkouts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`offerId`) REFERENCES `billing_offers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_subscriptions_polar_idx` ON `billing_subscriptions` (`environment`,`polarSubscriptionId`);--> statement-breakpoint
CREATE INDEX `billing_subscriptions_user_idx` ON `billing_subscriptions` (`appId`,`userId`);--> statement-breakpoint
CREATE TABLE `billing_sync` (
	`environment` text NOT NULL,
	`scope` text DEFAULT '' NOT NULL,
	`resource` text NOT NULL,
	`syncedUntil` integer,
	`page` integer DEFAULT 1 NOT NULL,
	`startedAt` integer,
	`lockedUntil` integer,
	`finishedAt` integer,
	PRIMARY KEY(`environment`, `scope`, `resource`)
);
