import { ProducerNotVerifiedError } from "../../common/errors/domain-errors";

/**
 * UX phase B7: the answer when a KID role meets a project owner who is not
 * verified now (403 PRODUCER_NOT_VERIFIED). Role writes, reopening and
 * offers give it. With UX phase B6 the owner's badge is the one read, so a
 * team member is told it is the owner's.
 */
export function kidRoleOwnerNotVerified(
  actingIsOwner: boolean,
): ProducerNotVerifiedError {
  return new ProducerNotVerifiedError(
    actingIsOwner
      ? "Verify your account to cast guardian-managed minors"
      : "The project owner's account must be verified to cast guardian-managed minors",
  );
}
