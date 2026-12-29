import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

class CreateReportDto {
  @IsIn(['listing', 'user', 'conversation', 'message']) targetType!: string;
  @IsUUID() targetId!: string;
  @IsString() @MinLength(3) @MaxLength(100) reason!: string;
  @IsOptional() @IsString() @MaxLength(1500) details?: string;
}

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly db: DatabaseService) {}

  @Post()
  async submit(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateReportDto) {
    const res = await this.db.query(
      `INSERT INTO public.reports (reporter_id, target_type, target_id, reason, details)
       VALUES ($1, $2::public.report_target_type, $3, $4, $5)
       RETURNING id, target_type, target_id, status, created_at`,
      [user.id, dto.targetType, dto.targetId, dto.reason, dto.details ?? null],
    );
    return res.rows[0];
  }
}
