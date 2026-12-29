import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import { FastifyRequest } from 'fastify';
import { AuthenticatedUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { PaymentsService } from './payments.service';

class CreatePaymentOrderDto {
  @IsIn(['listing_fee', 'listing_boost']) purpose!: 'listing_fee' | 'listing_boost';
  @IsUUID() listingId!: string;
  @IsOptional() @IsString() idempotencyKey?: string;
}

class VerifyPaymentDto {
  @IsString() razorpayOrderId!: string;
  @IsString() razorpayPaymentId!: string;
  @IsString() razorpaySignature!: string;
  @IsOptional() @IsString() method?: string;
}

@ApiTags('Payments & Boosts')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly db: DatabaseService,
  ) {}

  @ApiBearerAuth()
  @Post('orders')
  createOrder(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePaymentOrderDto) {
    return this.payments.createOrder(user.id, dto.purpose, dto.listingId, dto.idempotencyKey);
  }

  @ApiBearerAuth()
  @Post('verify')
  verify(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyPaymentDto) {
    return this.payments.verifyCheckout(
      user.id,
      dto.razorpayOrderId,
      dto.razorpayPaymentId,
      dto.razorpaySignature,
      dto.method,
    );
  }

  @Public()
  @Post('webhook')
  webhook(
    @Req() req: FastifyRequest,
    @Headers('x-razorpay-signature') sig: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ) {
    const raw = (req as any).rawBody;
    const rawBody = Buffer.isBuffer(raw) ? raw.toString('utf8') : (raw ?? JSON.stringify(req.body ?? {}));
    return this.payments.handleWebhook(rawBody, sig ?? '', eventId);
  }

  @ApiBearerAuth()
  @Get('history')
  async history(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT p.id, p.transaction_ref, p.listing_id, p.purpose, p.amount_paise, p.currency,
              p.status, p.method, p.verified_at, p.created_at, r.receipt_number
       FROM public.payments p
       LEFT JOIN public.transaction_receipts r ON r.payment_id = p.id
       WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 50`,
      [user.id],
    );
    return res.rows;
  }

  @ApiBearerAuth()
  @Get(':id')
  async getOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    const res = await this.db.query(
      'SELECT * FROM public.payments WHERE id = $1 AND user_id = $2',
      [id, user.id],
    );
    return res.rows[0] ?? null;
  }
}
