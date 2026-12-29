import { BadRequestException, Body, Controller, Post, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, Max } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

class SignedUploadDto {
  @IsIn(['avatars', 'listing-images', 'chat-attachments', 'business-assets'])
  bucket!: 'avatars' | 'listing-images' | 'chat-attachments' | 'business-assets';

  @IsString() fileName!: string;
  @IsIn(['image/jpeg', 'image/png', 'image/webp', 'image/heic']) mimeType!: string;
  @IsInt() @Max(10485760) sizeBytes!: number;
}

@ApiTags('Media & Storage')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private readonly supabase: SupabaseAdminService) {}

  @Post('signed-upload')
  async createSignedUpload(@CurrentUser() user: AuthenticatedUser, @Body() dto: SignedUploadDto) {
    const admin = this.supabase.getClient();
    if (!admin) throw new ServiceUnavailableException('Supabase Storage is not configured');

    const safeExt = dto.fileName.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
    const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${safeExt}`;

    const { data, error } = await admin.storage.from(dto.bucket).createSignedUploadUrl(path);
    if (error || !data) throw new BadRequestException(error?.message ?? 'Could not create upload URL');
    return { bucket: dto.bucket, path, signedUrl: data.signedUrl, token: data.token };
  }
}
