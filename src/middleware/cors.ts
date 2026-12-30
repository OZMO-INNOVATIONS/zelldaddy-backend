import type { MiddlewareHandler } from 'hono';
import { getEnv } from '../config/env.js';
import type { AppEnv } from '../lib/types.js';

function isAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const allowList = getEnv()
    .ALLOWED_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (allowList.includes('*') || allowList.includes(origin)) return true;
  return (
    /^https?:\/\/localhost(:\d+)?$/.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin) ||
    /^https:\/\/([a-z0-9-]+\.)?zelldaddy\.com$/.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin)
  );
}

export const corsMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header('origin');
  const allowed = isAllowed(origin);
  if (origin && allowed) {
    c.header('access-control-allow-origin', origin);
    c.header('access-control-allow-credentials', 'true');
  } else if (!origin) {
    c.header('access-control-allow-origin', '*');
  }
  c.header('access-control-allow-methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  c.header(
    'access-control-allow-headers',
    'Content-Type, Authorization, Idempotency-Key, X-Idempotency-Key, X-Razorpay-Signature',
  );
  c.header('vary', 'Origin');

  if (c.req.method === 'OPTIONS') {
    return c.body(null, 204);
  }
  await next();
};
