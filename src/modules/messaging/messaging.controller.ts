import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";

import {
  EditMessageInput as EditMessageInputSchema,
  ListMessagesQuery as ListMessagesQuerySchema,
  ListThreadsQuery as ListThreadsQuerySchema,
  MarkAllThreadsReadInput as MarkAllThreadsReadInputSchema,
  MarkThreadReadInput as MarkThreadReadInputSchema,
  PinThreadInput as PinThreadInputSchema,
  SendMessageInput as SendMessageInputSchema,
  type EditMessageInput,
  type ListMessagesQuery,
  type ListThreadsQuery,
  type MarkAllThreadsReadInput,
  type MarkAllThreadsReadResult,
  type MarkThreadReadInput,
  type MessageListResult,
  type MessageView,
  type PinThreadInput,
  type SendMessageInput,
  type SendMessageResult,
  type ThreadDetailView,
  type ThreadListResult,
  type ThreadUnreadCountResult,
  type ThreadView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { MessagingService } from "./messaging.service";

// =============================================================================
// MessagingController — Sprint 6.
// -----------------------------------------------------------------------------
// Single shared controller scoped AUTH — both talents and producers
// consume the same surface; admins never do. Per-row ownership is enforced
// inside the service via expectViewerSide(); the controller just
// passes the userId through.
//
// Routes:
//   GET    /v1/threads/me                — inbox (paginated, ?state=
//                                           &status= &unread= &pinned= &q=)
//   GET    /v1/threads/me/unread-count   — badge fast-path
//   POST   /v1/threads/mark-all-read     — mark all caller's threads read
//   GET    /v1/threads/:id               — single thread (header view)
//   GET    /v1/threads/:id/messages      — paginated messages (?changedSince=)
//   POST   /v1/threads/:id/messages      — append a USER message (or reply)
//   PATCH  /v1/threads/:id/messages/:messageId — edit your own (15 min)
//   DELETE /v1/threads/:id/messages/:messageId — delete your own
//   POST   /v1/threads/:id/read          — mark caller's side read
//   POST   /v1/threads/:id/pin           — pin for the caller's side
//   DELETE /v1/threads/:id/pin           — unpin for the caller's side
// (UX phase B2 added mark-all-read, pin/unpin, the inbox filters, reply.)
// =============================================================================

@RoleScope("AUTH")
@Controller({ version: "1" })
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Get("threads/me")
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListThreadsQuerySchema))
    query: ListThreadsQuery,
  ): Promise<ThreadListResult> {
    return this.messaging.listThreads(user.userId, query);
  }

  @Get("threads/me/unread-count")
  async unreadCount(
    @CurrentUser() user: AuthUser,
  ): Promise<ThreadUnreadCountResult> {
    return this.messaging.unreadCount(user.userId);
  }

  @Post("threads/mark-all-read")
  @HttpCode(200)
  async markAllRead(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(MarkAllThreadsReadInputSchema))
    _body: MarkAllThreadsReadInput,
  ): Promise<MarkAllThreadsReadResult> {
    return this.messaging.markAllRead(user.userId);
  }

  @Get("threads/:id")
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ThreadDetailView> {
    return this.messaging.getThread(user.userId, id);
  }

  @Get("threads/:id/messages")
  async listMessages(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Query(new ZodValidationPipe(ListMessagesQuerySchema))
    query: ListMessagesQuery,
  ): Promise<MessageListResult> {
    return this.messaging.listMessages(user.userId, id, query);
  }

  @Post("threads/:id/messages")
  async send(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(SendMessageInputSchema))
    body: SendMessageInput,
  ): Promise<SendMessageResult> {
    return this.messaging.sendMessage(user.userId, id, body);
  }

  // Update 5: the sender edits their own message (see EditMessageInput).
  @Patch("threads/:id/messages/:messageId")
  async editMessage(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Body(new ZodValidationPipe(EditMessageInputSchema))
    body: EditMessageInput,
  ): Promise<MessageView> {
    return this.messaging.editMessage(user.userId, id, messageId, body);
  }

  // Update 5: the sender deletes their own message; answers its view.
  @Delete("threads/:id/messages/:messageId")
  @HttpCode(200)
  async deleteMessage(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
  ): Promise<MessageView> {
    return this.messaging.deleteMessage(user.userId, id, messageId);
  }

  @Post("threads/:id/read")
  @HttpCode(200)
  async markRead(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(MarkThreadReadInputSchema))
    _body: MarkThreadReadInput,
  ): Promise<ThreadView> {
    return this.messaging.markRead(user.userId, id);
  }

  @Post("threads/:id/pin")
  @HttpCode(200)
  async pin(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(PinThreadInputSchema))
    _body: PinThreadInput,
  ): Promise<ThreadView> {
    return this.messaging.pin(user.userId, id);
  }

  @Delete("threads/:id/pin")
  async unpin(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ThreadView> {
    return this.messaging.unpin(user.userId, id);
  }
}
