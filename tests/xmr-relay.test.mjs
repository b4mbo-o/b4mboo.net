import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, bridge, relayConfig } from '../xmr-relay/bridge.mjs';

const wallet = `4${'a'.repeat(94)}`;
const origin = 'https://b4mboo.net';
const config = { wallet, hostname: 'pool.example', port: 443 };

function fixture(t) {
    const handlers = {}, sent = [], writes = [], attempts = [];
    const ws = {
        readyState: 1,
        addEventListener(name, fn) { handlers[name] = fn; },
        send(line) { sent.push(JSON.parse(line)); },
        close(code) { this.readyState = 3; this.code = code; },
        emit(id, method, params) { handlers.message({ data: JSON.stringify({ id, method, params, jsonrpc: '2.0' }) }); }
    };
    const { readable, writable } = new TransformStream();
    const pool = writable.getWriter();
    let disconnected = false;
    const upstream = {
        readable,
        writable: new WritableStream({ write(bytes) { writes.push(JSON.parse(new TextDecoder().decode(bytes))); } }),
        closed: Promise.resolve(),
        async close() { disconnected = true; await pool.close(); }
    };
    bridge(ws, (...args) => { attempts.push(args); return upstream; }, config);
    t.after(() => handlers.close());
    return { ws, sent, writes, attempts, handlers, upstreamClosed: () => disconnected,
        sendPool: text => pool.write(new TextEncoder().encode(text)) };
}

const drain = () => new Promise(resolve => setImmediate(resolve));

test('XMR relay rejects missing configuration, foreign origins and client-controlled routing', () => {
    const request = (path, headers) => new Request(`https://relay.example${path}`, { headers });
    const headers = { Origin: origin, Upgrade: 'websocket' };
    assert.equal(relayConfig({}), null);
    assert.deepEqual(relayConfig({ XMR_WALLET: wallet, XMR_POOL_HOST: 'pool.example', XMR_POOL_PORT: '443' }), config);
    assert.equal(authorize(request('/xmr', headers), origin), 101);
    assert.equal(authorize(request('/xmr?pool=other.example', headers), origin), 404);
    assert.equal(authorize(request('/xmr', { ...headers, Origin: 'https://elsewhere.example' }), origin), 403);
    assert.equal(authorize(request('/xmr', { Origin: origin }), origin), 426);
});

test('XMR relay sends a fixed login over TLS, forwards a valid share and closes on Stop', async t => {
    const f = fixture(t);
    f.ws.emit(1, 'login', { login: wallet, pass: 'override', host: 'other.example' });
    await drain();
    assert.deepEqual(f.attempts, [[{ hostname: 'pool.example', port: 443 }, { secureTransport: 'on' }]]);
    assert.equal(f.writes[0].params.login, wallet);
    assert.match(f.writes[0].params.pass, /^b4mboo-web-/);
    assert.deepEqual(f.writes[0].params.algo, ['rx/0']);
    assert.equal(f.writes[0].params.host, undefined);

    const response = JSON.stringify({ id: 1, result: { id: 'pool-session', job: { job_id: 'first' } } });
    await f.sendPool(response.slice(0, 9));
    assert.equal(f.sent.length, 0);
    await f.sendPool(`${response.slice(9)}\n${JSON.stringify({ method: 'job', params: { job_id: 'second' } })}\n`);
    assert.equal(f.sent.length, 2);
    f.ws.emit(2, 'submit', { id: 'pool-session', job_id: 'second', nonce: '00000001', result: '11'.repeat(32) });
    f.ws.emit(3, 'keepalived', { id: 'pool-session' });
    f.ws.emit(4, 'submit', { id: 'pool-session', job_id: 'stale', nonce: '00000002', result: '11'.repeat(32) });
    await drain();
    assert.equal(f.writes[1].params.job_id, 'second');
    assert.equal(f.writes[2].method, 'keepalived');
    assert.equal(f.writes.length, 3);
    assert.equal(f.sent.at(-1).error.message, 'Stale job');
    await f.sendPool('{"id":2,"result":{"status":"OK"}}\n');
    assert.equal(f.sent.at(-1).result.status, 'OK');
    f.ws.emit(5, 'submit', { id: 'pool-session', job_id: 'second', nonce: '00000003', result: '11'.repeat(32) });
    await drain();
    await f.sendPool('{"id":5,"result":{"status":"INVALID"}}\n');
    assert.equal(f.sent.at(-1).error.message, 'Unconfirmed share');
    f.handlers.close();
    assert.equal(f.upstreamClosed(), true);
});

test('wallet override and route RPCs never connect to the pool', t => {
    for (const [method, params] of [['login', { login: `8${'a'.repeat(94)}` }], ['set_target', { host: 'other.example' }]]) {
        const f = fixture(t);
        f.ws.emit(1, method, params);
        assert.equal(f.attempts.length, 0);
        assert.equal(f.ws.code, 1008);
    }
});
