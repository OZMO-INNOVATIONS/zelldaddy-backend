import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { DatabaseService } from '../../database/database.service';
import { logger } from '../../common/logger';

@WebSocketGateway({
  cors: { origin: (process.env.ALLOWED_ORIGINS ?? '*').split(',').map((s) => s.trim()) },
  namespace: '/ws/chat',
})
export class ChatGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly db: DatabaseService,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const token =
        (client.handshake.auth?.token as string | undefined) ??
        client.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');
      if (!token) {
        client.disconnect(true);
        return;
      }
      const sb = this.supabase.getClient() ?? this.supabase.getPublicClient();
      if (!sb) {
        client.disconnect(true);
        return;
      }
      const { data, error } = await sb.auth.getUser(token);
      if (error || !data?.user) {
        client.disconnect(true);
        return;
      }
      client.data.userId = data.user.id;
      client.join(`user:${data.user.id}`);
    } catch (err) {
      logger.warn({ err: String(err) }, 'WebSocket auth rejected');
      client.disconnect(true);
    }
  }

  @SubscribeMessage('join_conversation')
  async handleJoin(@ConnectedSocket() client: Socket, @MessageBody() payload: { conversationId: string }) {
    const userId = client.data.userId as string | undefined;
    if (!userId || !payload?.conversationId) return { joined: false };

    const res = await this.db.query(
      'SELECT id FROM public.conversations WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)',
      [payload.conversationId, userId],
    );
    if (!res.rows[0]) return { joined: false, error: 'Forbidden' };

    await client.join(`conv:${payload.conversationId}`);
    return { joined: true, conversationId: payload.conversationId };
  }

  @SubscribeMessage('leave_conversation')
  async handleLeave(@ConnectedSocket() client: Socket, @MessageBody() payload: { conversationId: string }) {
    if (payload?.conversationId) {
      await client.leave(`conv:${payload.conversationId}`);
    }
    return { left: true };
  }

  @SubscribeMessage('typing')
  handleTyping(@ConnectedSocket() client: Socket, @MessageBody() payload: { conversationId: string; isTyping: boolean }) {
    const userId = client.data.userId as string | undefined;
    if (!userId || !payload?.conversationId) return;
    client.to(`conv:${payload.conversationId}`).emit('typing', {
      conversationId: payload.conversationId,
      userId,
      isTyping: Boolean(payload.isTyping),
    });
  }

  emitNewMessage(conversationId: string, message: Record<string, unknown>) {
    this.server?.to(`conv:${conversationId}`).emit('new_message', message);
  }

  emitOfferUpdate(conversationId: string, offer: Record<string, unknown>) {
    this.server?.to(`conv:${conversationId}`).emit('offer_update', offer);
  }
}
