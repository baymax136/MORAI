import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { usingSharedCodexServer } from './create-native.mjs';

const loopback = '127.0.0.1';
const maxPayload = 32 * 1024 * 1024;

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, resolve);
  });
  return server.address().port;
}

export async function startSharedRuntime(binary, home, appServerOptions = []) {
  const reservation = createTcpServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const token = randomBytes(32).toString('hex');
  const secretHash = createHash('sha256').update(token).digest('hex');
  const endpoint = { url: `ws://${loopback}:${port}/`, token };
  const appServer = spawn(binary, [
    'app-server', ...appServerOptions, '--listen', endpoint.url.slice(0, -1),
    '--ws-auth', 'capability-token', '--ws-token-sha256', secretHash
  ], { env: { ...process.env, CODEX_HOME: home }, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const closed = new Promise(resolve => appServer.once('close', resolve));
  let processError;
  appServer.once('error', error => { processError = error; });
  const password = randomBytes(32).toString('hex');
  const expected = Buffer.from('Basic ' + Buffer.from('morai:' + password).toString('base64'));
  const server = createServer((request, response) => response.writeHead(404).end());
  const websocket = new WebSocketServer({ noServer: true, maxPayload });
  const peers = new Set();
  const desktopConnected = Promise.withResolvers();
  let initialized = false;
  let closing;

  function close() {
    return closing ??= (async () => {
      for (const client of websocket.clients) client.terminate();
      for (const peer of peers) peer.terminate();
      websocket.close();
      if (server.listening) server.close();
      if (appServer.exitCode === null && appServer.signalCode === null) appServer.kill();
      await closed;
    })();
  }

  server.on('upgrade', (request, socket, head) => {
    const presented = Buffer.from(request.headers.authorization ?? '');
    if (request.url !== '/' || request.headers.origin || presented.length !== expected.length ||
        !timingSafeEqual(presented, expected)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    websocket.handleUpgrade(request, socket, head, client => {
      client.pause();
      const upstream = new WebSocket(endpoint.url, {
        headers: { Authorization: 'Bearer ' + token }, maxPayload, handshakeTimeout: 5000
      });
      peers.add(upstream);
      const forward = (to, data, binary) => {
        if (to.readyState !== WebSocket.OPEN || to.bufferedAmount > maxPayload) {
          client.terminate();
          upstream.terminate();
        } else to.send(data, { binary });
      };
      upstream.once('open', () => client.resume());
      let initializeId;
      upstream.on('message', (data, binary) => {
        if (!initialized && !binary && initializeId !== undefined) {
          const response = parseMessage(data);
          if (response?.id === initializeId && response.result) {
            initialized = true;
            desktopConnected.resolve();
          }
        }
        forward(client, data, binary);
      });
      client.on('message', (data, binary) => {
        if (!initialized && !binary && initializeId === undefined) {
          const request = parseMessage(data);
          if (request?.method === 'initialize') initializeId = request.id;
        }
        forward(upstream, data, binary);
      });
      upstream.on('error', () => client.terminate());
      client.on('error', () => upstream.terminate());
      client.once('close', () => upstream.terminate());
      upstream.once('close', () => { peers.delete(upstream); client.terminate(); });
    });
  });
  try {
    for (let attempt = 0; ; attempt++) {
      if (processError || appServer.exitCode !== null || attempt === 25) {
        throw new Error('本机共享 Codex App Server 启动失败。');
      }
      try { await usingSharedCodexServer(endpoint, () => {}); break; }
      catch { await delay(200); }
    }
    const desktopPort = await listen(server);
    return {
      endpoint,
      desktopUrl: `ws://morai:${password}@${loopback}:${desktopPort}/`,
      desktopConnected: desktopConnected.promise,
      exited: closed,
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function parseMessage(data) {
  try { return JSON.parse(data.toString()); }
  catch { return undefined; }
}
