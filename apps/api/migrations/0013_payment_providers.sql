CREATE TABLE `billing_connections` (
	`environment` text NOT NULL,
	`provider` text NOT NULL,
	`accountId` text NOT NULL,
	`apiKey` text NOT NULL,
	`fingerprint` text NOT NULL,
	`webhookId` text,
	`webhookSecret` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`changedBy` text NOT NULL,
	`updatedAt` integer NOT NULL,
	PRIMARY KEY(`environment`, `provider`)
);
--> statement-breakpoint
CREATE TABLE `billing_offer_products` (
	`offerId` text NOT NULL,
	`provider` text NOT NULL,
	`accountId` text NOT NULL,
	`proProductId` text NOT NULL,
	`topUpProductId` text NOT NULL,
	`feeEstimateBps` integer NOT NULL,
	`feeEstimateFixedCents` integer NOT NULL,
	`checkedAt` integer,
	`changedBy` text NOT NULL,
	`updatedAt` integer NOT NULL,
	PRIMARY KEY(`offerId`, `provider`),
	FOREIGN KEY (`offerId`) REFERENCES `billing_offers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `billing_checkouts` ADD `provider` text DEFAULT 'polar' NOT NULL;--> statement-breakpoint
ALTER TABLE `billing_events` ADD `provider` text DEFAULT 'polar' NOT NULL;--> statement-breakpoint
ALTER TABLE `billing_orders` ADD `provider` text DEFAULT 'polar' NOT NULL;--> statement-breakpoint
ALTER TABLE `billing_settings` ADD `activeProvider` text DEFAULT 'polar' NOT NULL;--> statement-breakpoint
ALTER TABLE `billing_subscriptions` ADD `provider` text DEFAULT 'polar' NOT NULL;