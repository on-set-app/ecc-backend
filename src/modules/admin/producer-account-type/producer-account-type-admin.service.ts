import { Injectable } from "@nestjs/common";
import type { ProducerAccountType } from "@prisma/client";

import {
  producerAccountTypeKeyFromLabel,
  ProducerAccountGroupValues,
  type CreateProducerAccountTypeInput,
  type LocalizedLabelInput,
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
  changesAccountType,
  findLabelClash,
  isSameOrder,
  newAccountTypeKey,
  type AccountTypeLabelRow,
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
    const { value: created } = await this.writer.write(async (tx) => {
      // The input's LabelText already trimmed and single-spaced the labels.
      const rows = await readLabelRows(tx);
      assertLabelFree(input.label, rows);
      const key = newAccountTypeKey(
        producerAccountTypeKeyFromLabel(input.label.en),
        rows,
      );
      if ("existingTypeId" in key) throw duplicate(key.existingTypeId);
      const type = await tx.producerAccountType.create({
        data: {
          key: key.key,
          group: input.group,
          labelAr: input.label.ar,
          labelEn: input.label.en,
          position: await this.writer.nextPosition(tx, input.group),
        },
      });
      return { value: type, changed: true };
    });
    return this.change(SUBJECTS.TYPE, created.id, true, {
      before: null,
      after: accountTypeSnapshot(created),
    });
  }

  async update(
    typeId: string,
    input: UpdateProducerAccountTypeInput,
  ): Promise<ProducerAccountTypeChange> {
    const { value, changed } = await this.writer.write(async (tx) => {
      const current = await findType(tx, typeId);
      if (!changesAccountType(current, input)) {
        return { value: { before: current, after: current }, changed: false };
      }
      const restoring = input.archived === false && current.archivedAt;
      if (input.label || restoring) {
        const label = input.label ?? {
          ar: current.labelAr,
          en: current.labelEn,
        };
        assertLabelFree(label, await readLabelRows(tx), typeId);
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
      return { value: { before: current, after: updated }, changed: true };
    });
    return this.change(SUBJECTS.TYPE, typeId, changed, {
      before: accountTypeSnapshot(value.before),
      after: accountTypeSnapshot(value.after),
    });
  }

  /** `ids` must be exactly the group's types (archived ones included). */
  async reorder(
    group: string,
    input: ReorderProducerAccountTypesInput,
  ): Promise<ProducerAccountTypeChange> {
    const accountGroup = parseGroup(group);
    const { value: before, changed } = await this.writer.write(async (tx) => {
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
      if (isSameOrder(input.ids, currentIds)) {
        return { value: currentIds, changed: false };
      }
      await this.writer.applyOrder(tx, input.ids);
      return { value: currentIds, changed: true };
    });
    return this.change(SUBJECTS.GROUP, accountGroup, changed, {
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
    changed: boolean,
    params: Record<string, unknown>,
  ): Promise<ProducerAccountTypeChange> {
    return {
      taxonomy: await this.accountTypes.view(),
      changed,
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

function readLabelRows(tx: AccountTypeTx): Promise<AccountTypeLabelRow[]> {
  return tx.producerAccountType.findMany({ select: LABEL_COLUMNS });
}

/** 409 when a live type already uses one of the labels. */
function assertLabelFree(
  label: LocalizedLabelInput,
  rows: readonly AccountTypeLabelRow[],
  excludeId?: string,
): void {
  const existingTypeId = findLabelClash(label, rows, excludeId);
  if (existingTypeId) throw duplicate(existingTypeId);
}

function duplicate(existingTypeId: string): ProducerAccountTypeDuplicateError {
  return new ProducerAccountTypeDuplicateError(
    "A producer account type with this name already exists",
    undefined,
    { existingTypeId },
  );
}
