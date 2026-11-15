CREATE TABLE "DiditVerification" (
 "id" TEXT NOT NULL, "verificationId" TEXT NOT NULL, "sessionId" TEXT,
 "environment" TEXT NOT NULL, "workflowId" TEXT NOT NULL, "language" TEXT NOT NULL,
 "sessionUrl" TEXT, "linkExpiresAt" TIMESTAMP(3), "providerStatus" TEXT NOT NULL DEFAULT 'Not Started',
 "syncedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DiditVerification_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "DiditVerification_verificationId_fkey" FOREIGN KEY ("verificationId") REFERENCES "Verification"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DiditVerification_verificationId_key" ON "DiditVerification"("verificationId");
CREATE UNIQUE INDEX "DiditVerification_sessionId_key" ON "DiditVerification"("sessionId");
