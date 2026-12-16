-- Road-snapped GPS routes for finished periods (see GpsRouteCache)
CREATE TABLE "gps_route_cache" (
    "key" TEXT NOT NULL,
    "segments" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gps_route_cache_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "gps_route_cache_created_at_idx" ON "gps_route_cache"("created_at");
