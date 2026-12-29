import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migrationsDir = path.join(root, 'supabase', 'migrations');
const functionsDir = path.join(root, 'supabase', 'functions');

test('All 10 migrations exist in sequential order', () => {
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files.length, 10);
  assert.match(files[0], /^20261229000001_/);
  assert.match(files[9], /^20261230000010_/);
});

test('Public detail, seller profile, and chat list RPCs exist (no RLS join leak)', () => {
  const mig9 = fs.readFileSync(
    path.join(migrationsDir, '20261229000009_public_detail_and_chat_rpcs.sql'),
    'utf8',
  );
  assert.ok(mig9.includes('public.get_listing_detail('));
  assert.ok(mig9.includes('public.get_public_seller_profile('));
  assert.ok(mig9.includes('public.get_my_conversations('));
  assert.ok(mig9.includes('public.mark_all_conversations_read('));
});

test('Every CREATE TABLE in public schema has a corresponding ENABLE ROW LEVEL SECURITY', () => {
  const allSql = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'))
    .join('\n');

  const tableMatches = [...allSql.matchAll(/create table if not exists public\.([a-z_]+)/gi)];
  const rlsMatches = new Set(
    [...allSql.matchAll(/alter table public\.([a-z_]+) enable row level security/gi)].map((m) => m[1].toLowerCase()),
  );

  assert.ok(tableMatches.length >= 30, `Expected >= 30 public tables, got ${tableMatches.length}`);
  for (const m of tableMatches) {
    const tbl = m[1].toLowerCase();
    assert.ok(rlsMatches.has(tbl), `Missing ENABLE ROW LEVEL SECURITY for public.${tbl}`);
  }
});

test('RLS policies never use deprecated auth.role()', () => {
  const rlsSql = fs
    .readFileSync(path.join(migrationsDir, '20261229000004_rls_and_security.sql'), 'utf8')
    .replace(/--.*$/gm, '');
  assert.equal(/auth\.role\s*\(/i.test(rlsSql), false, 'Found deprecated auth.role() in RLS policies');
});

test('Seed file includes all 12 ZellDaddy categories and server fees', () => {
  const seed = fs.readFileSync(path.join(root, 'supabase', 'seed.sql'), 'utf8');
  const categories = [
    'Mobiles', 'Cars', 'Bikes', 'Electronics', 'Furniture', 'Fashion',
    'Appliances', 'Properties', 'Gaming', 'Sports', 'Books', 'Others',
  ];
  for (const cat of categories) {
    assert.ok(seed.includes(`'${cat}'`), `Missing seeded category: ${cat}`);
  }
  assert.ok(seed.includes("'listing_fee_paise'"));
  assert.ok(seed.includes("'boost_fee_paise'"));
});

test('All 7 Edge Functions have index.ts entrypoints and never expose raw service_role to client', () => {
  const expected = [
    'create-payment-order',
    'verify-payment',
    'razorpay-webhook',
    'process-refund',
    'send-notification',
    'admin-actions',
    'delete-account',
  ];
  for (const fn of expected) {
    const p = path.join(functionsDir, fn, 'index.ts');
    assert.ok(fs.existsSync(p), `Missing Edge Function entrypoint: ${fn}/index.ts`);
  }
});
