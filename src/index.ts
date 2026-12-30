import { Hono } from 'hono';
import { getPublicSupabase, isSupabaseConfigured } from './config/supabase.js';
import { toCamelCase } from './lib/camel.js';
import { fail, ok } from './lib/envelope.js';
import { AppError } from './lib/errors.js';
import type { AppEnv } from './lib/types.js';
import { corsMiddleware } from './middleware/cors.js';
import { requestIdMiddleware, securityHeadersMiddleware } from './middleware/request-id.js';
import { authRoutes } from './modules/auth/routes.js';
import { usersRoutes } from './modules/users/routes.js';
import { locationRoutes } from './modules/location/routes.js';
import { categoriesRoutes } from './modules/categories/routes.js';
import { listingsRoutes } from './modules/listings/routes.js';
import { searchRoutes } from './modules/search/routes.js';
import { mediaRoutes } from './modules/media/routes.js';
import { favoritesRoutes } from './modules/favorites/routes.js';
import { sellersRoutes } from './modules/sellers/routes.js';
import { chatsRoutes } from './modules/chats/routes.js';
import { offersRoutes } from './modules/offers/routes.js';
import { paymentsRoutes } from './modules/payments/routes.js';
import { notificationsRoutes } from './modules/notifications/routes.js';
import { reportsRoutes } from './modules/reports/routes.js';
import { adminRoutes, superAdminRoutes } from './modules/admin/routes.js';
import { hooksRoutes } from './modules/hooks/routes.js';

export const app = new Hono<AppEnv>();

// Global middleware (zero NestJS, zero Fastify, zero path-to-regexp!)
app.use('*', requestIdMiddleware);
app.use('*', securityHeadersMiddleware);
app.use('*', corsMiddleware);

// Global error & 404 handlers
app.onError((err, c) => fail(c, err));
app.notFound((c) => fail(c, new AppError('NOT_FOUND', `Route not found: ${c.req.method} ${c.req.path}`, 404)));

const api = new Hono<AppEnv>();

// Health & public config
api.get('/health', async (c) => {
  return ok(c, {
    status: 'ok',
    service: 'zelldaddy-backend',
    runtime: 'hono',
    region: process.env.VERCEL_REGION ?? 'local',
    supabaseConfigured: isSupabaseConfigured(),
    timestamp: new Date().toISOString(),
  });
});

api.get('/settings/public', async (c) => {
  const sb = getPublicSupabase();
  const { data } = await sb
    .from('platform_settings')
    .select('key, value')
    .eq('is_public', true);
  const settings: Record<string, unknown> = {};
  for (const row of data ?? []) {
    settings[String(row.key)] = row.value;
  }
  return ok(c, toCamelCase(settings));
});

// OpenAPI 3.1 contract endpoint
api.get('/openapi.json', (c) =>
  c.json({
    openapi: '3.1.0',
    info: {
      title: 'ZellDaddy Marketplace API',
      version: '2.0.0',
      description: 'Hono + TypeScript strict + Supabase PostgreSQL/PostGIS API (Vercel bom1)',
    },
    servers: [
      { url: 'https://zelldaddy-backend.vercel.app/api/v1', description: 'Production' },
      { url: 'http://localhost:3000/api/v1', description: 'Local Development' },
    ],
    paths: {
      '/health': { get: { summary: 'Health check' } },
      '/settings/public': { get: { summary: 'Public platform settings' } },
      '/auth/otp/send': { post: { summary: 'Send 6-digit Indian mobile OTP' } },
      '/auth/otp/resend': { post: { summary: 'Resend OTP (30s cooldown)' } },
      '/auth/otp/verify': { post: { summary: 'Verify OTP and issue session' } },
      '/auth/login': { post: { summary: 'Email login (Super Admin / Moderator)' } },
      '/auth/oauth': { post: { summary: 'Google / Apple OAuth login' } },
      '/auth/refresh': { post: { summary: 'Single-flight session refresh' } },
      '/auth/logout': { post: { summary: 'Logout and revoke session' } },
      '/auth/me': { get: { summary: 'Current user & roles' } },
      '/users/me': { get: {}, patch: {}, delete: {} },
      '/users/me/settings': { get: {}, patch: {} },
      '/users/me/devices': { post: {} },
      '/users/me/devices/{id}': { delete: {} },
      '/users/me/recent-searches': { get: {}, delete: {} },
      '/users/{id}/public': { get: {} },
      '/location/reverse-geocode': { post: {} },
      '/locations/nearby': { get: {} },
      '/categories': { get: {} },
      '/categories/{id}': { get: {} },
      '/listings/home': { get: {} },
      '/listings': { get: {}, post: {} },
      '/listings/me/mine': { get: {} },
      '/listings/{id}': { get: {}, patch: {}, delete: {} },
      '/listings/{id}/mark-sold': { post: {} },
      '/listings/{id}/pause': { post: {} },
      '/listings/{id}/resume': { post: {} },
      '/listings/{id}/renew': { post: {} },
      '/search/suggestions': { get: {} },
      '/media/signed-upload': { post: {} },
      '/favorites': { get: {} },
      '/favorites/{listingId}': { post: {}, delete: {} },
      '/sellers/{id}/listings': { get: {} },
      '/sellers/{id}/follow': { post: {}, delete: {} },
      '/chats/start': { post: {} },
      '/chats': { get: {} },
      '/chats/read-all': { post: {} },
      '/chats/{id}/messages': { get: {}, post: {} },
      '/chats/{id}/read': { post: {} },
      '/offers': { post: {} },
      '/offers/{id}/accept': { post: {} },
      '/offers/{id}/decline': { post: {} },
      '/offers/{id}/counter': { post: {} },
      '/payments/orders': { post: {} },
      '/payments/verify': { post: {} },
      '/payments/webhook': { post: {} },
      '/payments/history': { get: {} },
      '/payments/{id}': { get: {} },
      '/notifications': { get: {} },
      '/notifications/read-all': { post: {} },
      '/notifications/{id}/read': { post: {} },
      '/reports': { post: {} },
      '/admin/dashboard': { get: {} },
      '/admin/users': { get: {} },
      '/admin/listings': { get: {} },
      '/admin/payments': { get: {} },
      '/admin/reports': { get: {} },
      '/admin/listings/{id}/moderate': { patch: {} },
      '/admin/users/{id}/status': { patch: {} },
      '/super-admin/settings': { get: {} },
      '/super-admin/settings/{key}': { patch: {} },
      '/super-admin/audit-logs': { get: {} },
      '/hooks/supabase/send-sms': { post: {} },
    },
  }),
);

// Mount domain modules
api.route('/auth', authRoutes);
api.route('/users', usersRoutes);
api.route('/', locationRoutes);
api.route('/categories', categoriesRoutes);
api.route('/listings', listingsRoutes);
api.route('/search', searchRoutes);
api.route('/media', mediaRoutes);
api.route('/favorites', favoritesRoutes);
api.route('/sellers', sellersRoutes);
api.route('/chats', chatsRoutes);
api.route('/offers', offersRoutes);
api.route('/payments', paymentsRoutes);
api.route('/notifications', notificationsRoutes);
api.route('/reports', reportsRoutes);
api.route('/admin', adminRoutes);
api.route('/super-admin', superAdminRoutes);
api.route('/hooks', hooksRoutes);

app.route('/api/v1', api);

// Vercel Functions natively invokes default-exported Hono apps!
export default app;
