import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT id, type, title, body, data, is_read, read_at, created_at
       FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.id],
    );
    return res.rows;
  }

  @Post(':id/read')
  async markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.db.query(
      'UPDATE public.notifications SET is_read = true, read_at = now() WHERE id = $1 AND user_id = $2',
      [id, user.id],
    );
    return { read: true };
  }

  @Post('read-all')
  async markAllRead(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      'UPDATE public.notifications SET is_read = true, read_at = now() WHERE user_id = $1 AND is_read = false',
      [user.id],
    );
    return { updatedCount: res.rowCount ?? 0 };
  }
}
