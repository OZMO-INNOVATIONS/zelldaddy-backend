import { Hono } from 'hono';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';

export const categoriesRoutes = new Hono<AppEnv>();

categoriesRoutes.get('/', async (c) => {
  // Explicitly filter is_active=true; avoids anon hitting private.is_admin() in RLS policy
  const sb = getSecretSupabase();
  const [{ data: cats, error: cErr }, { data: subs }] = await Promise.all([
    sb
      .from('categories')
      .select('id, name, slug, icon_key, description, spec_schema, is_popular, sort_order')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
    sb
      .from('subcategories')
      .select('id, category_id, name, slug, spec_schema, sort_order')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
  ]);
  if (cErr) throw new AppError('INTERNAL_ERROR', 'Could not fetch categories', 500);

  const grouped = new Map<string, Array<Record<string, unknown>>>();
  for (const s of subs ?? []) {
    const cid = String(s.category_id);
    const list = grouped.get(cid) ?? [];
    list.push(toCamelCase<Record<string, unknown>>(s));
    grouped.set(cid, list);
  }
  const items = (cats ?? []).map((cat) => ({
    ...toCamelCase<Record<string, unknown>>(cat),
    subcategories: grouped.get(String(cat.id)) ?? [],
  }));
  return ok(c, { items, nextCursor: null });
});

categoriesRoutes.get('/:id', async (c) => {
  const sb = getSecretSupabase();
  const id = c.req.param('id');
  const { data: cat } = await sb
    .from('categories')
    .select('id, name, slug, icon_key, description, spec_schema, is_popular, sort_order')
    .eq('id', id)
    .eq('is_active', true)
    .maybeSingle();
  if (!cat) throw new AppError('NOT_FOUND', 'Category not found', 404);

  const { data: subs } = await sb
    .from('subcategories')
    .select('id, name, slug, spec_schema, sort_order')
    .eq('category_id', id)
    .eq('is_active', true)
    .order('sort_order', { ascending: true });

  return ok(c, {
    ...toCamelCase<Record<string, unknown>>(cat),
    subcategories: toCamelCase(subs ?? []),
  });
});
