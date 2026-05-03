import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UsePipes,
} from '@nestjs/common';

import {
  CreateUploadUrlInput as CreateUploadUrlInputSchema,
  RegisterMediaInput as RegisterMediaInputSchema,
  type CreateUploadUrlInput,
  type CreateUploadUrlResponse,
  type MediaAssetView,
  type RegisterMediaInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { MediaService } from './media.service';

@RoleScope('TALENT')
@Controller({ path: 'media', version: '1' })
@Roles('TALENT')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post('upload-url')
  @UsePipes(new ZodValidationPipe(CreateUploadUrlInputSchema))
  createUploadUrl(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateUploadUrlInput,
  ): Promise<CreateUploadUrlResponse> {
    return this.media.createUploadUrl(user.userId, body);
  }

  @Post()
  @UsePipes(new ZodValidationPipe(RegisterMediaInputSchema))
  register(
    @CurrentUser() user: AuthUser,
    @Body() body: RegisterMediaInput,
  ): Promise<MediaAssetView> {
    return this.media.register(user.userId, body);
  }

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<MediaAssetView[]> {
    return this.media.list(user.userId);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<void> {
    await this.media.remove(user.userId, id);
  }
}
