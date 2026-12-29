import { Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('Favorites')
@ApiBearerAuth()
@Controller('favorites')
export class FavoritesController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT l.id, l.title, l.price_paise, l.condition, l.area, l.city, l.status, f.created_at AS favorited_at,
              (SELECT li.public_url FROM public.listing_images li WHERE li.listing_id = l.id ORDER BY li.is_cover DESC, li.sort_order ASC LIMIT 1) AS cover_image_url
       FROM public.favorites f
       JOIN public.listings l ON l.id = f.listing_id
       WHERE f.user_id = $1 ORDER BY f.created_at DESC LIMIT 100`,
      [user.id],
    );
    return res.rows;
  }

  @Post(':listingId')
  async add(@CurrentUser() user: AuthenticatedUser, @Param('listingId') listingId: string) {
    await this.db.query(
      'INSERT INTO public.favorites (user_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [user.id, listingId],
    );
    return { favorited: true, listingId };
  }

  @Delete(':listingId')
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('listingId') listingId: string) {
    await this.db.query('DELETE FROM public.favorites WHERE user_id = $1 AND listing_id = $2', [user.id, listingId]);
    return { favorited: false, listingId };
  }
}
