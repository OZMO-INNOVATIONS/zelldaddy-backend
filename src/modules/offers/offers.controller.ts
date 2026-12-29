import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { ChatGateway } from '../chat/chat.gateway';

class CreateOfferDto {
  @IsUUID() conversationId!: string;
  @IsInt() @Min(100) amountPaise!: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class CounterOfferDto {
  @IsInt() @Min(100) amountPaise!: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

@ApiTags('Offers')
@ApiBearerAuth()
@Controller('offers')
export class OffersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly gateway: ChatGateway,
  ) {}

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOfferDto) {
    const offer = await this.db.withTransaction(async (client) => {
      const cRes = await client.query('SELECT * FROM public.conversations WHERE id = $1 FOR UPDATE', [dto.conversationId]);
      const conv = cRes.rows[0];
      if (!conv) throw new NotFoundException('Conversation not found');
      if (conv.buyer_id !== user.id && conv.seller_id !== user.id) throw new ForbiddenException('Forbidden');
      const recipientId = conv.buyer_id === user.id ? conv.seller_id : conv.buyer_id;

      await client.query(
        "UPDATE public.offers SET status = 'expired' WHERE conversation_id = $1 AND sender_id = $2 AND status = 'pending'",
        [dto.conversationId, user.id],
      );

      const oRes = await client.query(
        `INSERT INTO public.offers (conversation_id, listing_id, sender_id, recipient_id, amount_paise, note, status)
         VALUES ($1,$2,$3,$4,$5,$6,'pending') RETURNING *`,
        [dto.conversationId, conv.listing_id, user.id, recipientId, dto.amountPaise, dto.note ?? null],
      );
      return oRes.rows[0];
    });
    this.gateway.emitOfferUpdate(dto.conversationId, offer);
    return offer;
  }

  @Post(':id/accept')
  async accept(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.respond(user.id, id, 'accepted');
  }

  @Post(':id/decline')
  async decline(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.respond(user.id, id, 'declined');
  }

  @Post(':id/counter')
  async counter(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: CounterOfferDto) {
    const res = await this.db.withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM public.offers WHERE id = $1 FOR UPDATE', [id]);
      const offer = cur.rows[0];
      if (!offer) throw new NotFoundException('Offer not found');
      if (offer.recipient_id !== user.id) throw new ForbiddenException('Only recipient can counter');
      if (offer.status !== 'pending') throw new BadRequestException(`Offer is already ${offer.status}`);

      await client.query("UPDATE public.offers SET status = 'countered', responded_at = now() WHERE id = $1", [id]);
      const cRes = await client.query(
        `INSERT INTO public.offers (conversation_id, listing_id, sender_id, recipient_id, amount_paise, note, status, parent_offer_id)
         VALUES ($1,$2,$3,$4,$5,$6,'pending',$7) RETURNING *`,
        [offer.conversation_id, offer.listing_id, user.id, offer.sender_id, dto.amountPaise, dto.note ?? null, offer.id],
      );
      return cRes.rows[0];
    });
    this.gateway.emitOfferUpdate(res.conversation_id, res);
    return res;
  }

  private async respond(userId: string, offerId: string, status: 'accepted' | 'declined') {
    const offer = await this.db.withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM public.offers WHERE id = $1 FOR UPDATE', [offerId]);
      const existing = cur.rows[0];
      if (!existing) throw new NotFoundException('Offer not found');
      if (existing.recipient_id !== userId) throw new ForbiddenException('Only recipient can respond');
      if (existing.status !== 'pending') throw new BadRequestException(`Offer is already ${existing.status}`);
      const upd = await client.query(
        'UPDATE public.offers SET status = $2::public.offer_status, responded_at = now() WHERE id = $1 RETURNING *',
        [offerId, status],
      );
      return upd.rows[0];
    });
    this.gateway.emitOfferUpdate(offer.conversation_id, offer);
    return offer;
  }
}
