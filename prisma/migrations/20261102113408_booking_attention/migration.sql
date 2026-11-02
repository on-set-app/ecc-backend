-- CreateTable
CREATE TABLE "BookingAttention" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "BookingAttention_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookingAttention_bookingId_key" ON "BookingAttention"("bookingId");

-- CreateIndex
CREATE INDEX "BookingAttention_resolvedAt_createdAt_idx" ON "BookingAttention"("resolvedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "BookingAttention" ADD CONSTRAINT "BookingAttention_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
