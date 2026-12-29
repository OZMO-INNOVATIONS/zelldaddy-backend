/**
 * Safe Super Admin Bootstrap Script
 * Creates (or finds) a Supabase Auth user, ensures their profile exists,
 * and grants the authoritative `super_admin` role in `public.user_roles`.
 *
 * Usage (NEVER hardcode credentials in files):
 *   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD='...' npm run seed:super-admin
 */

import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl = process.env.DATABASE_URL;

if (!email || !password) {
  console.error('Error: ADMIN_EMAIL and ADMIN_PASSWORD environment variables are required.');
  process.exit(1);
}
if (!supabaseUrl || !serviceRoleKey || !databaseUrl) {
  console.error('Error: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and DATABASE_URL must be set in .env or environment.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const pool = new pg.Pool({
  connectionString: databaseUrl,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});

async function main() {
  // 1. Find existing auth user or create a new confirmed user
  const { data: listData, error: listErr } = await supabase.auth.admin.listUsers({ perPage: 1000 });
  if (listErr) throw listErr;

  let user = listData.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());

  if (!user) {
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'ZellDaddy Super Admin' },
    });
    if (createErr) throw createErr;
    user = created.user;
    console.log(`Created auth user: ${user.id} (${email})`);
  } else {
    const { error: updErr } = await supabase.auth.admin.updateUserById(user.id, {
      password,
      email_confirm: true,
    });
    if (updErr) throw updErr;
    console.log(`Updated existing auth user: ${user.id} (${email})`);
  }

  // 2. Ensure profile row exists and grant super_admin role in Postgres
  await pool.query(
    `INSERT INTO public.profiles (id, full_name, email, account_status, is_verified)
     VALUES ($1, 'ZellDaddy Super Admin', $2, 'active', true)
     ON CONFLICT (id) DO UPDATE
       SET email = EXCLUDED.email,
           account_status = 'active',
           is_verified = true,
           updated_at = now()`,
    [user.id, email],
  );

  await pool.query(
    `INSERT INTO public.user_roles (user_id, role)
     VALUES ($1, 'super_admin')
     ON CONFLICT (user_id, role) DO NOTHING`,
    [user.id],
  );

  console.log(`Granted 'super_admin' role to ${email} (${user.id}).`);
}

main()
  .catch((err) => {
    console.error('Bootstrap failed:', err.message);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
