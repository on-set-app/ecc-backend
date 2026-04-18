export const Events = {
  UserCreated: 'user.created',
  UserDeleted: 'user.deleted',
  ProfileUpdated: 'profile.updated',
  ProjectSubmitted: 'project.submitted',
  ProjectApproved: 'project.approved',
  ProjectRejected: 'project.rejected',
  ApplicationSubmitted: 'application.submitted',
  ApplicationStatusChanged: 'application.status_changed',
  BookingIssued: 'booking.issued',
  BookingAccepted: 'booking.accepted',
  MessageCreated: 'message.created',
  MessageFlagged: 'message.flagged',
  VerificationApproved: 'verification.approved',
} as const;

export type EventName = (typeof Events)[keyof typeof Events];

export interface ProfileUpdatedPayload {
  talentId?: string;
  producerId?: string;
  userId: string;
}

export interface ApplicationSubmittedPayload {
  applicationId: string;
  roleId: string;
  talentId: string;
  producerId: string;
}

export interface MessageCreatedPayload {
  messageId: string;
  threadId: string;
  fromId: string;
  toId: string;
  flagged: boolean;
}
