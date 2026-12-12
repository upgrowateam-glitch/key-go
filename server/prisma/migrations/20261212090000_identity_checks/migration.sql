-- Automatic checks on identity documents (Aadhaar QR signature, licence number, face match).
-- Only the results are kept: no photos, no QR contents, no face numbers.
CREATE TABLE "identity_checks" (
    "id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_checks_pkey" PRIMARY KEY ("id")
);
-- One current result per check
CREATE UNIQUE INDEX "identity_checks_owner_type_owner_id_kind_key" ON "identity_checks"("owner_type", "owner_id", "kind");
