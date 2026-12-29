import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { AuthenticatedUser, CurrentUser, Roles } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';

class ModerateListingDto {
  @IsIn(['active', 'removed', 'paused', 'pending_review']) status!: string;
  @IsOptional() @IsString() reason?: string;
}

class UpdateUserStatusDto {
  @IsIn(['active', 'suspended', 'banned']) status!: string;
  @IsOptional() @IsString() reason?: string;
}

@ApiTags('Admin & Moderation')
@ApiBearerAuth()
@Roles('moderator', 'super_admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('dashboard')
  async dashboard() {
    const res = await this.db.query(
      `SELECT
         (SELECT count(*)::int FROM public.profiles) AS total_users,
         (SELECT count(*)::int FROM public.profiles WHERE account_status = 'active') AS active_users,
         (SELECT count(*)::int FROM public.listings WHERE status = 'active') AS active_listings,
         (SELECT count(*)::int FROM public.listings WHERE status = 'pending_review') AS pending_listings,
         (SELECT count(*)::int FROM public.listings WHERE status = 'sold') AS sold_listings,
         (SELECT coalesce(sum(amount_paise),0)::bigint FROM public.payments WHERE status = 'success') AS total_revenue_paise,
         (SELECT count(*)::int FROM public.reports WHERE status = 'open') AS open_reports`,
    );
    return res.rows[0];
  }

  @Get('users')
  async users(@Query('limit') limit = '50', @Query('offset') offset = '0') {
    const res = await this.db.query(
      `SELECT id, full_name, phone, email, city, account_status, is_verified, is_business, active_listings_count, created_at
       FROM public.profiles ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [Math.min(Number(limit) || 50, 100), Math.max(Number(offset) || 0, 0)],
    );
    return res.rows;
  }

  @Get('listings')
  async listings(@Query('status') status?: string, @Query('limit') limit = '50') {
    const res = await this.db.query(
      `SELECT id, seller_id, title, price_paise, status, is_featured, city, area, created_at
       FROM public.listings
       WHERE ($1::text IS NULL OR status::text = $1)
       ORDER BY created_at DESC LIMIT $2`,
      [status ?? null, Math.min(Number(limit) || 50, 100)],
    );
    return res.rows;
  }

  @Get('payments')
  async payments(@Query('limit') limit = '50') {
    const res = await this.db.query(
      `SELECT id, transaction_ref, user_id, listing_id, purpose, amount_paise, status, created_at
       FROM public.payments ORDER BY created_at DESC LIMIT $1`,
      [Math.min(Number(limit) || 50, 100)],
    );
    return res.rows;
  }

  @Get('reports')
  async reports(@Query('status') status = 'open') {
    const res = await this.db.query(
      'SELECT * FROM public.reports WHERE status::text = $1 ORDER BY created_at DESC LIMIT 100',
      [status],
    );
    return res.rows;
  }

  @Patch('listings/:id/moderate')
  async moderateListing(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ModerateListingDto,
  ) {
    await this.db.query(
      `UPDATE public.listings SET status = $2::public.listing_status, rejection_reason = $3, updated_at = now() WHERE id = $1`,
      [id, dto.status, dto.status === 'removed' ? (dto.reason ?? 'Removed by moderator') : null],
    );
    await this.audit.log({
      actorId: admin.id,
      actorRole: admin.roles[0],
      action: 'listing.moderate',
      resourceType: 'listing',
      resourceId: id,
      newValues: { status: dto.status, reason: dto.reason },
    });
    return { listingId: id, status: dto.status };
  }

  @Patch('users/:id/status')
  async updateUserStatus(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    await this.db.query(
      'UPDATE public.profiles SET account_status = $2::public.account_status, updated_at = now() WHERE id = $1',
      [id, dto.status],
    );
    await this.audit.log({
      actorId: admin.id,
      actorRole: admin.roles[0],
      action: 'user.status_change',
      resourceType: 'user',
      resourceId: id,
      newValues: { accountStatus: dto.status, reason: dto.reason },
    });
    return { userId: id, accountStatus: dto.status };
  }
}
