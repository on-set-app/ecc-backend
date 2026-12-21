import type { Prisma } from "@prisma/client";

import type { ActionConsent, ConsentContextType } from "@shared";

// =============================================================================
// Storing an action's ticks (UX phase B5, docs/ux-phase/B5-consents.md).
// -----------------------------------------------------------------------------
// Called by the apply, project submit, send offer and report repositories
// INSIDE the transaction that writes the action, once the entity exists: if
// the action fails the ticks roll back with it, and if storing them fails the
// action rolls back. The list was validated at the input boundary
// (actionConsentsInput), so every kind and version here is known.
// =============================================================================

/** Who gave the ticks, and which. An empty list stores nothing. */
export interface ConsentWrite {
  readonly userId: string;
  readonly items: readonly ActionConsent[];
}

/** The entity the ticks were given for. */
export interface ConsentContext {
  readonly type: ConsentContextType;
  readonly id: string;
}

/** The write for a request that carried no `consents` (old app builds). */
export function consentWrite(
  userId: string,
  items: readonly ActionConsent[] | undefined,
): ConsentWrite {
  return { userId, items: items ?? [] };
}

export async function recordActionConsents(
  tx: Prisma.TransactionClient,
  write: ConsentWrite,
  context: ConsentContext,
): Promise<void> {
  if (write.items.length === 0) return;
  // The language the wording was shown in: the account's stored app
  // language, which the app keeps in sync (PATCH /v1/me/locale).
  const user = await tx.user.findUniqueOrThrow({
    where: { id: write.userId },
    select: { locale: true },
  });
  await tx.userConsent.createMany({
    data: write.items.map((item) => ({
      userId: write.userId,
      doc: item.kind,
      version: item.version,
      locale: user.locale,
      contextType: context.type,
      contextId: context.id,
    })),
  });
}
