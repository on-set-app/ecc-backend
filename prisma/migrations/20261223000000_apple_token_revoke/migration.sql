-- Sign in with Apple disconnect: Apple's refresh token for an Apple identity
-- (from the sign-in's authorization code) and the client id it was issued to,
-- revoked and cleared when the account is deleted. Two nullable columns; no
-- existing row changes.
ALTER TABLE "AuthIdentity" ADD COLUMN "appleClientId" TEXT,
ADD COLUMN "appleRefreshToken" TEXT;
