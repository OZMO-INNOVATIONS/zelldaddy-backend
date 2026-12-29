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

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const resp = exception.getResponse() as any;
      if (typeof resp === 'string') {
        message = resp;
      } else if (resp && typeof resp === 'object') {
        errorCode = resp.errorCode ?? resp.error ?? this.statusToCode(status);
        message = Array.isArray(resp.message) ? resp.message.join('; ') : resp.message ?? message;
        if (Array.isArray(resp.message)) {
          details = { validation: resp.message };
        }
      }
    } else if (exception && typeof exception === 'object' && 'code' in exception) {
      const pgErr = exception as { code?: string; message?: string };
      if (pgErr.code === '23505') {
        status = HttpStatus.CONFLICT;
        errorCode = 'CONFLICT';
        message = 'A record with this value already exists';
      } else if (pgErr.code === '23503' || pgErr.code === '22P02' || pgErr.code === '22023') {
        status = HttpStatus.BAD_REQUEST;
        errorCode = 'INVALID_REFERENCE';
        message = 'Invalid input or reference';
      } else if (pgErr.code === '42501') {
        status = HttpStatus.FORBIDDEN;
        errorCode = 'FORBIDDEN';
        message = 'You do not have permission to perform this action';
      }
    }

    if (status >= 500) {
      logger.error(
        {
          reqId: request.id,
          method: request.method,
          url: request.url,
          status,
          err: exception instanceof Error ? exception.message : String(exception),
        },
        'Unhandled request error',
      );
    }

    reply.status(status).send({
      success: false,
      errorCode,
      message,
      requestId: request.id,
      ...(details ? { details } : {}),
    });
  }

  private statusToCode(status: number): string {
    switch (status) {
      case 400:
        return 'VALIDATION_ERROR';
      case 401:
        return 'UNAUTHORIZED';
      case 403:
        return 'FORBIDDEN';
      case 404:
        return 'NOT_FOUND';
      case 409:
        return 'CONFLICT';
      case 429:
        return 'RATE_LIMITED';
      default:
        return 'REQUEST_ERROR';
    }
  }
}
