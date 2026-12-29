import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, Roles } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { AuditService } from '../audit/audit.service';

@ApiTags('Super Admin')
@ApiBearerAuth()
@Roles('super_admin', 'moderator')
@Controller('super-admin')
export class SuperAdminController {
  constructor(
    private readonly db: DatabaseService,
    private readonly supabase: SupabaseAdminService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------------------
  // 1. REAL USER DETAIL + LISTINGS + ACTIVITY
  // ---------------------------------------------------------------------------

  @Get('users/:id')
  async getUserDetail(@Param('id') id: string) {
    const profileRes = await this.db.query(
      `SELECT id, full_name, phone, email, avatar_url, area, city, state, country,
              account_status, is_verified, is_business, business_name, business_description,
              free_listing_used, active_listings_count, sold_count, followers_count,
              following_count, rating, rating_count, last_active_at, created_at, updated_at
       FROM public.profiles WHERE id = $1`,
      [id],
    );
    const profile = profileRes.rows[0];
    if (!profile) throw new NotFoundException('User not found');

    const [statsRes, listingsRes, reportsRes, activityRes, rolesRes] = await Promise.all([
      this.db.query(
        `SELECT
           count(*)::int AS total,
           count(*) FILTER (WHERE status = 'active')::int AS active,
           count(*) FILTER (WHERE status = 'pending_review')::int AS pending_review,
           count(*) FILTER (WHERE status = 'pending_payment')::int AS pending_payment,
           count(*) FILTER (WHERE status = 'sold')::int AS sold,
           count(*) FILTER (WHERE status = 'paused')::int AS paused,
           count(*) FILTER (WHERE status = 'expired')::int AS expired,
           count(*) FILTER (WHERE status = 'removed')::int AS removed,
           coalesce(sum(views_count), 0)::int AS total_views,
           coalesce(sum(favorites_count), 0)::int AS total_favorites
         FROM public.listings WHERE seller_id = $1`,
        [id],
      ),
      this.db.query(
        `SELECT l.id, l.title, l.price_paise, l.status, l.condition, l.area, l.city,
                l.views_count, l.favorites_count, l.is_featured, l.created_at,
                c.name AS category_name,
                (SELECT li.public_url FROM public.listing_images li WHERE li.listing_id = l.id ORDER BY li.is_cover DESC, li.sort_order ASC LIMIT 1) AS cover_image_url
         FROM public.listings l
         LEFT JOIN public.categories c ON c.id = l.category_id
         WHERE l.seller_id = $1
         ORDER BY l.created_at DESC LIMIT 100`,
        [id],
      ),
      this.db.query(
        `SELECT id, target_type, target_id, reason, status, created_at
         FROM public.reports
         WHERE reporter_id = $1 OR target_id = $1
         ORDER BY created_at DESC LIMIT 30`,
        [id],
      ),
      this.db.query(
        `SELECT id, actor_id, actor_role, action, resource_type, resource_id, new_values, created_at
         FROM public.audit_logs
         WHERE actor_id = $1 OR resource_id = $1
         ORDER BY created_at DESC LIMIT 30`,
        [id],
      ),
      this.db.query('SELECT role FROM public.user_roles WHERE user_id = $1', [id]),
    ]);

    return {
      profile: { ...profile, roles: rolesRes.rows.map((r) => r.role) },
      listingStats: statsRes.rows[0],
      listings: listingsRes.rows,
      reports: reportsRes.rows,
      activity: activityRes.rows,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. ANALYTICS (real database aggregations — zero fake data)
  // ---------------------------------------------------------------------------

  @Get('analytics/overview')
  async analyticsOverview(@Query('days') daysParam = '30') {
    const days = Math.min(Math.max(Number(daysParam) || 30, 1), 365);

    const [regSeries, listingSeries, catDist, totals] = await Promise.all([
      this.db.query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, count(*)::int AS count
         FROM public.profiles
         WHERE created_at >= now() - make_interval(days => $1)
         GROUP BY 1 ORDER BY 1 ASC`,
        [days],
      ),
      this.db.query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, count(*)::int AS count
         FROM public.listings
         WHERE created_at >= now() - make_interval(days => $1)
         GROUP BY 1 ORDER BY 1 ASC`,
        [days],
      ),
      this.db.query(
        `SELECT c.name, c.slug, count(l.id)::int AS listings_count
         FROM public.categories c
         LEFT JOIN public.listings l ON l.category_id = c.id
         GROUP BY c.id, c.name, c.slug
         ORDER BY listings_count DESC, c.sort_order ASC`,
      ),
      this.db.query(
        `SELECT
           (SELECT count(*)::int FROM public.profiles WHERE created_at >= now() - make_interval(days => $1)) AS new_users_period,
           (SELECT count(*)::int FROM public.listings WHERE created_at >= now() - make_interval(days => $1)) AS new_listings_period,
           (SELECT count(*)::int FROM public.offers) AS total_offers,
           (SELECT count(*)::int FROM public.payments WHERE status = 'success') AS total_transactions,
           (SELECT coalesce(sum(amount_paise), 0)::bigint FROM public.payments WHERE status = 'success') AS total_revenue_paise`,
        [days],
      ),
    ]);

    return {
      periodDays: days,
      totals: totals.rows[0],
      registrationsByDay: regSeries.rows,
      listingsByDay: listingSeries.rows,
      categoryDistribution: catDist.rows,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. SUPABASE DATABASE EXPLORER (strict read-only, identifier validated)
  // ---------------------------------------------------------------------------

  @Roles('super_admin')
  @Get('database/overview')
  async databaseOverview() {
    const start = Date.now();
    const res = await this.db.query(
      `SELECT
         current_database() AS database_name,
         pg_size_pretty(pg_database_size(current_database())) AS database_size,
         pg_database_size(current_database())::bigint AS database_size_bytes,
         version() AS postgres_version,
         (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS table_count,
         (SELECT count(*)::int FROM pg_stat_activity WHERE state = 'active') AS active_connections,
         (SELECT count(*)::int FROM pg_stat_activity) AS total_connections`,
    );
    return { ...res.rows[0], health: 'healthy', pingMs: Date.now() - start };
  }

  @Roles('super_admin')
  @Get('database/tables')
  async listTables() {
    const res = await this.db.query(
      `SELECT
         t.table_name,
         coalesce(s.n_live_tup, 0)::bigint AS approx_rows,
         pg_size_pretty(pg_total_relation_size(quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))) AS total_size
       FROM information_schema.tables t
       LEFT JOIN pg_stat_user_tables s
         ON s.schemaname = t.table_schema AND s.relname = t.table_name
       WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
       ORDER BY t.table_name ASC`,
    );
    return res.rows;
  }

  @Roles('super_admin')
  @Get('database/tables/:tableName')
  async inspectTable(
    @Param('tableName') tableName: string,
    @Query('limit') limit = '25',
  ) {
    if (!/^[a-z_][a-z0-9_]*$/.test(tableName)) {
      throw new BadRequestException('Invalid table identifier');
    }
    const existsRes = await this.db.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = $1`,
      [tableName],
    );
    if (!existsRes.rows[0]) throw new NotFoundException('Table not found');

    const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const [colsRes, idxRes, rowsRes] = await Promise.all([
      this.db.query(
        `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position ASC`,
        [tableName],
      ),
      this.db.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
        [tableName],
      ),
      this.db.query(`SELECT * FROM public."${tableName}" LIMIT $1`, [safeLimit]),
    ]);

    return {
      tableName,
      columns: colsRes.rows,
      indexes: idxRes.rows,
      rows: rowsRes.rows,
    };
  }

  // ---------------------------------------------------------------------------
  // 4. SUPABASE STORAGE EXPLORER (uses server-side Supabase client)
  // ---------------------------------------------------------------------------

  @Roles('super_admin')
  @Get('storage/buckets')
  async listBuckets() {
    const admin = this.supabase.getClient();
    if (!admin) throw new ServiceUnavailableException('Supabase Storage is not configured');
    const { data, error } = await admin.storage.listBuckets();
    if (error) throw new BadRequestException(error.message);
    return data ?? [];
  }

  @Roles('super_admin')
  @Get('storage/buckets/:bucket/files')
  async listBucketFiles(
    @Param('bucket') bucket: string,
    @Query('prefix') prefix = '',
    @Query('limit') limit = '50',
  ) {
    const admin = this.supabase.getClient();
    if (!admin) throw new ServiceUnavailableException('Supabase Storage is not configured');
    const { data, error } = await admin.storage.from(bucket).list(prefix, {
      limit: Math.min(Math.max(Number(limit) || 50, 1), 100),
      sortBy: { column: 'created_at', order: 'desc' },
    });
    if (error) throw new BadRequestException(error.message);
    return data ?? [];
  }

  @Roles('super_admin')
  @Delete('storage/buckets/:bucket/files')
  async deleteBucketFile(
    @CurrentUser() adminUser: AuthenticatedUser,
    @Param('bucket') bucket: string,
    @Body() body: { path: string },
  ) {
    if (!body?.path) throw new BadRequestException('File path is required');
    const admin = this.supabase.getClient();
    if (!admin) throw new ServiceUnavailableException('Supabase Storage is not configured');
    const { error } = await admin.storage.from(bucket).remove([body.path]);
    if (error) throw new BadRequestException(error.message);

    await this.audit.log({
      actorId: adminUser.id,
      actorRole: 'super_admin',
      action: 'storage.file_delete',
      resourceType: 'storage',
      resourceId: `${bucket}/${body.path}`,
    });
    return { deleted: true, bucket, path: body.path };
  }

  // ---------------------------------------------------------------------------
  // 5. CATEGORY MANAGEMENT (audited)
  // ---------------------------------------------------------------------------

  @Roles('super_admin')
  @Post('categories')
  async createCategory(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() body: { name: string; slug: string; iconKey: string; description?: string; sortOrder?: number },
  ) {
    const res = await this.db.query(
      `INSERT INTO public.categories (name, slug, icon_key, description, sort_order, is_active)
       VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
      [body.name, body.slug, body.iconKey ?? 'category', body.description ?? null, body.sortOrder ?? 99],
    );
    await this.audit.log({
      actorId: admin.id,
      actorRole: 'super_admin',
      action: 'category.create',
      resourceType: 'category',
      resourceId: res.rows[0].id,
      newValues: body as any,
    });
    return res.rows[0];
  }

  @Roles('super_admin')
  @Patch('categories/:id')
  async updateCategory(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { name?: string; isActive?: boolean; isPopular?: boolean; sortOrder?: number },
  ) {
    const res = await this.db.query(
      `UPDATE public.categories
       SET name = COALESCE($2, name),
           is_active = COALESCE($3, is_active),
           is_popular = COALESCE($4, is_popular),
           sort_order = COALESCE($5, sort_order),
           updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, body.name ?? null, body.isActive ?? null, body.isPopular ?? null, body.sortOrder ?? null],
    );
    if (!res.rows[0]) throw new NotFoundException('Category not found');
    await this.audit.log({
      actorId: admin.id,
      actorRole: 'super_admin',
      action: 'category.update',
      resourceType: 'category',
      resourceId: id,
      newValues: body as any,
    });
    return res.rows[0];
  }

  // ---------------------------------------------------------------------------
  // 6. SETTINGS & AUDIT LOGS
  // ---------------------------------------------------------------------------

  @Roles('super_admin')
  @Get('settings')
  async getAllSettings() {
    const res = await this.db.query('SELECT key, value, description, is_public, updated_at FROM public.platform_settings ORDER BY key ASC');
    return res.rows;
  }

  @Roles('super_admin')
  @Patch('settings/:key')
  async updateSetting(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('key') key: string,
    @Body() body: { value: unknown },
  ) {
    const res = await this.db.query(
      `UPDATE public.platform_settings SET value = $2::jsonb, updated_by = $3, updated_at = now()
       WHERE key = $1 RETURNING key, value, updated_at`,
      [key, JSON.stringify(body.value), admin.id],
    );
    await this.audit.log({
      actorId: admin.id,
      actorRole: 'super_admin',
      action: 'settings.update',
      resourceType: 'platform_settings',
      resourceId: key,
      newValues: { value: body.value },
    });
    return res.rows[0];
  }

  @Get('audit-logs')
  auditLogs(@Query('limit') limit = '50', @Query('offset') offset = '0') {
    return this.audit.list(Number(limit) || 50, Number(offset) || 0);
  }
}
