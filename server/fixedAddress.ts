import http from 'node:http';
import https from 'node:https';
import { addAbortSignal, type Duplex } from 'node:stream';
import { text } from 'node:stream/consumers';
import tls from 'node:tls';

/**
 * Sends a request out from a fixed internet address, for a payment company that only listens to
 * addresses it knows. Our own servers have a different address every time, so the request goes
 * through a proxy that always has the same ones (Fixie). The proxy only opens a tunnel: the request
 * is encrypted inside it, from us to the payment company.
 */

/** There was no connection, so nothing was sent. `status` is what the proxy answered, 0 when it did not. */
export class TunnelError extends Error {
  constructor(public readonly status = 0) {
    super(status ? `The proxy answered HTTP ${status}.` : 'No connection through the proxy.');
  }
}

export interface Outgoing {
  method?: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

/** Null when it is not an address we can use. Fixie gives out a plain one; the same host takes encrypted connections. */
export function readProxy(raw: string): URL | null {
  const proxy = URL.canParse(raw) ? new URL(raw) : null;
  if (!proxy || !/^https?:$/.test(proxy.protocol)) return null;
  if (proxy.hostname.endsWith('.usefixie.com')) {
    proxy.protocol = 'https:';
    proxy.port = '443';
  }
  return proxy;
}

function openTunnel(proxy: URL, to: URL, signal: AbortSignal): Promise<Duplex> {
  const secure = proxy.protocol === 'https:';
  const target = `${to.hostname}:${to.port || (to.protocol === 'https:' ? 443 : 80)}`;
  const login = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  const request: typeof https.request = secure ? https.request : http.request;
  return new Promise((resolve, reject) => {
    const ask = request({
      host: proxy.hostname,
      port: proxy.port || (secure ? 443 : 80),
      // Otherwise Node checks the proxy's certificate against the Host header, which names somebody else.
      servername: proxy.hostname,
      method: 'CONNECT',
      path: target,
      headers: { Host: target, 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` },
      agent: false,
      signal,
    });
    ask.once('connect', (answer, socket) => {
      if (answer.statusCode === 200) return resolve(socket);
      socket.destroy();
      reject(new TunnelError(answer.statusCode));
    });
    ask.on('error', () => reject(new TunnelError()));
    ask.once('close', () => reject(new TunnelError()));
    ask.end();
  });
}

/** A connection all the way to `to`, encrypted from end to end when `to` is https. */
async function connect(proxy: URL, to: URL, signal: AbortSignal): Promise<Duplex> {
  const tunnel = addAbortSignal(signal, await openTunnel(proxy, to, signal));
  tunnel.on('error', () => {}); // whoever is using it hears about it too
  if (to.protocol !== 'https:') return tunnel;
  return new Promise((resolve, reject) => {
    const inside = tls.connect({ socket: tunnel, servername: to.hostname }, () => resolve(inside));
    inside.on('error', () => reject(new TunnelError()));
    inside.once('close', () => {
      tunnel.destroy();
      reject(new TunnelError());
    });
  });
}

/** The same as `fetch`, through the proxy. Throws a TunnelError only when nothing was sent. */
export const sendThrough = (proxy: URL) => async (url: string, { method, headers, body, signal }: Outgoing): Promise<Response> => {
  const to = new URL(url);
  const socket = await connect(proxy, to, signal);
  try {
    return await new Promise<Response>((resolve, reject) => {
      const ask = http.request(
        {
          method,
          path: to.pathname + to.search,
          headers: { Host: to.host, 'User-Agent': 'node', Accept: '*/*', ...headers },
          createConnection: () => socket,
        },
        (answer) => {
          text(answer)
            .then((said) => resolve(new Response(said || null, { status: answer.statusCode })))
            .catch(reject);
        },
      );
      ask.on('error', reject);
      ask.end(body);
    });
  } finally {
    socket.destroy();
  }
};
