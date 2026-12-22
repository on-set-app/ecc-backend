import {
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from "@nestjs/common";
import type { RoleAgeGroup } from "@prisma/client";
import type { ZodSchema, ZodType, ZodTypeDef } from "zod";

import {
  AddRoleInput as AddRoleInputSchema,
  RoleAgeFieldsInput,
  UpdateRoleInput as UpdateRoleInputSchema,
  type AddRoleInput,
  type UpdateRoleInput,
} from "@shared";

import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { GuardianMinors } from "../guardian/guardian-minors";

// =============================================================================
// UX phase B7: role write bodies (POST /projects/:id/roles, PATCH /roles/:id).
// -----------------------------------------------------------------------------
// Switch off, the body is AddRoleInput / UpdateRoleInput exactly as before:
// ageGroup KID is a 400 and under-18 ages ROLE_AGE_BELOW_ADULT. Switch on, the
// age fields are read apart (RoleAgeFieldsInput, KID allowed) from the rest of
// the body, which keeps its schema; ProjectService then checks the ages for
// the role's group as it will be stored (a patch may change ages alone).
// A create that is not for minors keeps the full schema either way.
// =============================================================================

/** A role create as the service takes it: ageGroup may be KID (switch on). */
export type AddRoleWrite = Omit<
  AddRoleInput,
  "ageGroup" | "ageMin" | "ageMax"
> & {
  readonly ageGroup?: RoleAgeGroup | null;
  readonly ageMin?: number | null;
  readonly ageMax?: number | null;
};

/** A role patch as the service takes it: ageGroup may be KID (switch on). */
export type UpdateRoleWrite = Omit<UpdateRoleInput, "ageGroup"> & {
  readonly ageGroup?: RoleAgeGroup | null;
};

const AGE_KEYS = ["ageGroup", "ageMin", "ageMax"] as const;

/** The validation pipe typed by what the schema outputs. */
function pipeFor<T>(schema: ZodType<T, ZodTypeDef, unknown>) {
  return new ZodValidationPipe<T>(schema as ZodSchema<T>);
}

const ageFields = pipeFor(RoleAgeFieldsInput);

/** The body with its age fields parsed apart; keys absent stay absent. */
function parseSplit<T extends object>(
  rest: ZodValidationPipe<T>,
  value: Record<string, unknown>,
  metadata: ArgumentMetadata,
): Omit<T, (typeof AGE_KEYS)[number]> & RoleAgeFieldsInput {
  const body: Record<string, unknown> = { ...value };
  const ages: Record<string, unknown> = {};
  for (const key of AGE_KEYS) {
    if (key in body) ages[key] = body[key];
    delete body[key];
  }
  return {
    ...rest.transform(body, metadata),
    ...ageFields.transform(ages, metadata),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

@Injectable()
export class AddRoleBodyPipe implements PipeTransform<unknown, AddRoleWrite> {
  private readonly schema = pipeFor<AddRoleInput>(AddRoleInputSchema);

  constructor(private readonly guardianMinors: GuardianMinors) {}

  transform(value: unknown, metadata: ArgumentMetadata): AddRoleWrite {
    if (
      this.guardianMinors.isOn() &&
      isObject(value) &&
      value.ageGroup === "KID"
    ) {
      return parseSplit(this.schema, value, metadata);
    }
    return this.schema.transform(value, metadata);
  }
}

@Injectable()
export class UpdateRoleBodyPipe implements PipeTransform<
  unknown,
  UpdateRoleWrite
> {
  private readonly schema = pipeFor<UpdateRoleInput>(UpdateRoleInputSchema);

  constructor(private readonly guardianMinors: GuardianMinors) {}

  transform(value: unknown, metadata: ArgumentMetadata): UpdateRoleWrite {
    if (this.guardianMinors.isOn() && isObject(value)) {
      return parseSplit(this.schema, value, metadata);
    }
    return this.schema.transform(value, metadata);
  }
}
