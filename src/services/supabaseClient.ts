import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabasePublicConfig } from './configService';

export const SUPABASE_PROJECT_ID = getSupabasePublicConfig().projectId || 'dyiqptxuqsibolkzxlrx';
export const DEFAULT_SUPABASE_URL = getSupabasePublicConfig().url || '';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = getSupabasePublicConfig().publishableKey || '';

let supabaseSingleton: SupabaseClient | null = null;

function readProcessEnvVar(key: string): string {
  const procEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  if (procEnv && procEnv[key]) {
    return String(procEnv[key]).trim();
  }
  return '';
}

function normalizeSupabaseBaseUrl(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

function cleanKeyValue(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '');
}

export function getSupabaseUrl(): string {
  // Static import.meta.env property access ensures Vite define/build reliably inlines the value
  let viteUrl = '';
  try {
    viteUrl = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
  } catch {
    viteUrl = '';
  }
  const configured =
    viteUrl ||
    readProcessEnvVar('VITE_SUPABASE_URL') ||
    readProcessEnvVar('SUPABASE_URL') ||
    getSupabasePublicConfig().url;
  return normalizeSupabaseBaseUrl(configured || DEFAULT_SUPABASE_URL);
}

export function getSupabaseAnonKey(): string {
  // Static import.meta.env property accesses ensure Vite define/build reliably inlines the value
  let viteKey = '';
  try {
    viteKey =
      String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim() ||
      String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim() ||
      String(import.meta.env.VITE_SUPABASE_KEY || '').trim();
  } catch {
    viteKey = '';
  }
  const configured =
    viteKey ||
    readProcessEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY') ||
    readProcessEnvVar('VITE_SUPABASE_ANON_KEY') ||
    readProcessEnvVar('VITE_SUPABASE_KEY') ||
    readProcessEnvVar('SUPABASE_PUBLISHABLE_KEY') ||
    readProcessEnvVar('SUPABASE_ANON_KEY') ||
    getSupabasePublicConfig().publishableKey;
  return cleanKeyValue(configured || DEFAULT_SUPABASE_PUBLISHABLE_KEY);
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
