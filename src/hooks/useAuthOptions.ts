import { useEffect, useState } from 'react';
import { api } from '../lib/api';

export type AuthOptions = Awaited<ReturnType<typeof api.authOptions>>;

let cached: AuthOptions | null = null;

export async function loadAuthOptions(): Promise<AuthOptions> {
  cached ??= await api.authOptions();
  return cached;
}

/** What sign-in can offer on this site right now; null until the server has answered. */
export function useAuthOptions(): AuthOptions | null {
  const [options, setOptions] = useState(cached);
  useEffect(() => {
    let active = true;
    loadAuthOptions()
      .then((res) => active && setOptions(res))
      .catch(() => {
        // Offline on arrival: the form asks again when it is submitted.
      });
    return () => {
      active = false;
    };
  }, []);
  return options;
}
