import { AccountTypeUnavailableError } from "../../common/errors/domain-errors";
import type { AppConfigService } from "../../config/config.service";

import { FeaturesController } from "./features.controller";
import { GuardianMinors } from "./guardian-minors";
import { GuardianMinorsGuard } from "./guardian-minors.guard";

// =============================================================================
// UX phase B7: the switch as services, the guard and the features read it.
// =============================================================================

describe("UX phase B7: GuardianMinors", () => {
  it("reads the config on every call", () => {
    const config = { guardianMinors: { enabled: false } };
    const flag = new GuardianMinors(config as unknown as AppConfigService);
    expect(flag.isOn()).toBe(false);
    config.guardianMinors = { enabled: true };
    expect(flag.isOn()).toBe(true);
  });
});

describe("UX phase B7: GuardianMinorsGuard", () => {
  it("lets the request through with the switch on", () => {
    expect(
      new GuardianMinorsGuard(GuardianMinors.fixed(true)).canActivate(),
    ).toBe(true);
  });

  it("answers ACCOUNT_TYPE_UNAVAILABLE for GUARDIAN with the switch off", () => {
    let thrown: unknown;
    try {
      new GuardianMinorsGuard(GuardianMinors.fixed(false)).canActivate();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AccountTypeUnavailableError);
    expect(thrown).toMatchObject({ status: 403, params: { type: "GUARDIAN" } });
  });
});

describe("UX phase B7: FeaturesController", () => {
  it.each([true, false])("guardianMinors is the switch (%s)", (on) => {
    expect(new FeaturesController(GuardianMinors.fixed(on)).features()).toEqual(
      { guardianMinors: on },
    );
  });
});
