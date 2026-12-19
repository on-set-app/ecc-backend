import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";

import {
  CreateUploadUrlInput as CreateUploadUrlInputSchema,
  RegisterMediaInput as RegisterMediaInputSchema,
  ReorderMediaInput as ReorderMediaInputSchema,
  UpdateMediaInput as UpdateMediaInputSchema,
  type CreateUploadUrlInput,
  type CreateUploadUrlResponse,
  type MediaAssetView,
  type RegisterMediaInput,
  type ReorderMediaInput,
  type UpdateMediaInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { MediaService } from "./media.service";

@RoleScope("TALENT")
@Controller({ path: "media", version: "1" })
@Roles("TALENT")
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post("upload-url")
  createUploadUrl(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateUploadUrlInputSchema))
    body: CreateUploadUrlInput,
  ): Promise<CreateUploadUrlResponse> {
    return this.media.createUploadUrl(user.userId, body);
  }

  @Post()
  register(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RegisterMediaInputSchema))
    body: RegisterMediaInput,
  ): Promise<MediaAssetView> {
    return this.media.register(user.userId, body);
  }

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<MediaAssetView[]> {
    return this.media.list(user.userId);
  }

  @Patch("order")
  reorder(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ReorderMediaInputSchema))
    body: ReorderMediaInput,
  ): Promise<MediaAssetView[]> {
    return this.media.reorder(user.userId, body);
  }

  @Post(":id/primary")
  @HttpCode(204)
  async setPrimary(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.media.setPrimary(user.userId, id);
  }

  @Post(":id/showreel")
  @HttpCode(204)
  async setShowreel(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.media.setShowreel(user.userId, id);
  }

  // Talent profile phase (B1): the intro video. Both answer the asset.
  @Post(":id/intro")
  @HttpCode(200)
  setIntro(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<MediaAssetView> {
    return this.media.setIntro(user.userId, id);
  }

  @Delete(":id/intro")
  @HttpCode(200)
  clearIntro(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<MediaAssetView> {
    return this.media.clearIntro(user.userId, id);
  }

  // Talent profile phase (B1): relabel a photo. Declared after
  // PATCH /media/order so that route keeps matching first.
  @Patch(":id")
  update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(UpdateMediaInputSchema))
    body: UpdateMediaInput,
  ): Promise<MediaAssetView> {
    return this.media.update(user.userId, id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.media.remove(user.userId, id);
  }
}
