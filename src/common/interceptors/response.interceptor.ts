import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { FastifyRequest } from 'fastify';

export interface ApiMeta {
  request_id: string;
  timestamp: string;
  pagination?: Record<string, unknown>;
}

export interface ApiSuccessEnvelope<T> {
  success: true;
  message: string;
  data: T;
  meta: ApiMeta;
}

@Injectable()
export class ResponseEnvelopeInterceptor<T> implements NestInterceptor<T, ApiSuccessEnvelope<T>> {
  intercept(context: ExecutionContext, next: CallHandler): Observable<ApiSuccessEnvelope<T>> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const requestId = String(request?.id ?? 'unknown');

    return next.handle().pipe(
      map((payload: any) => {
        if (payload && typeof payload === 'object' && 'success' in payload && 'meta' in payload) {
          return payload;
        }
        const pagination =
          payload && typeof payload === 'object' && 'pagination' in payload
            ? payload.pagination
            : undefined;
        const message =
          payload && typeof payload === 'object' && typeof payload._message === 'string'
            ? payload._message
            : 'OK';
        const data =
          payload && typeof payload === 'object' && 'data' in payload && 'pagination' in payload
            ? payload.data
            : payload;

        return {
          success: true,
          message,
          data,
          meta: {
            request_id: requestId,
            timestamp: new Date().toISOString(),
            ...(pagination ? { pagination } : {}),
          },
        };
      }),
    );
  }
}
