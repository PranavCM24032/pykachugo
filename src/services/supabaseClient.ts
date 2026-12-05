import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_PROJECT_ID = 'gapgwryagjpwpyxkcxck';
export const DEFAULT_SUPABASE_URL = `https://${SUPABASE_PROJECT_ID}.supabase.co`;
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_K-OIqMYg7Q9Aju3jPdtFuA_q2Ee42ci';

let supabaseSingleton: SupabaseClient | null = null;

function readClientEnvVar(key: string): string {
  const metaEnv = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  )?.env;
  if (metaEnv && metaEnv[key]) {
    return String(metaEnv[key]).trim();
  }
  const procEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  )?.process?.env;
  if (procEnv && procEnv[key]) {
    return String(procEnv[key]).trim();
  }
  return '';
}

export function getSupabaseUrl(): string {
  const configured = readClientEnvVar('VITE_SUPABASE_URL');
  return configured || DEFAULT_SUPABASE_URL;
}

export function getSupabaseAnonKey(): string {
  const configured =
    readClientEnvVar('VITE_SUPABASE_ANON_KEY') ||
    readClientEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY');
  return configured || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
}

export function hasSupabaseBackend(): boolean {
  return getSupabaseUrl().length > 0 && getSupabaseAnonKey().length > 0;
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!hasSupabaseBackend()) return null;
  if (!supabaseSingleton) {
    supabaseSingleton = createClient(getSupabaseUrl(), getSupabaseAnonKey(), {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          'x-client-info': 'pykachu-go-pwa',
        },
      },
    });
  }
  return supabaseSingleton;
}
