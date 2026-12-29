import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { ChatGateway } from './chat.gateway';

class StartChatDto {
  @IsUUID() listingId!: string;
}

class SendMessageDto {
  @IsOptional() @IsIn(['text', 'image', 'offer', 'location', 'system']) messageType?: string;
  @IsOptional() @IsString() @MaxLength(2000) body?: string;
  @IsOptional() @IsObject() metadata?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(128) clientMessageId?: string;
}

@ApiTags('Chat & Messaging')
@ApiBearerAuth()
@Controller('chats')
export class ChatController {
  constructor(
    private readonly db: DatabaseService,
    private readonly gateway: ChatGateway,
  ) {}

  @Post('start')
  async startOrGet(@CurrentUser() user: AuthenticatedUser, @Body() dto: StartChatDto) {
    const lRes = await this.db.query('SELECT seller_id, status FROM public.listings WHERE id = $1', [dto.listingId]);
    const listing = lRes.rows[0];
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.seller_id === user.id) throw new BadRequestException('Cannot chat with yourself');

    const res = await this.db.query(
      `INSERT INTO public.conversations (listing_id, buyer_id, seller_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (listing_id, buyer_id) DO UPDATE SET updated_at = now()
       RETURNING *`,
      [dto.listingId, user.id, listing.seller_id],
    );
    return res.rows[0];
  }

  @Get()
  async listConversations(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT c.*, l.title AS listing_title, l.price_paise AS listing_price_paise,
              CASE WHEN c.buyer_id = $1 THEN c.buyer_unread_count ELSE c.seller_unread_count END AS unread_count
       FROM public.conversations c
       JOIN public.listings l ON l.id = c.listing_id
       WHERE c.buyer_id = $1 OR c.seller_id = $1
       ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC
       LIMIT 50`,
      [user.id],
    );
    return res.rows;
  }

  @Get(':id/messages')
  async getMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') conversationId: string,
    @Query('before') before?: string,
    @Query('limit') limit = '30',
  ) {
    const authCheck = await this.db.query(
      'SELECT id FROM public.conversations WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)',
      [conversationId, user.id],
    );
    if (!authCheck.rows[0]) throw new ForbiddenException('Not a participant in this conversation');

    const res = await this.db.query(
      `SELECT id, conversation_id, sender_id, message_type, body, metadata, client_message_id, created_at
       FROM public.messages
       WHERE conversation_id = $1
         AND ($2::timestamptz IS NULL OR created_at < $2::timestamptz)
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [conversationId, before ?? null, Math.min(Number(limit) || 30, 50)],
    );
    return res.rows;
  }

  @Post(':id/messages')
  async sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') conversationId: string,
    @Body() dto: SendMessageDto,
  ) {
    const msgType = dto.messageType ?? 'text';
    if (msgType === 'text' && !dto.body?.trim()) {
      throw new BadRequestException('Message body cannot be empty');
    }

    const msg = await this.db.withTransaction(async (client) => {
      const cRes = await client.query('SELECT * FROM public.conversations WHERE id = $1 FOR UPDATE', [conversationId]);
      const conv = cRes.rows[0];
      if (!conv) throw new NotFoundException('Conversation not found');
      if (conv.buyer_id !== user.id && conv.seller_id !== user.id) throw new ForbiddenException('Forbidden');

      if (dto.clientMessageId) {
        const dup = await client.query(
          'SELECT * FROM public.messages WHERE conversation_id = $1 AND sender_id = $2 AND client_message_id = $3',
          [conversationId, user.id, dto.clientMessageId],
        );
        if (dup.rows[0]) return dup.rows[0];
      }

      const mRes = await client.query(
        `INSERT INTO public.messages (conversation_id, sender_id, message_type, body, metadata, client_message_id)
         VALUES ($1, $2, $3::public.message_type, $4, $5, $6) RETURNING *`,
        [conversationId, user.id, msgType, dto.body ?? null, JSON.stringify(dto.metadata ?? {}), dto.clientMessageId ?? null],
      );
      const created = mRes.rows[0];
      const preview = msgType === 'image' ? 'Photo' : (dto.body ?? '').slice(0, 120);

      await client.query(
        `UPDATE public.conversations
         SET last_message_id = $2, last_message_preview = $3, last_message_type = $4::public.message_type, last_message_at = $5,
             buyer_unread_count = CASE WHEN seller_id = $6 THEN buyer_unread_count + 1 ELSE buyer_unread_count END,
             seller_unread_count = CASE WHEN buyer_id = $6 THEN seller_unread_count + 1 ELSE seller_unread_count END
         WHERE id = $1`,
        [conversationId, created.id, preview, msgType, created.created_at, user.id],
      );
      return created;
    });

    this.gateway.emitNewMessage(conversationId, msg);
    return msg;
  }

  @Post(':id/read')
  async markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') conversationId: string) {
    await this.db.query(
      `UPDATE public.conversations
       SET buyer_unread_count = CASE WHEN buyer_id = $2 THEN 0 ELSE buyer_unread_count END,
           seller_unread_count = CASE WHEN seller_id = $2 THEN 0 ELSE seller_unread_count END
       WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)`,
      [conversationId, user.id],
    );
    return { read: true };
  }
}
