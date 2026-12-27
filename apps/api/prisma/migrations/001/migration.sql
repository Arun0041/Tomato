-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN');

-- CreateEnum
CREATE TYPE "Status" AS ENUM ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "Decision" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'REJECTED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT,
    "password" TEXT,
    "role" "Role" NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restaurants" (
    "id" UUID NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "riders" (
    "id" UUID NOT NULL,
    "capacity" INTEGER NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "occupied" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "riders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "total" INTEGER NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "status" "Status" NOT NULL DEFAULT 'PLACED',
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ready_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_try" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_history" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "status" "Status" NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_offers" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "rider_id" UUID NOT NULL,
    "status" "Decision" NOT NULL DEFAULT 'PENDING',
    "distance" DOUBLE PRECISION NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT clock_timestamp(),
    "expires" TIMESTAMP(3) NOT NULL,
    "accepted" TIMESTAMP(3),

    CONSTRAINT "dispatch_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignments" (
    "order_id" UUID NOT NULL,
    "rider_id" UUID NOT NULL,
    "offer_id" UUID NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "payments" (
    "order_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "order_id" UUID NOT NULL,
    "hash" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "customer_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "order_id" UUID NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("customer_id","key")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delay_incidents" (
    "order_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delay_incidents_pkey" PRIMARY KEY ("order_id","reason")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "orders_status_next_try_idx" ON "orders"("status", "next_try");

-- CreateIndex
CREATE INDEX "orders_customer_id_idx" ON "orders"("customer_id");

-- CreateIndex
CREATE INDEX "orders_created_idx" ON "orders"("created");

-- CreateIndex
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_status_history_order_id_status_key" ON "order_status_history"("order_id", "status");

-- CreateIndex
CREATE INDEX "dispatch_offers_rider_id_status_idx" ON "dispatch_offers"("rider_id", "status");

-- CreateIndex
CREATE INDEX "dispatch_offers_order_id_expires_idx" ON "dispatch_offers"("order_id", "expires");

-- CreateIndex
CREATE INDEX "dispatch_offers_status_expires_idx" ON "dispatch_offers"("status", "expires");

-- CreateIndex
CREATE UNIQUE INDEX "assignments_offer_id_key" ON "assignments"("offer_id");

-- CreateIndex
CREATE INDEX "assignments_rider_id_active_idx" ON "assignments"("rider_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_order_id_key" ON "idempotency_keys"("order_id");

-- CreateIndex
CREATE INDEX "outbox_events_due_idx" ON "outbox_events"("due");
CREATE UNIQUE INDEX one_pending ON dispatch_offers(order_id) WHERE status='PENDING';
ALTER TABLE riders ADD CHECK (reserved >= 0 AND occupied >= 0 AND capacity > 0 AND reserved + occupied <= capacity);
ALTER TABLE orders ADD CHECK (total > 0 AND (paid OR status IN ('PLACED','CANCELLED')));
ALTER TABLE dispatch_offers ADD CHECK ((status='ACCEPTED') = (accepted IS NOT NULL) AND (accepted IS NULL OR accepted < expires));
ALTER TABLE order_items ADD CHECK (quantity > 0 AND price >= 0);
ALTER TABLE restaurants ADD FOREIGN KEY (id) REFERENCES users(id);
ALTER TABLE riders ADD FOREIGN KEY (id) REFERENCES users(id);
ALTER TABLE orders ADD FOREIGN KEY (customer_id) REFERENCES users(id);
ALTER TABLE idempotency_keys ADD FOREIGN KEY (customer_id) REFERENCES users(id);
ALTER TABLE orders ADD FOREIGN KEY (restaurant_id) REFERENCES restaurants(id);
ALTER TABLE order_items ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE order_status_history ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE dispatch_offers ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE assignments ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE payments ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE webhook_events ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE idempotency_keys ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE outbox_events ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE delay_incidents ADD FOREIGN KEY (order_id) REFERENCES orders(id);
ALTER TABLE assignments ADD FOREIGN KEY (rider_id) REFERENCES riders(id);
ALTER TABLE dispatch_offers ADD FOREIGN KEY (rider_id) REFERENCES riders(id);
ALTER TABLE assignments ADD FOREIGN KEY (offer_id) REFERENCES dispatch_offers(id);
