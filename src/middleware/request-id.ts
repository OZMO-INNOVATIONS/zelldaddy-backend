import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../lib/types.js';

export const requestIdMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const incoming = c.req.header('x-request-id') || c.req.header('x-vercel-id');
  const id = incoming && incoming.length <= 128 ? incoming : `req-${randomUUID().slice(0, 12)}`;
  c.set('requestId', id);
  c.header('x-request-id', id);
  await next();
};

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('x-frame-options', 'DENY');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
};
