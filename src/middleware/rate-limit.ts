import type { MiddlewareHandler } from 'hono';
import { getRedis } from '../config/redis.js';
import { AppError } from '../lib/errors.js';
import type { AppEnv } from '../lib/types.js';

export function rateLimit(prefix: string, maxRequests: number, windowSeconds: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const redis = getRedis();
    if (!redis) {
      await next();
      return;
    }
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'unknown';
    const key = `zd:rl:${prefix}:${ip}`;
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
    if (count > maxRequests) {
      throw new AppError('RATE_LIMITED', 'Too many requests. Please try again shortly.', 429);
    }
    await next();
  };
}
