import type { ArgumentMetadata } from "@nestjs/common";

import {
  CodedValidationError,
  ValidationError,
} from "../../common/errors/app-error";
import { GuardianMinors } from "../guardian/guardian-minors";

import { AddRoleBodyPipe, UpdateRoleBodyPipe } from "./role-body.pipe";

// =============================================================================
// UX phase B7: role write bodies with the GUARDIAN_MINORS switch. Off, the
// pipes are AddRoleInput / UpdateRoleInput exactly; on, a body for minors
// keeps every other rule and leaves the age rules to ProjectService.
// =============================================================================

const META: ArgumentMetadata = { type: "body" };

const ROLE = {
  title: "Lead",
  gender: "MALE",
  category: "ACTOR",
  payStatus: "PAID",
  description: "A long enough role description.",
} as const;

function errorOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected the pipe to refuse");
}

describe("UX phase B7: AddRoleBodyPipe", () => {
  const off = new AddRoleBodyPipe(GuardianMinors.fixed(false));
  const on = new AddRoleBodyPipe(GuardianMinors.fixed(true));

  it("switch off: KID is refused as before", () => {
    const err = errorOf(() =>
      off.transform({ ...ROLE, ageGroup: "KID", ageMax: 12 }, META),
    );
    expect(err).toBeInstanceOf(ValidationError);
  });

  it("switch off: an under-18 range is ROLE_AGE_BELOW_ADULT as before", () => {
    const err = errorOf(() =>
      off.transform({ ...ROLE, ageMin: 10, ageMax: 12 }, META),
    );
    expect(err).toBeInstanceOf(CodedValidationError);
    expect((err as CodedValidationError).code).toBe("ROLE_AGE_BELOW_ADULT");
  });

  it("switch on: a KID body passes with its ages and the schema defaults", () => {
    const out = on.transform(
      { ...ROLE, ageGroup: "KID", ageMin: 8, ageMax: 12 },
      META,
    );
    expect(out).toMatchObject({
      ...ROLE,
      ageGroup: "KID",
      ageMin: 8,
      ageMax: 12,
      headcount: 1,
      requiredSkills: [],
      dialects: [],
    });
  });

  it("switch on: a KID body keeps every other rule", () => {
    expect(
      errorOf(() =>
        on.transform({ ...ROLE, ageGroup: "KID", title: "" }, META),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      errorOf(() =>
        on.transform({ ...ROLE, ageGroup: "KID", ageMin: 12, ageMax: 8 }, META),
      ),
    ).toBeInstanceOf(ValidationError);
  });

  it("switch on: a body not for minors keeps the adult rule in the schema", () => {
    const err = errorOf(() =>
      on.transform({ ...ROLE, ageMin: 10, ageMax: 12 }, META),
    );
    expect((err as CodedValidationError).code).toBe("ROLE_AGE_BELOW_ADULT");
  });
});

describe("UX phase B7: UpdateRoleBodyPipe", () => {
  const off = new UpdateRoleBodyPipe(GuardianMinors.fixed(false));
  const on = new UpdateRoleBodyPipe(GuardianMinors.fixed(true));

  it("switch off: KID and an under-18 age are refused as before", () => {
    expect(
      errorOf(() => off.transform({ ageGroup: "KID" }, META)),
    ).toBeInstanceOf(ValidationError);
    const err = errorOf(() => off.transform({ ageMin: 12 }, META));
    expect((err as CodedValidationError).code).toBe("ROLE_AGE_BELOW_ADULT");
  });

  it("switch on: ages pass to the service; absent keys stay absent", () => {
    expect(on.transform({ ageGroup: "KID", ageMax: 12 }, META)).toEqual({
      ageGroup: "KID",
      ageMax: 12,
    });
    expect(on.transform({ title: "New title" }, META)).toEqual({
      title: "New title",
    });
    expect(on.transform({ ageMin: null }, META)).toEqual({ ageMin: null });
  });

  it("switch on: the rest of the patch keeps its rules", () => {
    expect(
      errorOf(() => on.transform({ ageGroup: "KID", headcount: 0 }, META)),
    ).toBeInstanceOf(ValidationError);
    expect(errorOf(() => on.transform("nope", META))).toBeInstanceOf(
      ValidationError,
    );
  });
});
