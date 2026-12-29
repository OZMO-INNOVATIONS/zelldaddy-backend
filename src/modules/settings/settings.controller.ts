import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('System Settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('public')
  async getPublicSettings() {
    const res = await this.db.query(
      'SELECT key, value, description FROM public.platform_settings WHERE is_public = true ORDER BY key ASC',
    );
    const map: Record<string, unknown> = {};
    for (const row of res.rows) map[row.key] = row.value;
    return map;
  }
}
