import { Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";

import {
  ListNotificationsQuery as ListNotificationsQuerySchema,
  type ListNotificationsQuery,
  type NotificationListResult,
  type NotificationView,
  type UnreadCountResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { NotificationService } from "./notification.service";

// =============================================================================
// NotificationController — universal notification feed.
// -----------------------------------------------------------------------------
//   GET   /v1/notifications/me                  — list (paginated, ?unread=)
//   GET   /v1/notifications/me/unread-count     — bell badge fast path
//   POST  /v1/notifications/:id/read            — mark single as read
//   POST  /v1/notifications/me/read-all         — mark all unread as read
//
// Both talents and producers consume this surface (scope AUTH) — the
// per-row userId scoping makes that safe. We deliberately avoid a folder
// segmentation by aggregate (applications/bookings) — the mobile screen
// renders one merged feed, sorted newest-first.
// =============================================================================

@RoleScope("AUTH")
@Controller({ version: "1" })
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get("notifications/me")
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListNotificationsQuerySchema))
    query: ListNotificationsQuery,
  ): Promise<NotificationListResult> {
    return this.notifications.list(user.userId, query);
  }

  @Get("notifications/me/unread-count")
  async unreadCount(@CurrentUser() user: AuthUser): Promise<UnreadCountResult> {
    return this.notifications.unreadCount(user.userId);
  }

  @Post("notifications/:id/read")
  @HttpCode(200)
  async markAsRead(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<NotificationView> {
    return this.notifications.markAsRead(user.userId, id);
  }

  @Post("notifications/me/read-all")
  @HttpCode(200)
  async markAllAsRead(
    @CurrentUser() user: AuthUser,
  ): Promise<{ updatedCount: number }> {
    return this.notifications.markAllAsRead(user.userId);
  }
}
