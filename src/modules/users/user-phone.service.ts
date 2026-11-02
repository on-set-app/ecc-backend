import { Injectable } from "@nestjs/common";

import { PhoneInUseError } from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

export interface PhoneView {
  readonly phone: string;
  /** Always false since the email-login switch: nothing checks the number. */
  readonly phoneVerified: boolean;
}

// =============================================================================
// The onboarding phone field (2026-11-02). Talents and producers sign in by
// email; the phone is a contact detail typed during onboarding. It is NOT
// SMS-verified, so every write clears phoneVerifiedAt, and it stays hidden
// from the other side until a booking is ACCEPTED (no counterpart view
// selects User.phone).
// =============================================================================
@Injectable()
export class UserPhoneService {
  constructor(private readonly prisma: PrismaService) {}

  async setPhone(userId: string, phone: string): Promise<PhoneView> {
    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: { phone, phoneVerifiedAt: null },
      });
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") {
        throw new PhoneInUseError(
          "Phone number in use",
          "This number is already on another ON-SET account. Contact support if it is yours.",
        );
      }
      throw err;
    }
    return { phone, phoneVerified: false };
  }
}
