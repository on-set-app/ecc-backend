-- Admin back-office sign-in: email + password. NULL for talent/producer rows.
ALTER TABLE "User" ADD COLUMN "passwordHash" TEXT;
