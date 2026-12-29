import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AuthenticatedUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

class CreateListingDto {
  @IsString() @MinLength(3) @MaxLength(140) title!: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsUUID() categoryId!: string;
  @IsOptional() @IsUUID() subcategoryId?: string;
  @IsInt() @Min(0) pricePaise!: number;
  @IsOptional() @IsInt() @Min(0) originalPricePaise?: number;
  @IsOptional() @IsBoolean() isNegotiable?: boolean;
  @IsOptional() @IsIn(['brand_new', 'like_new', 'good', 'fair', 'for_parts']) condition?: string;
  @IsString() @MaxLength(120) area!: string;
  @IsString() @MaxLength(120) city!: string;
  @IsOptional() @IsString() state?: string;
  @IsNumber() @Min(-90) @Max(90) lat!: number;
  @IsNumber() @Min(-180) @Max(180) lng!: number;
  @IsOptional() @IsIn(['pickup_only', 'local_delivery', 'shipping', 'both']) deliveryOption?: string;
  @IsOptional() @IsObject() specifications?: Record<string, unknown>;
  @IsOptional() @IsArray() images?: Array<{ storage_path: string; public_url?: string }>;
}

class UpdateListingDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(140) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsInt() @Min(0) pricePaise?: number;
  @IsOptional() @IsBoolean() isNegotiable?: boolean;
  @IsOptional() @IsIn(['brand_new', 'like_new', 'good', 'fair', 'for_parts']) condition?: string;
  @IsOptional() @IsObject() specifications?: Record<string, unknown>;
}

@ApiTags('Listings')
@Controller('listings')
export class ListingsController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('home')
  async getHomeFeed(
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
    @Query('limit') limit?: string,
  ) {
    const res = await this.db.query(
      'SELECT public.get_home_feed($1, $2, $3, $4) AS feed',
      [
        lat ? Number(lat) : null,
        lng ? Number(lng) : null,
        radiusKm ? Number(radiusKm) : 20,
        limit ? Number(limit) : 12,
      ],
    );
    return res.rows[0]?.feed ?? {};
  }

  @Public()
  @Get()
  async search(
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('subcategoryId') subcategoryId?: string,
    @Query('minPricePaise') minPricePaise?: string,
    @Query('maxPricePaise') maxPricePaise?: string,
    @Query('condition') condition?: string,
    @Query('verifiedOnly') verifiedOnly?: string,
    @Query('city') city?: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
    @Query('sort') sort = 'newest',
    @Query('cursorCreatedAt') cursorCreatedAt?: string,
    @Query('cursorId') cursorId?: string,
    @Query('limit') limit = '20',
  ) {
    const res = await this.db.query(
      `SELECT public.search_listings($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS result`,
      [
        q ?? null,
        categoryId ?? null,
        subcategoryId ?? null,
        minPricePaise ? Number(minPricePaise) : null,
        maxPricePaise ? Number(maxPricePaise) : null,
        condition ?? null,
        verifiedOnly === 'true',
        city ?? null,
        lat ? Number(lat) : null,
        lng ? Number(lng) : null,
        radiusKm ? Number(radiusKm) : null,
        sort,
        cursorCreatedAt ?? null,
        cursorId ?? null,
        Math.min(Math.max(Number(limit) || 20, 1), 50),
      ],
    );
    return res.rows[0]?.result ?? { items: [], next_cursor: null, has_more: false };
  }

  @Public()
  @Get(':id')
  async getOne(@Param('id') id: string) {
    const res = await this.db.query(
      `SELECT l.id, l.seller_id, l.title, l.description, l.category_id, l.subcategory_id,
              l.price_paise, l.original_price_paise, l.currency, l.is_negotiable, l.condition,
              l.area, l.city, l.state, l.delivery_option, l.status, l.is_featured, l.featured_until,
              l.specifications, l.views_count, l.favorites_count, l.published_at, l.expires_at, l.created_at,
              p.full_name AS seller_name, p.avatar_url AS seller_avatar, p.is_verified AS seller_verified,
              p.is_business AS seller_is_business, p.rating AS seller_rating, p.sold_count AS seller_sold_count,
              COALESCE(
                (SELECT jsonb_agg(jsonb_build_object('id', li.id, 'storage_path', li.storage_path, 'public_url', li.public_url, 'sort_order', li.sort_order, 'is_cover', li.is_cover) ORDER BY li.sort_order)
                 FROM public.listing_images li WHERE li.listing_id = l.id),
                '[]'::jsonb
              ) AS images
       FROM public.listings l
       JOIN public.profiles p ON p.id = l.seller_id
       WHERE l.id = $1 AND l.status IN ('active', 'sold')`,
      [id],
    );
    if (!res.rows[0]) throw new NotFoundException('Listing not found');
    return res.rows[0];
  }

  @ApiBearerAuth()
  @Get('me/mine')
  async myListings(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT id, title, price_paise, status, is_featured, featured_until, is_free_listing,
              views_count, favorites_count, area, city, created_at, expires_at
       FROM public.listings WHERE seller_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [user.id],
    );
    return res.rows;
  }

  @ApiBearerAuth()
  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateListingDto) {
    const images = dto.images ?? [];
    if (images.length > 10) throw new BadRequestException('Maximum 10 images allowed');

    return this.db.withTransaction(async (client) => {
      // Lock seller profile to guarantee atomic first-free-listing entitlement
      const pRes = await client.query(
        'SELECT id, account_status, free_listing_used FROM public.profiles WHERE id = $1 FOR UPDATE',
        [user.id],
      );
      const profile = pRes.rows[0];
      if (!profile) throw new NotFoundException('Profile not found');
      if (profile.account_status !== 'active') throw new ForbiddenException('Account is not active');

      const feeRes = await client.query(
        "SELECT value FROM public.platform_settings WHERE key = 'listing_fee_paise'",
      );
      const expiryRes = await client.query(
        "SELECT value FROM public.platform_settings WHERE key = 'listing_expiry_days'",
      );
      const modRes = await client.query(
        "SELECT value FROM public.platform_settings WHERE key = 'require_listing_moderation'",
      );

      const listingFeePaise = Number(feeRes.rows[0]?.value ?? 100);
      const expiryDays = Number(expiryRes.rows[0]?.value ?? 60);
      const requireMod = Boolean(modRes.rows[0]?.value ?? false);

      let isFree = false;
      let status = 'pending_payment';
      if (!profile.free_listing_used) {
        isFree = true;
        status = requireMod ? 'pending_review' : 'active';
        await client.query(
          'UPDATE public.profiles SET free_listing_used = true, free_listing_used_at = now() WHERE id = $1',
          [user.id],
        );
      }

      const lRes = await client.query(
        `INSERT INTO public.listings (
           seller_id, title, description, category_id, subcategory_id, price_paise, original_price_paise,
           is_negotiable, condition, area, city, state, location, delivery_option, status,
           is_free_listing, specifications, published_at, expires_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
           extensions.st_setsrid(extensions.st_makepoint($14,$13),4326)::extensions.geography,
           $15,$16,$17,$18,
           CASE WHEN $16 = 'active' THEN now() ELSE NULL END,
           CASE WHEN $16 = 'active' THEN now() + make_interval(days => $19) ELSE NULL END
         ) RETURNING id, status, is_free_listing, published_at, expires_at`,
        [
          user.id,
          dto.title.trim(),
          dto.description ?? '',
          dto.categoryId,
          dto.subcategoryId ?? null,
          dto.pricePaise,
          dto.originalPricePaise ?? null,
          dto.isNegotiable ?? true,
          dto.condition ?? 'good',
          dto.area.trim(),
          dto.city.trim(),
          dto.state ?? null,
          dto.lat,
          dto.lng,
          dto.deliveryOption ?? 'pickup_only',
          status,
          isFree,
          JSON.stringify(dto.specifications ?? {}),
          expiryDays,
        ],
      );
      const listing = lRes.rows[0];

      for (let i = 0; i < images.length; i++) {
        await client.query(
          `INSERT INTO public.listing_images (listing_id, storage_path, public_url, sort_order, is_cover)
           VALUES ($1, $2, $3, $4, $5)`,
          [listing.id, images[i].storage_path, images[i].public_url ?? null, i, i === 0],
        );
      }

      await client.query(
        `INSERT INTO public.listing_status_history (listing_id, from_status, to_status, changed_by, reason)
         VALUES ($1, NULL, $2, $3, $4)`,
        [listing.id, status, user.id, isFree ? 'First free listing consumed' : 'Awaiting ₹1 listing fee'],
      );

      return {
        listing_id: listing.id,
        status: listing.status,
        is_free_listing: isFree,
        requires_payment: !isFree,
        amount_due_paise: isFree ? 0 : listingFeePaise,
        currency: 'INR',
      };
    });
  }

  @ApiBearerAuth()
  @Patch(':id')
  async update(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateListingDto) {
    const res = await this.db.query(
      `UPDATE public.listings
       SET title = COALESCE($3, title),
           description = COALESCE($4, description),
           price_paise = COALESCE($5, price_paise),
           is_negotiable = COALESCE($6, is_negotiable),
           condition = COALESCE($7::public.listing_condition, condition),
           specifications = COALESCE($8::jsonb, specifications),
           updated_at = now()
       WHERE id = $1 AND seller_id = $2
       RETURNING id, title, price_paise, condition, status, updated_at`,
      [
        id,
        user.id,
        dto.title ?? null,
        dto.description ?? null,
        dto.pricePaise ?? null,
        dto.isNegotiable ?? null,
        dto.condition ?? null,
        dto.specifications ? JSON.stringify(dto.specifications) : null,
      ],
    );
    if (!res.rows[0]) throw new NotFoundException('Listing not found or not owned by you');
    return res.rows[0];
  }

  @ApiBearerAuth()
  @Post(':id/mark-sold')
  async markSold(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transitionStatus(user.id, id, 'sold', ['active', 'paused']);
  }

  @ApiBearerAuth()
  @Post(':id/pause')
  async pause(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transitionStatus(user.id, id, 'paused', ['active']);
  }

  @ApiBearerAuth()
  @Post(':id/resume')
  async resume(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transitionStatus(user.id, id, 'active', ['paused']);
  }

  @ApiBearerAuth()
  @Delete(':id')
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    const res = await this.db.query(
      `UPDATE public.listings SET status = 'removed', updated_at = now()
       WHERE id = $1 AND seller_id = $2 RETURNING id, status`,
      [id, user.id],
    );
    if (!res.rows[0]) throw new NotFoundException('Listing not found or not owned by you');
    return res.rows[0];
  }

  private async transitionStatus(userId: string, listingId: string, target: string, allowedFrom: string[]) {
    return this.db.withTransaction(async (client) => {
      const cur = await client.query('SELECT status, seller_id FROM public.listings WHERE id = $1 FOR UPDATE', [listingId]);
      if (!cur.rows[0]) throw new NotFoundException('Listing not found');
      if (cur.rows[0].seller_id !== userId) throw new ForbiddenException('Not listing owner');
      if (!allowedFrom.includes(cur.rows[0].status)) {
        throw new BadRequestException(`Cannot transition listing from ${cur.rows[0].status} to ${target}`);
      }
      await client.query(
        `UPDATE public.listings
         SET status = $2::public.listing_status,
             sold_at = CASE WHEN $2 = 'sold' THEN now() ELSE sold_at END,
             updated_at = now()
         WHERE id = $1`,
        [listingId, target],
      );
      await client.query(
        `INSERT INTO public.listing_status_history (listing_id, from_status, to_status, changed_by)
         VALUES ($1, $2, $3, $4)`,
        [listingId, cur.rows[0].status, target, userId],
      );
      return { listingId, fromStatus: cur.rows[0].status, toStatus: target };
    });
  }
}
