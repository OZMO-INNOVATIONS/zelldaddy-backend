import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnv } from './env.js';
import { AppError } from '../lib/errors.js';

let secretClient: SupabaseClient | null = null;
let publicClient: SupabaseClient | null = null;

export function getPublicSupabase(): SupabaseClient {
  if (publicClient) return publicClient;
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Supabase publishable key configuration is missing on the server',
      500,
    );
  }
  publicClient = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return publicClient;
}

export function getSecretSupabase(): SupabaseClient {
  if (secretClient) return secretClient;
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Supabase secret key configuration is missing on the server',
      500,
    );
  }
  secretClient = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return secretClient;
}

export function getUserSupabase(accessToken: string): SupabaseClient {
  const env = getEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new AppError('INTERNAL_ERROR', 'Supabase configuration missing', 500);
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function isSupabaseConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY && env.SUPABASE_SECRET_KEY);
}
