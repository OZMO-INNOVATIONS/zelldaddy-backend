import { Module } from '@nestjs/common';
import { OffersController } from './offers.controller';
import { ChatModule } from '../chat/chat.module';

@Module({ imports: [ChatModule], controllers: [OffersController] })
export class OffersModule {}
