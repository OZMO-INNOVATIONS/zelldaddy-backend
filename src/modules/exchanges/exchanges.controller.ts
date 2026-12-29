import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

class CreateExchangeDto {
  @IsUUID() requestedListingId!: string;
  @IsOptional() @IsUUID() offeredListingId?: string;
  @IsOptional() @IsInt() @Min(0) cashTopupPaise?: number;
  @IsOptional() @IsString() @MaxLength(1000) message?: string;
}

@ApiTags('Exchanges')
@ApiBearerAuth()
@Controller('exchanges')
export class ExchangesController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async listMine(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT e.*,
              req_l.title AS requested_title,
              off_l.title AS offered_title
       FROM public.exchange_requests e
       JOIN public.listings req_l ON req_l.id = e.requested_listing_id
       LEFT JOIN public.listings off_l ON off_l.id = e.offered_listing_id
       WHERE e.requester_id = $1 OR e.receiver_id = $1
       ORDER BY e.created_at DESC
       LIMIT 50`,
      [user.id],
    );
    return res.rows;
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateExchangeDto) {
    return this.db.withTransaction(async (client) => {
      const targetRes = await client.query(
        'SELECT id, seller_id, status FROM public.listings WHERE id = $1',
        [dto.requestedListingId],
      );
      const target = targetRes.rows[0];
      if (!target || target.status !== 'active') {
        throw new NotFoundException({ errorCode: 'LISTING_NOT_FOUND', message: 'Requested listing is not available' });
      }
      if (target.seller_id === user.id) {
        throw new BadRequestException({ errorCode: 'VALIDATION_ERROR', message: 'Cannot request exchange on your own listing' });
      }

      if (dto.offeredListingId) {
        const offeredRes = await client.query(
          'SELECT id, seller_id, status FROM public.listings WHERE id = $1',
          [dto.offeredListingId],
        );
        const offered = offeredRes.rows[0];
        if (!offered || offered.seller_id !== user.id || offered.status !== 'active') {
          throw new ForbiddenException({
            errorCode: 'LISTING_PERMISSION_DENIED',
            message: 'Offered listing must be an active listing you own',
          });
        }
      }

      try {
        const ins = await client.query(
          `INSERT INTO public.exchange_requests
             (requester_id, receiver_id, requested_listing_id, offered_listing_id, cash_topup_paise, message, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'pending')
           RETURNING *`,
          [
            user.id,
            target.seller_id,
            dto.requestedListingId,
            dto.offeredListingId ?? null,
            dto.cashTopupPaise ?? 0,
            dto.message ?? null,
          ],
        );
        const exchange = ins.rows[0];

        await client.query(
          `INSERT INTO public.exchange_status_history (exchange_id, from_status, to_status, changed_by, reason)
           VALUES ($1, NULL, 'pending', $2, 'Exchange request submitted')`,
          [exchange.id, user.id],
        );
        return exchange;
      } catch (err: any) {
        if (err?.code === '23505') {
          throw new ConflictException({
            errorCode: 'EXCHANGE_ALREADY_EXISTS',
            message: 'A pending exchange request already exists for these listings',
          });
        }
        throw err;
      }
    });
  }

  @Post(':id/accept')
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transition(user.id, id, 'accepted', 'receiver');
  }

  @Post(':id/reject')
  reject(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transition(user.id, id, 'rejected', 'receiver');
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transition(user.id, id, 'cancelled', 'requester');
  }

  @Post(':id/complete')
  complete(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.transition(user.id, id, 'completed', 'both');
  }

  private async transition(
    userId: string,
    exchangeId: string,
    targetStatus: 'accepted' | 'rejected' | 'cancelled' | 'completed',
    actor: 'requester' | 'receiver' | 'both',
  ) {
    return this.db.withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM public.exchange_requests WHERE id = $1 FOR UPDATE', [exchangeId]);
      const ex = cur.rows[0];
      if (!ex) throw new NotFoundException({ errorCode: 'EXCHANGE_NOT_FOUND', message: 'Exchange request not found' });

      const isAllowedActor =
        (actor === 'receiver' && ex.receiver_id === userId) ||
        (actor === 'requester' && ex.requester_id === userId) ||
        (actor === 'both' && (ex.requester_id === userId || ex.receiver_id === userId));
      if (!isAllowedActor) {
        throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'You are not allowed to perform this exchange action' });
      }

      const validFrom = targetStatus === 'completed' ? ['accepted'] : ['pending'];
      if (!validFrom.includes(ex.status)) {
        throw new BadRequestException({
          errorCode: 'EXCHANGE_INVALID_STATUS',
          message: `Cannot move exchange from ${ex.status} to ${targetStatus}`,
        });
      }

      const upd = await client.query(
        `UPDATE public.exchange_requests
         SET status = $2::public.exchange_status,
             responded_at = CASE WHEN $2 IN ('accepted','rejected') THEN now() ELSE responded_at END,
             completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END
         WHERE id = $1 RETURNING *`,
        [exchangeId, targetStatus],
      );

      await client.query(
        `INSERT INTO public.exchange_status_history (exchange_id, from_status, to_status, changed_by)
         VALUES ($1, $2, $3, $4)`,
        [exchangeId, ex.status, targetStatus, userId],
      );

      return upd.rows[0];
    });
  }
}
