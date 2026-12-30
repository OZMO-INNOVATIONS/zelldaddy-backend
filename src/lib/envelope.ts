import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { AppError } from './errors.js';
import { logger } from './logger.js';

export function ok<T>(
  c: Context,
  data: T,
  message = 'OK',
  status: ContentfulStatusCode = 200,
): Response {
  return c.json(
    {
      success: true,
      message,
      data,
    },
    status,
  );
}

export function fail(c: Context, err: unknown): Response {
  const requestId = String(c.get('requestId') ?? 'req-unknown');

  if (err instanceof AppError) {
    return c.json(
      {
        success: false,
        errorCode: err.code,
        message: err.message,
        requestId,
        details: err.details,
      },
      err.status,
    );
  }

  logger.error('unhandled_error', {
    requestId,
    path: c.req.path,
    method: c.req.method,
    error: err instanceof Error ? err.message : String(err),
  });

  return c.json(
    {
      success: false,
      errorCode: 'INTERNAL_ERROR',
      message: 'Something went wrong. Please try again.',
      requestId,
      details: {},
    },
    500,
  );
}
