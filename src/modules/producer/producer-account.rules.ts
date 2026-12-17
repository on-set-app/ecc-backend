import type { ProducerProfile } from "@prisma/client";

import {
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  producerAccountGroupMeta,
  producerAccountGroupOfCompanyType,
  type ProducerAccountGroup,
  type ProducerCompanyType,
  type ProducerEntityType,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";

// =============================================================================
// Round 4 set 3 — one rule for group, companyType and entityType (contract
// §5.2): the group decides companyType and entityType (the table is
// PRODUCER_ACCOUNT_GROUPS); the type never changes entityType. Pure: the
// service applies the plan and checks the type against the live list.
// =============================================================================

export type StoredProducerAccount = Pick<
  ProducerProfile,
  "accountGroup" | "accountTypeKey" | "companyType" | "entityType"
>;

/**
 * Group for a row with neither a stored group nor one of the four
 * companyTypes (dev seeds and early rows): by the entity type it verifies
 * as. The set-3 migration backfills such rows the same way.
 */
function fallbackGroupFor(
  entityType: ProducerEntityType,
): ProducerAccountGroup {
  return entityType === "INDIVIDUAL" ? "INDEPENDENT" : "PRODUCTION_COMPANY";
}

/**
 * The group a stored profile is in. Normally the stored accountGroup. Only
 * an older revision writes a profile without it (null) or changes
 * companyType without it (they disagree) — during a rollout — and then
 * companyType, the newer write, decides.
 */
export function accountGroupOf(
  row: StoredProducerAccount,
): ProducerAccountGroup {
  const fromCompanyType = producerAccountGroupOfCompanyType(row.companyType);
  if (
    row.accountGroup &&
    (!fromCompanyType || fromCompanyType === row.accountGroup)
  ) {
    return row.accountGroup;
  }
  return fromCompanyType ?? fallbackGroupFor(row.entityType);
}

/** The stored type while it belongs to `group`, else that group's default. */
export function accountTypeKeyOf(
  row: StoredProducerAccount,
  group: ProducerAccountGroup = accountGroupOf(row),
): string {
  return row.accountGroup === group && row.accountTypeKey
    ? row.accountTypeKey
    : PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS[group];
}

export interface ProducerAccountInput {
  companyType?: ProducerCompanyType;
  accountGroup?: ProducerAccountGroup;
  entityType?: ProducerEntityType;
  contactName?: string | null;
  jobTitle?: string | null;
}

export interface ProducerAccountPlan {
  /** The group the account ends up in. */
  readonly group: ProducerAccountGroup;
  /** That group's entity type. */
  readonly entityType: ProducerEntityType;
  /** The call named the group (accountGroup, companyType or entityType). */
  readonly groupSent: boolean;
}

/** 400 VALIDATION_FAILED naming one field, like the validation pipe's. */
function fieldError(field: string, message: string): ValidationError {
  return new ValidationError("Validation failed", message, {
    field,
    issues: [{ code: "custom", path: [field], message }],
  });
}

function requestedGroup(
  input: ProducerAccountInput,
  current: StoredProducerAccount | null,
): ProducerAccountGroup {
  const fromCompanyType =
    input.companyType === undefined
      ? undefined
      : producerAccountGroupOfCompanyType(input.companyType);
  if (input.accountGroup !== undefined) {
    if (
      fromCompanyType !== undefined &&
      fromCompanyType !== input.accountGroup
    ) {
      throw fieldError(
        "companyType",
        `companyType "${input.companyType}" is the ${fromCompanyType} group, not accountGroup ${input.accountGroup}`,
      );
    }
    return input.accountGroup;
  }
  if (fromCompanyType !== undefined) return fromCompanyType;
  if (current) return accountGroupOf(current);
  throw fieldError(
    "accountGroup",
    "send accountGroup (set-2 builds: companyType)",
  );
}

/** Where the group came from, as the client would recognise it. */
function groupSource(
  input: ProducerAccountInput,
  group: ProducerAccountGroup,
): string {
  if (input.accountGroup !== undefined) return `accountGroup ${group}`;
  if (input.companyType !== undefined) {
    return `companyType "${input.companyType}"`;
  }
  return `the account's group ${group}`;
}

/**
 * Where a create (`current` null) or an update leaves the account's group,
 * or 400 VALIDATION_FAILED when the call contradicts itself: companyType vs
 * accountGroup, an entityType the group does not verify as (production
 * companies, brands and agencies verify as COMPANY, independent
 * professionals as INDIVIDUAL), or a contact person / job title sent for an
 * INDIVIDUAL account.
 */
export function planProducerAccount(
  input: ProducerAccountInput,
  current: StoredProducerAccount | null,
): ProducerAccountPlan {
  const group = requestedGroup(input, current);
  const meta = producerAccountGroupMeta(group);
  if (input.entityType !== undefined && input.entityType !== meta.entityType) {
    throw fieldError(
      "entityType",
      `entityType ${input.entityType} does not match ${groupSource(input, group)} (${meta.label.en}), which verifies as ${meta.entityType}. Production companies, brands and agencies verify as COMPANY; independent professionals (freelance) as INDIVIDUAL.`,
    );
  }
  if (meta.entityType === "INDIVIDUAL") {
    for (const field of ["contactName", "jobTitle"] as const) {
      if (typeof input[field] === "string") {
        throw fieldError(
          field,
          `${field} is for organisations only; an ${meta.label.en} account (INDIVIDUAL) has none`,
        );
      }
    }
  }
  return {
    group,
    entityType: meta.entityType,
    groupSent:
      input.accountGroup !== undefined ||
      input.companyType !== undefined ||
      input.entityType !== undefined,
  };
}
