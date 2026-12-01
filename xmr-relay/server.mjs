import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { authorize, bridge, relayConfig } from './bridge.mjs';
import { connectPinned } from './pinned-tls.mjs';

export function createRelay(config, connectPool = address => connectPinned(address, config.fingerprint256)) {
    const pool = relayConfig({ XMR_WALLET: config.wallet, XMR_POOL_HOST: config.hostname, XMR_POOL_PORT: config.port });
    if (!pool || !/^[a-f0-9]{64}$/i.test(config.fingerprint256 || '') || new URL(config.origin).protocol !== 'https:') {
        throw new Error('Invalid XMR relay configuration');
    }
    const maxClients = config.maxClients ?? 16;
    const maxPerIp = config.maxClientsPerIp ?? 2;
    if (!Number.isInteger(maxClients) || maxClients < 1 || !Number.isInteger(maxPerIp) || maxPerIp < 1) {
        throw new Error('Invalid XMR relay connection limits');
    }
    const peers = new Map();
    const starts = new Map();
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
    const server = createServer((request, response) => {
        const healthy = request.method === 'GET' && request.url === '/healthz';
        response.writeHead(healthy ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(healthy ? '{"ok":true}' : '{}');
    });
    server.on('upgrade', (request, socket, head) => {
        const reject = status => { socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
        let status;
        try {
            status = authorize(new Request(new URL(request.url, 'http://localhost'), {
                method: request.method, headers: request.headers
            }), config.origin);
        } catch { return reject(400); }
        if (status !== 101) return reject(status);
        // Only the loopback Nginx proxy can reach the production listener.
        // Nginx overwrites X-Real-IP; clients cannot supply their own value.
        const ip = request.headers['x-real-ip'] || request.socket.remoteAddress;
        const now = Date.now();
        for (const [key, value] of starts) if (value.until <= now) starts.delete(key);
        const attempts = starts.get(ip) || { count: 0, until: now + 60000 };
        if (starts.size >= 4096 && !starts.has(ip)) return reject(503);
        starts.set(ip, attempts);
        if (++attempts.count > 12 || wss.clients.size >= maxClients || (peers.get(ip) || 0) >= maxPerIp) return reject(429);
        wss.handleUpgrade(request, socket, head, ws => {
            peers.set(ip, (peers.get(ip) || 0) + 1);
            ws.alive = true;
            ws.on('pong', () => { ws.alive = true; });
            ws.once('close', () => {
                const remaining = (peers.get(ip) || 1) - 1;
                if (remaining) peers.set(ip, remaining);
                else peers.delete(ip);
            });
            // ws emits binary as Buffer even for text, unlike the browser/CF API.
            const channel = {
                get readyState() { return ws.readyState; },
                send(line) { if (ws.bufferedAmount > 65536) ws.close(1008, 'Slow client'); else ws.send(line); },
                close(code, reason) { ws.close(code, reason); },
                addEventListener(event, listener) {
                    if (event === 'message') ws.on('message', (data, binary) => listener({ data: binary ? data : data.toString() }));
                    else ws.on(event, listener);
                }
            };
            bridge(channel, connectPool, pool);
        });
    });
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.alive) ws.terminate();
            else { ws.alive = false; ws.ping(); }
        }
    }, 30000);
    heartbeat.unref();
    server.on('close', () => clearInterval(heartbeat));
    function shutdown() {
        clearInterval(heartbeat);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close();
    }
    return { server, shutdown };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
    if (!Number.isInteger(config.listenPort) || config.listenPort < 1 || config.listenPort > 65535) throw new Error('Invalid listen port');
    const relay = createRelay(config);
    relay.server.listen(config.listenPort, '127.0.0.1', () => console.log(`XMR relay listening on 127.0.0.1:${config.listenPort}`));
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, relay.shutdown);
}
