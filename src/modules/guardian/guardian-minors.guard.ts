import { type CanActivate, Injectable } from "@nestjs/common";

import { AccountTypeUnavailableError } from "../../common/errors/domain-errors";

import { GuardianMinors } from "./guardian-minors";

/**
 * UX phase B7: routes that exist only for guardian accounts. With the switch
 * off they answer as POST /v1/auth/account-type answers GUARDIAN (403
 * ACCOUNT_TYPE_UNAVAILABLE), before the body is read. Runs after the global
 * guards, so 401 and the role checks come first.
 */
@Injectable()
export class GuardianMinorsGuard implements CanActivate {
  constructor(private readonly guardianMinors: GuardianMinors) {}

  canActivate(): boolean {
    if (this.guardianMinors.isOn()) return true;
    throw new AccountTypeUnavailableError(
      "Account type not available",
      "Parent or guardian accounts are not open yet.",
      { type: "GUARDIAN" },
    );
  }
}
