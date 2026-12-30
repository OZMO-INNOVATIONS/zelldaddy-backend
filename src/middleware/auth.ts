import type { MiddlewareHandler } from 'hono';
import { getSecretSupabase } from '../config/supabase.js';
import { AppError } from '../lib/errors.js';
import type { AppEnv, AppRole } from '../lib/types.js';

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    throw new AppError('UNAUTHORIZED', 'Missing or invalid authorization token', 401);
  }
  const token = header.slice(7).trim();
  const secret = getSecretSupabase();

  const { data, error } = await secret.auth.getUser(token);
  if (error || !data.user) {
    throw new AppError('UNAUTHORIZED', 'Invalid or expired access token', 401);
  }

  const [{ data: profile }, { data: roleRows }] = await Promise.all([
    secret.from('profiles').select('account_status').eq('id', data.user.id).maybeSingle(),
    secret.from('user_roles').select('role').eq('user_id', data.user.id),
  ]);

  if (profile && profile.account_status !== 'active') {
    throw new AppError('FORBIDDEN', `Your account is ${profile.account_status}`, 403);
  }

  const roles: AppRole[] =
    roleRows && roleRows.length > 0
      ? roleRows.map((r) => r.role as AppRole)
      : ['user'];

  c.set('user', {
    id: data.user.id,
    email: data.user.email,
    phone: data.user.phone,
    roles,
    accessToken: token,
  });

  await next();
};

export function requireRoles(...allowed: AppRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    const hasRole = allowed.some((r) => user.roles.includes(r));
    if (!hasRole) {
      throw new AppError('FORBIDDEN', 'You do not have permission to perform this action', 403);
    }
    await next();
  };
}
