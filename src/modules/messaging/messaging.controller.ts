import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";

import {
  ListMessagesQuery as ListMessagesQuerySchema,
  ListThreadsQuery as ListThreadsQuerySchema,
  MarkThreadReadInput as MarkThreadReadInputSchema,
  SendMessageInput as SendMessageInputSchema,
  type ListMessagesQuery,
  type ListThreadsQuery,
  type MarkThreadReadInput,
  type MessageListResult,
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
//   GET   /v1/threads/me                 — inbox (paginated, ?state=)
//   GET   /v1/threads/me/unread-count    — badge fast-path
//   GET   /v1/threads/:id                — single thread (header view)
//   GET   /v1/threads/:id/messages       — paginated messages
//   POST  /v1/threads/:id/messages       — append a USER message
//   POST  /v1/threads/:id/read           — mark caller's side read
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
}
