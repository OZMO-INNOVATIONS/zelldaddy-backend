import { BadRequestException, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('Sellers & Follows')
@Controller('sellers')
export class FollowsController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get(':id/listings')
  async sellerListings(@Param('id') sellerId: string) {
    const res = await this.db.query(
      `SELECT id, title, price_paise, condition, area, city, is_featured, created_at
       FROM public.listings WHERE seller_id = $1 AND status = 'active'
       ORDER BY created_at DESC LIMIT 50`,
      [sellerId],
    );
    return res.rows;
  }

  @ApiBearerAuth()
  @Post(':id/follow')
  async follow(@CurrentUser() user: AuthenticatedUser, @Param('id') sellerId: string) {
    if (user.id === sellerId) throw new BadRequestException('Cannot follow yourself');
    await this.db.query(
      'INSERT INTO public.seller_follows (follower_id, seller_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [user.id, sellerId],
    );
    return { following: true, sellerId };
  }

  @ApiBearerAuth()
  @Delete(':id/follow')
  async unfollow(@CurrentUser() user: AuthenticatedUser, @Param('id') sellerId: string) {
    await this.db.query('DELETE FROM public.seller_follows WHERE follower_id = $1 AND seller_id = $2', [user.id, sellerId]);
    return { following: false, sellerId };
  }
}
