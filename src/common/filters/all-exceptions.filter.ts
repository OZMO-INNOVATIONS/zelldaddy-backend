import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { logger } from '../logger';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const requestId = String(request?.id ?? 'unknown');

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'Unable to process request. Please try again.';
    let details: Array<{ field?: string; message: string }> = [];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const resp = exception.getResponse() as any;
      if (typeof resp === 'string') {
        message = resp;
        code = this.statusToCode(status);
      } else if (resp && typeof resp === 'object') {
        code = resp.errorCode ?? resp.code ?? this.statusToCode(status);
        if (Array.isArray(resp.message)) {
          message = resp.message[0] ?? 'Validation failed';
          details = resp.message.map((m: string) => ({ message: m }));
        } else {
          message = resp.message ?? message;
        }
      }
    } else if (exception && typeof exception === 'object' && 'code' in exception) {
      const pgErr = exception as { code?: string };
      if (pgErr.code === '23505') {
        status = HttpStatus.CONFLICT;
        code = 'CONFLICT';
        message = 'A duplicate record already exists.';
      } else if (pgErr.code === '23503' || pgErr.code === '22P02' || pgErr.code === '22023') {
        status = HttpStatus.BAD_REQUEST;
        code = 'VALIDATION_ERROR';
        message = 'Invalid input or reference.';
      } else if (pgErr.code === '42501') {
        status = HttpStatus.FORBIDDEN;
        code = 'FORBIDDEN';
        message = 'You do not have permission to perform this action.';
      } else {
        code = 'DATABASE_ERROR';
      }
    }

    if (status >= 500) {
      logger.error(
        {
          request_id: requestId,
          method: request.method,
          url: request.url,
          status,
          code,
          err: exception instanceof Error ? exception.message : String(exception),
        },
        'Unhandled request error',
      );
    }

    reply.status(status).send({
      success: false,
      message,
      error: {
        code,
        details,
      },
      meta: {
        request_id: requestId,
        timestamp: new Date().toISOString(),
      },
    });
  }

  private statusToCode(status: number): string {
    switch (status) {
      case 400:
        return 'BAD_REQUEST';
      case 401:
        return 'AUTH_SESSION_EXPIRED';
      case 403:
        return 'FORBIDDEN';
      case 404:
        return 'RESOURCE_NOT_FOUND';
      case 409:
        return 'CONFLICT';
      case 422:
        return 'VALIDATION_ERROR';
      case 429:
        return 'RATE_LIMIT_EXCEEDED';
      case 502:
        return 'UPSTREAM_SERVICE_ERROR';
      case 503:
        return 'SERVICE_UNAVAILABLE';
      case 504:
        return 'GATEWAY_TIMEOUT';
      default:
        return 'INTERNAL_SERVER_ERROR';
    }
  }
}
