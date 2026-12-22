import type { PrismaService } from "../../infra/prisma/prisma.service";

import {
  AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS,
  countAuthRateLimit,
  refundAuthRateLimit,
} from "./auth-rate-limit";
import {
  CODE_GUESS_FAILURES_PER_DAY,
  CODE_GUESS_FAILURES_PER_HOUR,
  RATE_LIMIT_SCOPES,
} from "./otp/otp.constants";

// =============================================================================
// UX phase B1 — the wrong-code budget of an address.
// -----------------------------------------------------------------------------
// Each code allows MAX_CODE_ATTEMPTS guesses, and every send makes a new code,
// so the send limits alone would let a caller guess again after each send.
// This budget counts wrong guesses per ADDRESS instead, whatever the code
// (login code, password reset code, email verification code) and however
// many were sent: CODE_GUESS_FAILURES_PER_HOUR in one hour and
// CODE_GUESS_FAILURES_PER_DAY in 24 hours (AuthRateLimit rows, which a send
// never touches).
//
// A check takes a slot in both windows BEFORE it compares (as the password
// login's failure budget does), so parallel checks cannot overrun it. A check
// that was not a wrong guess (right code, no live code) gives both slots back;
// a wrong guess keeps them. Once either window is full, the check is refused
// before the code is looked at, with the caller's own wrong-code answer: the
// budget is never named, so it tells nobody whether the address has an
// account or a live code. A refused check gives its slots back too: only
// real wrong guesses count.
// =============================================================================

type Db = Pick<PrismaService, "$queryRaw" | "$executeRaw">;

export interface CodeGuess {
  /** False when the budget is spent: answer as a wrong code, check nothing. */
  readonly allowed: boolean;
  /** The check was not a wrong guess: give the slots back. */
  readonly giveBack: () => Promise<void>;
}

export async function takeCodeGuess(
  db: Db,
  email: string,
  now: Date,
): Promise<CodeGuess> {
  const address = email.trim().toLowerCase();
  const hourKey = `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${address}`;
  const dayKey = `${RATE_LIMIT_SCOPES.CODE_GUESS_DAY}:${address}`;
  const hour = await countAuthRateLimit(db, hourKey, now);
  const day = await countAuthRateLimit(
    db,
    dayKey,
    now,
    AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS,
  );
  const giveBack = async () => {
    await refundAuthRateLimit(db, hourKey);
    await refundAuthRateLimit(db, dayKey);
  };
  if (
    hour.count > CODE_GUESS_FAILURES_PER_HOUR ||
    day.count > CODE_GUESS_FAILURES_PER_DAY
  ) {
    await giveBack();
    return { allowed: false, giveBack: async () => undefined };
  }
  return { allowed: true, giveBack };
}
