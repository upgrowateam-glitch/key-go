-- Temporary holds: a customer who is booking a car keeps it for a few minutes (10, refreshed at each step, at most
-- 30) so no one else can take the same car for the same dates meanwhile. Expired holds are ignored and cleared.
CREATE TABLE "vehicle_holds" (
    "id" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "pickup_at" TIMESTAMP(3) NOT NULL,
    "return_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "max_until" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_holds_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "vehicle_holds_vehicle_id_expires_at_idx" ON "vehicle_holds"("vehicle_id", "expires_at");
CREATE INDEX "vehicle_holds_customer_id_idx" ON "vehicle_holds"("customer_id");
