import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createTlsServer } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate, createHash } from 'node:crypto';
import WebSocket from '../xmr-relay/node_modules/ws/wrapper.mjs';
import { createRelay } from '../xmr-relay/server.mjs';
import { matchesCertificate } from '../xmr-relay/pinned-tls.mjs';

const origin = 'https://b4mboo.net';
const wallet = `4${'a'.repeat(94)}`;

function config(extra = {}) {
    return { origin, wallet, hostname: 'pool.invalid', port: 443, fingerprint256: '00'.repeat(32), ...extra };
}

async function localRelay(t, settings, connector) {
    const relay = createRelay(settings, connector);
    relay.server.listen(0, '127.0.0.1');
    await once(relay.server, 'listening');
    t.after(() => relay.shutdown());
    return `ws://127.0.0.1:${relay.server.address().port}`;
}

function mockPool() {
    const writes = [];
    let controller, disconnected = false;
    const socket = {
        opened: Promise.resolve(), closed: Promise.resolve(),
        readable: new ReadableStream({ start(value) { controller = value; } }),
        writable: new WritableStream({ write(bytes) { writes.push(JSON.parse(new TextDecoder().decode(bytes))); } }),
        async close() { disconnected = true; }
    };
    return { socket, writes, send(message) { controller.enqueue(new TextEncoder().encode(`${JSON.stringify(message)}\n`)); },
        disconnected: () => disconnected };
}

const drain = () => new Promise(resolve => setImmediate(resolve));

test('VPS health checks and rejected origins never open a pool connection', async t => {
    let connected = 0;
    const url = await localRelay(t, config(), () => { connected++; throw new Error('must not connect'); });
    const health = await fetch(url.replace('ws:', 'http:') + '/healthz');
    assert.equal(health.status, 200);
    for (const [path, allowedOrigin, status] of [['/xmr', 'https://other.example', 403], ['/xmr?pool=other.example', origin, 404]]) {
        const ws = new WebSocket(url + path, { origin: allowedOrigin });
        const response = await new Promise(resolve => {
            ws.on('error', () => {});
            ws.once('unexpected-response', (request, response) => { response.resume(); ws.terminate(); resolve(response.statusCode); });
        });
        assert.equal(response, status);
    }
    assert.equal(connected, 0);
});

test('VPS WebSocket transports the fixed login, confirms shares and closes upstream on Stop', async t => {
    const pool = mockPool();
    const url = await localRelay(t, config(), () => pool.socket);
    const ws = new WebSocket(url + '/xmr', { origin });
    await once(ws, 'open');
    const replies = [];
    ws.on('message', data => replies.push(JSON.parse(data)));
    ws.send(JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'login', params: { login: wallet, host: 'attacker.invalid' } }));
    for (let i = 0; i < 20 && !pool.writes.length; i++) await drain();
    assert.equal(pool.writes[0].params.login, wallet);
    assert.equal(pool.writes[0].params.host, undefined);
    pool.send({ id: 1, result: { id: 'session-1', job: { job_id: 'job-1' } } });
    for (let i = 0; i < 20 && !replies.length; i++) await drain();
    ws.send(JSON.stringify({ id: 2, jsonrpc: '2.0', method: 'submit', params: {
        id: 'session-1', job_id: 'job-1', nonce: '00000001', result: 'aa'.repeat(32)
    } }));
    for (let i = 0; i < 20 && pool.writes.length < 2; i++) await drain();
    assert.equal(pool.writes[1].method, 'submit');
    pool.send({ id: 2, result: { status: 'OK' } });
    for (let i = 0; i < 20 && replies.length < 2; i++) await drain();
    assert.equal(replies.at(-1).result.status, 'OK');
    ws.close();
    await once(ws, 'close');
    for (let i = 0; i < 20 && !pool.disconnected(); i++) await drain();
    assert.equal(pool.disconnected(), true);
});

test('VPS caps connections from an individual IP before opening pool sockets', async t => {
    const url = await localRelay(t, config({ maxClientsPerIp: 1 }), () => { throw new Error('must not connect'); });
    const first = new WebSocket(url + '/xmr', { origin });
    await once(first, 'open');
    t.after(() => first.terminate());
    const second = new WebSocket(url + '/xmr', { origin });
    const status = await new Promise(resolve => {
        second.on('error', () => {});
        second.once('unexpected-response', (request, response) => { response.resume(); second.terminate(); resolve(response.statusCode); });
    });
    assert.equal(status, 429);
});

test('a pinned self-signed pool works, and a mismatched certificate receives no wallet data', async t => {
    const directory = mkdtempSync(join(tmpdir(), 'xmr-tls-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-keyout', join(directory, 'test.key'), '-out', join(directory, 'test.pem'), '-subj', '/CN=local-mock-pool'], { stdio: 'ignore' });
    const cert = readFileSync(join(directory, 'test.pem'));
    const raw = new X509Certificate(cert).raw;
    const fingerprint256 = createHash('sha256').update(raw).digest('hex');
    assert.equal(matchesCertificate(raw, fingerprint256), true);
    assert.equal(matchesCertificate(raw, '00'.repeat(32)), false);
    assert.equal(matchesCertificate(raw, ''), false);
    const received = [];
    const sockets = new Set();
    const pool = createTlsServer({ key: readFileSync(join(directory, 'test.key')), cert }, socket => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
        socket.on('data', bytes => {
            received.push(bytes.toString());
            socket.write('{"id":1,"result":{"id":"mock-session","job":{"job_id":"mock-job"}}}\n');
        });
    });
    pool.listen(0, '127.0.0.1');
    await once(pool, 'listening');
    t.after(() => { for (const socket of sockets) socket.destroy(); pool.close(); });
    const base = { hostname: '127.0.0.1', port: pool.address().port };
    const goodUrl = await localRelay(t, config({ ...base, fingerprint256 }));
    const good = new WebSocket(goodUrl + '/xmr', { origin });
    await once(good, 'open');
    good.send(JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'login', params: { login: wallet } }));
    const [response] = await once(good, 'message');
    assert.equal(JSON.parse(response).result.id, 'mock-session');
    assert.equal(JSON.parse(received[0]).params.login, wallet);
    good.close();
    await once(good, 'close');

    const badUrl = await localRelay(t, config({ ...base, fingerprint256: '00'.repeat(32) }));
    const bad = new WebSocket(badUrl + '/xmr', { origin });
    await once(bad, 'open');
    bad.send(JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'login', params: { login: wallet } }));
    const [code] = await once(bad, 'close');
    assert.equal(code, 1013);
    assert.equal(received.length, 1, 'bad certificate must receive zero Stratum bytes');
});

test('the page and VPS relay have identical public payout and route settings', () => {
    const config = JSON.parse(readFileSync(new URL('../xmr-relay/config.json', import.meta.url)));
    const page = readFileSync(new URL('../donate.html', import.meta.url), 'utf8');
    for (const [attribute, value] of [['wallet', config.wallet], ['pool', config.hostname], ['pool-port', config.port], ['relay', config.publicUrl]]) {
        assert.ok(page.includes(`data-xmr-${attribute}="${value}"`), attribute);
    }
});
