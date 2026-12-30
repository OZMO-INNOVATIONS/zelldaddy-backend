/**
 * Safe Super Admin Bootstrap Script (v2 — uses SUPABASE_SECRET_KEY only, no pg needed)
 * Creates (or updates) a confirmed Supabase Auth user, ensures their profile exists,
 * and grants the authoritative `super_admin` role in `public.user_roles`.
 *
 * Usage (NEVER hardcode passwords in source files):
 *   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD='...' npm run seed:super-admin
 */

import { createClient } from '@supabase/supabase-js';

const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;
const supabaseUrl = process.env.SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!email || !password) {
  console.error('Error: ADMIN_EMAIL and ADMIN_PASSWORD environment variables are required.');
  process.exit(1);
}
if (!supabaseUrl || !secretKey) {
  console.error('Error: SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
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
    console.log(`Created confirmed auth user: ${user.id} (${email})`);
  } else {
    const { error: updErr } = await supabase.auth.admin.updateUserById(user.id, {
      password,
      email_confirm: true,
    });
    if (updErr) throw updErr;
    console.log(`Updated password & confirmed existing user: ${user.id} (${email})`);
  }

  const { error: profileErr } = await supabase.from('profiles').upsert(
    {
      id: user.id,
      full_name: 'ZellDaddy Super Admin',
      email,
      account_status: 'active',
      is_verified: true,
    },
    { onConflict: 'id' },
  );
  if (profileErr) {
    console.warn(`Profile upsert warning (check if migrations are pushed): ${profileErr.message}`);
  }

  const { error: roleErr } = await supabase
    .from('user_roles')
    .upsert({ user_id: user.id, role: 'super_admin' }, { onConflict: 'user_id,role' });
  if (roleErr) {
    console.warn(`Role upsert warning (check if migrations are pushed): ${roleErr.message}`);
  } else {
    console.log(`Granted 'super_admin' role to ${email} (${user.id}).`);
  }
}

main().catch((err) => {
  console.error('Bootstrap failed:', err.message);
  process.exit(1);
});
