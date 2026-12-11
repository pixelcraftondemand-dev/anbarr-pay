import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface VerifiedSupabaseIdentity {
  uid: string;
  email: string;
  name?: string;
  phone?: string;
}

export function getSupabaseServerConfig(): {
  enabled: boolean;
  url: string;
  anonKey: string;
} {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey) {
    return { enabled: false, url: '', anonKey: '' };
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== 'localhost' &&
      parsed.hostname !== '127.0.0.1'
    ) {
      return { enabled: false, url: '', anonKey: '' };
    }
  } catch {
    return { enabled: false, url: '', anonKey: '' };
  }
  return { enabled: true, url, anonKey };
}

let cachedKey = '';
let cachedServerClient: SupabaseClient | null = null;

function getServerClient(): SupabaseClient | null {
  const cfg = getSupabaseServerConfig();
  if (!cfg.enabled) return null;
  const key = `${cfg.url}::${cfg.anonKey}`;
  if (cachedServerClient && cachedKey === key) {
    return cachedServerClient;
  }
  cachedKey = key;
  cachedServerClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return cachedServerClient;
}

export async function verifySupabaseAccessToken(
  accessToken: string,
): Promise<VerifiedSupabaseIdentity | null> {
  const client = getServerClient();
  if (!client || !accessToken) return null;

  const { data, error } = await client.auth.getUser(accessToken);
  if (error || !data?.user?.id) {
    return null;
  }

  const user = data.user;
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) {
    return null;
  }

  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const nameRaw =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    undefined;

  return {
    uid: user.id,
    email,
    name: nameRaw ? nameRaw.trim().slice(0, 80) : undefined,
    phone: typeof user.phone === 'string' ? user.phone.trim() : undefined,
  };
}
