import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabasePublicConfig {
  enabled: boolean;
  url: string;
  anonKey: string;
}

const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const envAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

let cachedKey = '';
let cachedClient: SupabaseClient | null = null;

export function getEnvSupabaseConfig(): SupabasePublicConfig {
  if (envUrl && envAnonKey) {
    return { enabled: true, url: envUrl, anonKey: envAnonKey };
  }
  return { enabled: false, url: '', anonKey: '' };
}

export function getSupabaseClient(config?: SupabasePublicConfig): SupabaseClient | null {
  const url = config?.url?.trim() || envUrl;
  const anonKey = config?.anonKey?.trim() || envAnonKey;
  if (!url || !anonKey) return null;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return null;
    }
  } catch {
    return null;
  }

  const nextKey = `${url}::${anonKey}`;
  if (cachedClient && cachedKey === nextKey) {
    return cachedClient;
  }

  cachedKey = nextKey;
  cachedClient = createClient(url, anonKey, {
    auth: {
      flowType: 'pkce',
      detectSessionInUrl: true,
      autoRefreshToken: false,
      persistSession: true,
    },
  });
  return cachedClient;
}
