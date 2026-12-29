import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable, map } from 'rxjs';

export interface ApiSuccessEnvelope<T> {
  success: true;
  message: string;
  data: T;
  pagination?: Record<string, unknown>;
}

@Injectable()
export class ResponseEnvelopeInterceptor<T> implements NestInterceptor<T, ApiSuccessEnvelope<T>> {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<ApiSuccessEnvelope<T>> {
    return next.handle().pipe(
      map((payload: any) => {
        if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
          return payload;
        }
        const pagination =
          payload && typeof payload === 'object' && 'pagination' in payload
            ? payload.pagination
            : undefined;
        const data =
          payload && typeof payload === 'object' && 'data' in payload && 'pagination' in payload
            ? payload.data
            : payload;

        return {
          success: true,
          message: 'OK',
          data,
          ...(pagination ? { pagination } : {}),
        };
      }),
    );
  }
}
