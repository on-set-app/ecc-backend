import { Injectable } from "@nestjs/common";

import {
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  type ProducerAccountGroup,
  type ProducerAccountTypeIndexEntry,
} from "@shared";

import { ProducerAccountTypeInvalidError } from "../../common/errors/domain-errors";

import { ProducerAccountTypeService } from "./producer-account-type.service";

/**
 * The account type key a producer profile should store (round 4 set 3).
 *
 * A sent key must be a live type of `group`, or the stored key re-sent
 * (an update may keep a type that was archived since); otherwise 400
 * PRODUCER_ACCOUNT_TYPE_INVALID. With no key sent, the stored key stays
 * while it belongs to `group`; otherwise — on create, or a move to another
 * group — the group's default type. A default is the server's choice, so it
 * applies even if an admin has archived it.
 */
export function resolveAccountTypeKey(
  index: ReadonlyMap<string, ProducerAccountTypeIndexEntry>,
  group: ProducerAccountGroup,
  requested: string | undefined,
  storedKey: string | null,
): string {
  if (requested !== undefined) {
    const entry = index.get(requested);
    const allowed =
      entry !== undefined &&
      entry.group === group &&
      (!entry.archived || requested === storedKey);
    if (!allowed) {
      throw new ProducerAccountTypeInvalidError(
        "Invalid producer account type",
        `accountTypeKey ${requested} is not a live type of the ${group} group`,
        { accountTypeKey: requested, accountGroup: group },
      );
    }
    return requested;
  }
  if (storedKey !== null && index.get(storedKey)?.group === group) {
    return storedKey;
  }
  return PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS[group];
}

@Injectable()
export class ProducerAccountTypeValidator {
  constructor(private readonly accountTypes: ProducerAccountTypeService) {}

  async resolveKey(
    group: ProducerAccountGroup,
    requested: string | undefined,
    storedKey: string | null,
  ): Promise<string> {
    return resolveAccountTypeKey(
      await this.accountTypes.index(),
      group,
      requested,
      storedKey,
    );
  }
}
