import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get()
  async check() {
    const dbStatus = await this.db.healthCheck();
    return {
      status: dbStatus.connected ? 'ok' : 'degraded',
      service: 'zelldaddy-backend',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      database: {
        connected: dbStatus.connected,
        ...(dbStatus.latencyMs !== undefined ? { latencyMs: dbStatus.latencyMs } : {}),
      },
    };
  }

  @Public()
  @Get('ready')
  async ready() {
    const dbStatus = await this.db.healthCheck();
    if (!dbStatus.connected) {
      throw new ServiceUnavailableException({
        errorCode: 'SERVICE_UNAVAILABLE',
        message: 'Database dependency is not ready',
      });
    }
    return {
      status: 'ready',
      database: { connected: true, latencyMs: dbStatus.latencyMs },
      timestamp: new Date().toISOString(),
    };
  }
}
