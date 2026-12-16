import { Injectable } from "@nestjs/common";
import type { ProducerAccountType } from "@prisma/client";

import {
  producerAccountTypeKeyFromLabel,
  ProducerAccountGroupValues,
  type CreateProducerAccountTypeInput,
  type ProducerAccountGroup,
  type ProducerAccountTypeUsageResponse,
  type ReorderProducerAccountTypesInput,
  type UpdateProducerAccountTypeInput,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  ProducerAccountTypeDuplicateError,
  ProducerAccountTypeStaleOrderError,
} from "../../../common/errors/domain-errors";
import { PRODUCER_ACCOUNT_TYPE_ORDER } from "../../producer-account-type/producer-account-type.repository";
import { ProducerAccountTypeService } from "../../producer-account-type/producer-account-type.service";
import { archivedAtFor } from "../skill-taxonomy/skill-taxonomy.change";
import { isSameChildSet } from "../skill-taxonomy/skill-taxonomy.rules";

import {
  accountTypeSnapshot,
  PRODUCER_ACCOUNT_TYPE_AUDIT_SUBJECTS as SUBJECTS,
  type ProducerAccountTypeChange,
} from "./producer-account-type.change";
import {
  findDuplicateAccountType,
  type AccountTypeCandidate,
} from "./producer-account-type.rules";
import {
  ProducerAccountTypeWriteRepository,
  type AccountTypeTx,
} from "./producer-account-type-write.repository";

const LABEL_COLUMNS = {
  id: true,
  key: true,
  labelAr: true,
  labelEn: true,
  archivedAt: true,
} as const;

/**
 * Producer account types: create (key from the English label, permanent),
 * relabel, archive / restore, reorder within a group, and usage counts. No
 * delete, and the groups are a code list.
 */
@Injectable()
export class ProducerAccountTypeAdminService {
  constructor(
    private readonly writer: ProducerAccountTypeWriteRepository,
    private readonly accountTypes: ProducerAccountTypeService,
  ) {}

  async create(
    input: CreateProducerAccountTypeInput,
  ): Promise<ProducerAccountTypeChange> {
    const created = await this.writer.write(async (tx) => {
      // The input's LabelText already trimmed and single-spaced the labels.
      const key = producerAccountTypeKeyFromLabel(input.label.en);
      await assertFree(tx, { key, label: input.label });
      return tx.producerAccountType.create({
        data: {
          key,
          group: input.group,
          labelAr: input.label.ar,
          labelEn: input.label.en,
          position: await this.writer.nextPosition(tx, input.group),
        },
      });
    });
    return this.change(SUBJECTS.TYPE, created.id, {
      before: null,
      after: accountTypeSnapshot(created),
    });
  }

  async update(
    typeId: string,
    input: UpdateProducerAccountTypeInput,
  ): Promise<ProducerAccountTypeChange> {
    const { before, after } = await this.writer.write(async (tx) => {
      const current = await findType(tx, typeId);
      const restoring = input.archived === false && current.archivedAt;
      if (input.label || restoring) {
        const label = input.label ?? {
          ar: current.labelAr,
          en: current.labelEn,
        };
        await assertFree(tx, { label }, typeId);
      }
      const updated = await tx.producerAccountType.update({
        where: { id: typeId },
        data: {
          ...(input.label && {
            labelAr: input.label.ar,
            labelEn: input.label.en,
          }),
          archivedAt: archivedAtFor(
            input.archived,
            current.archivedAt,
            new Date(),
          ),
        },
      });
      return { before: current, after: updated };
    });
    return this.change(SUBJECTS.TYPE, typeId, {
      before: accountTypeSnapshot(before),
      after: accountTypeSnapshot(after),
    });
  }

  /** `ids` must be exactly the group's types (archived ones included). */
  async reorder(
    group: string,
    input: ReorderProducerAccountTypesInput,
  ): Promise<ProducerAccountTypeChange> {
    const accountGroup = parseGroup(group);
    const before = await this.writer.write(async (tx) => {
      const current = await tx.producerAccountType.findMany({
        where: { group: accountGroup },
        select: { id: true },
        orderBy: [...PRODUCER_ACCOUNT_TYPE_ORDER],
      });
      const currentIds = current.map((type) => type.id);
      if (!isSameChildSet(input.ids, currentIds)) {
        throw new ProducerAccountTypeStaleOrderError(
          "Order is out of date",
          "The list must name exactly the group's types; reload and try again.",
          { expected: currentIds.length, received: input.ids.length },
        );
      }
      await this.writer.applyOrder(tx, input.ids);
      return currentIds;
    });
    return this.change(SUBJECTS.GROUP, accountGroup, {
      before,
      after: input.ids,
    });
  }

  usage(): Promise<ProducerAccountTypeUsageResponse> {
    return this.writer.usage();
  }

  private async change(
    subjectType: ProducerAccountTypeChange["subjectType"],
    subjectId: string,
    params: Record<string, unknown>,
  ): Promise<ProducerAccountTypeChange> {
    return {
      taxonomy: await this.accountTypes.view(),
      subjectType,
      subjectId,
      params,
    };
  }
}

/** A path segment that is not one of the four groups reads as missing. */
function parseGroup(group: string): ProducerAccountGroup {
  const found = ProducerAccountGroupValues.find((value) => value === group);
  if (!found) throw new NotFoundError("Producer account group not found");
  return found;
}

async function findType(
  tx: AccountTypeTx,
  typeId: string,
): Promise<ProducerAccountType> {
  const type = await tx.producerAccountType.findUnique({
    where: { id: typeId },
  });
  if (!type) throw new NotFoundError("Producer account type not found");
  return type;
}

async function assertFree(
  tx: AccountTypeTx,
  candidate: AccountTypeCandidate,
  excludeId?: string,
): Promise<void> {
  const rows = await tx.producerAccountType.findMany({ select: LABEL_COLUMNS });
  const existingTypeId = findDuplicateAccountType(candidate, rows, excludeId);
  if (existingTypeId) {
    throw new ProducerAccountTypeDuplicateError(
      "A producer account type with this name already exists",
      undefined,
      { existingTypeId },
    );
  }
}
