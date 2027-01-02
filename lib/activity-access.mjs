import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { publicOrigin } from './web-access.mjs';

// Direct connections use SameSite=Strict. Grant a single viewer origin access
// to summaries only, without sharing a pairing secret or accepting cookies
// on the cross-origin socket. Rotation or restart invalidates every grant.
export function createActivityAccess(read, revision, feed, validEndpoint = () => true) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 128, clientTracking: false });
  const grants = new Map();
  function grant(endpoint, origin) {
    if (!revision() || publicOrigin(origin) !== origin || origin === endpoint.origin) throw new Error('授权地址无效。');
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + 86400_000;
    grants.set(token, { endpoint, origin, revision: revision(), expires });
    if (grants.size > 128) grants.delete(grants.keys().next().value);
    return { token, expires };
  }
  function upgrade(request, socket, head, endpoint) {
    sockets.handleUpgrade(request, socket, head, ws => {
      ws.on('error', () => ws.terminate());
      const timer = setTimeout(() => ws.terminate(), 9000);
      ws.once('close', () => clearTimeout(timer));
      ws.once('message', async data => {
        const token = data.toString();
        const access = grants.get(token);
        const allowed = () => access && grants.get(token) === access && validEndpoint(endpoint) &&
          access.endpoint === endpoint && access.origin === request.headers.origin &&
          access.revision === revision() && access.expires > Date.now();
        if (!allowed()) return ws.close(4001);
        if (feed && new URL(request.url, endpoint.origin).searchParams.get('stream') === '1') {
          clearTimeout(timer);
          const unsubscribe = feed.subscribe(true, {
            allowed,
            send(payload) {
              if (ws.bufferedAmount > 1024 * 1024) return ws.terminate();
              ws.send(payload);
            },
            close: () => ws.close(allowed() ? 1011 : 4001)
          });
          ws.once('close', unsubscribe);
          return;
        }
        try {
          const summary = await read(true);
          if (!allowed()) return ws.close(4001);
          ws.send(JSON.stringify(summary));
          ws.close();
        } catch { ws.close(1011); }
      });
    });
  }
  return { grant, upgrade };
}
