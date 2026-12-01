import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../donate.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../donate.html', import.meta.url), 'utf8');
const payout = 'qznZa3n4ZzrWfuhEhuQ7AJXBD44Vb3fdp1NNrTfBpKnSyDPvk';
const xmrWallet = `4${'a'.repeat(94)}`;

function fixture({ gpu = true, xmr = false, isolated = false } = {}) {
    function element() {
        return {
            value: '', checked: false, disabled: false, hidden: false, dataset: {}, textContent: '', events: {},
            addEventListener(name, callback) { this.events[name] = callback; },
            emit(name, event = { isTrusted: true }) { return this.events[name]?.(event); },
            remove() { this.removed = true; }
        };
    }
    const elements = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], element()]));
    Object.assign(elements['mining-mode'], { value: 'cpu' });
    elements['cpu-limit'].value = elements['gpu-budget'].value = '20';
    elements['thread-count'].value = '1';
    if (xmr) Object.assign(elements['cpu-settings'].dataset, {
        xmrWallet, xmrRelay: 'wss://relay.example/xmr', xmrPool: 'pool.example', xmrPoolPort: '443'
    });
    const scripts = [], workers = [], sockets = [], miners = [], timers = new Map();
    const document = {
        hidden: false, events: {}, body: { appendChild: script => scripts.push(script) },
        getElementById: id => elements[id], createElement: element,
        addEventListener(name, callback) { this.events[name] = callback; }
    };
    let timerId = 0;
    const context = {
        document, navigator: { hardwareConcurrency: 8, gpu: gpu ? {} : undefined },
        isSecureContext: true, crossOriginIsolated: isolated, WebAssembly, SharedArrayBuffer, performance,
        crypto: { randomUUID: () => '12345678-1234' }, events: {},
        addEventListener(name, callback) { this.events[name] = callback; },
        setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
        setInterval(callback) { timers.set(++timerId, callback); return timerId; },
        clearTimeout(id) { timers.delete(id); }, clearInterval(id) { timers.delete(id); },
        Worker: class {
            messages = []; terminated = false;
            constructor() { workers.push(this); }
            postMessage(message) { this.messages.push(message); }
            terminate() { this.terminated = true; }
            emit(message) { this.onmessage?.({ data: message }); }
        },
        WebSocket: class {
            static OPEN = 1;
            sent = []; readyState = 0;
            constructor(url) { this.url = url; sockets.push(this); }
            send(message) { this.sent.push(message); }
            close() { this.readyState = 3; this.onclose?.(); }
            open() { this.readyState = 1; this.onopen?.(); }
            emit(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
        }
    };
    context.window = context;
    vm.runInNewContext(source, context);
    function installCpu() {
        context.RandomXEmbed = {
            version: '0.3.0',
            create(options) {
                const miner = { options, events: {}, state: {}, starts: 0, stops: 0,
                    on(name, callback) { this.events[name] = callback; },
                    start(event) {
                        assert.equal(event.isTrusted, true);
                        this.events['consent-request']({ accept: () => { this.starts++; return true; } });
                        return true;
                    },
                    destroy() { this.stops++; this.emit({ phase: 'stopped' }); },
                    emit(state) { this.state = state; this.events.state?.(state); }
                };
                miners.push(miner);
                return miner;
            }
        };
    }
    async function gpuStart() {
        elements['mining-mode'].value = 'gpu';
        elements['mining-mode'].emit('change');
        elements['miner-consent'].checked = true;
        elements['miner-consent'].emit('change');
        await elements['start-miner'].emit('click');
    }
    return { context, elements, document, scripts, workers, sockets, miners, timers, installCpu, gpuStart };
}

test('loading the page does not load an engine or connect to a pool', () => {
    const f = fixture();
    assert.equal(f.elements['start-miner'].disabled, true);
    assert.equal(f.scripts.length + f.workers.length + f.sockets.length, 0);
    assert.equal(fixture({ gpu: false }).elements['gpu-option'].disabled, true);
});

test('Stop cancels GPU initialization and ignores a late ready message', async () => {
    const f = fixture();
    await f.gpuStart();
    assert.equal(f.elements['stop-miner'].disabled, false);
    f.elements['stop-miner'].emit('click');
    f.workers[0].emit({ kind: 'ready' });
    assert.equal(f.workers[0].terminated, true);
    assert.equal(f.sockets.length, 0);
    assert.equal(f.timers.size, 0);
});

for (const trigger of ['consent', 'hidden']) test(`${trigger} cancels GPU initialization without restart`, async () => {
    const f = fixture();
    await f.gpuStart();
    if (trigger === 'consent') {
        f.elements['miner-consent'].checked = false;
        f.elements['miner-consent'].emit('change');
    } else {
        f.document.hidden = true;
        f.document.events.visibilitychange();
    }
    f.workers[0].emit({ kind: 'ready' });
    assert.equal(f.workers[0].terminated, true);
    assert.equal(f.sockets.length, 0);
    assert.equal(f.elements['miner-status'].dataset.state, 'idle');
});

test('pool uses the configured payout, ignores stale work and counts only confirmed shares', async () => {
    const f = fixture();
    await f.gpuStart();
    const worker = f.workers[0];
    worker.emit({ kind: 'ready', adapter: 'NVIDIA GeForce RTX 4070' });
    assert.equal(f.elements['gpu-adapter'].textContent, '使用GPU: NVIDIA GeForce RTX 4070');
    const socket = f.sockets[0];
    socket.open();
    assert.equal(JSON.parse(socket.sent[0]).Hello.payout_address, payout);
    socket.emit({ HelloAck: {} });
    assert.equal(socket.sent.at(-1), 'Ready');
    socket.emit({ NewJob: { job_id: 'first', mining_hash: '00'.repeat(32), difficulty: '1' } });
    const oldId = worker.messages.at(-1).id;
    socket.emit({ NewJob: { job_id: 'second', mining_hash: '01'.repeat(32), difficulty: '2' } });
    worker.emit({ kind: 'found', jobId: oldId, nonce: '00'.repeat(64), hashes: 1 });
    assert.equal(socket.sent.length, 2);
    const dispatched = worker.messages.length;
    worker.emit({ kind: 'found', jobId: worker.messages.at(-1).id, nonce: '01'.repeat(64), hashes: 1 });
    assert.equal(JSON.parse(socket.sent.at(-1)).JobResult.job_id, 'second');
    assert.equal(worker.messages.length, dispatched, 'a solution must not restart the worker');
    worker.emit({ kind: 'found', jobId: worker.messages.at(-1).id, nonce: '02'.repeat(64), hashes: 1 });
    assert.equal(JSON.parse(socket.sent.at(-1)).JobResult.nonce, '02'.repeat(64));
    assert.equal(worker.messages.length, dispatched);
    worker.emit({ kind: 'timing', jobId: worker.messages.at(-1).id, count: 8192, gpuMs: 4, elapsedMs: 20 });
    assert.match(f.elements['gpu-timing'].textContent, /8,192.*4\.00 ms.*20\.00 ms/);
    assert.equal(f.elements['accepted-shares'].textContent, '0');
    socket.emit({ ShareAccepted: {} });
    assert.equal(f.elements['accepted-shares'].textContent, '1');
    socket.onerror();
    assert.equal(worker.terminated, true);
    assert.equal(socket.readyState, 3);
    assert.equal(f.elements['miner-status'].dataset.state, 'error');
});

test('GPU validation failure stops without starting CPU', async () => {
    const f = fixture();
    await f.gpuStart();
    f.workers[0].emit({ kind: 'error', message: 'known-answer test failed' });
    assert.equal(f.elements['miner-status'].dataset.state, 'error');
    assert.equal(f.scripts.length + f.sockets.length, 0);
    assert.equal(f.workers[0].terminated, true);
});

test('XMR without configuration or without a trusted opt-in cannot load its engine', async () => {
    for (const xmr of [false, true]) {
        const f = fixture({ xmr });
        f.elements['miner-consent'].checked = true;
        f.elements['miner-consent'].emit('change');
        assert.equal(f.elements['start-miner'].disabled, !xmr);
        await f.elements['start-miner'].emit('click', { isTrusted: !xmr });
        assert.equal(f.scripts.length, 0);
    }
});

for (const trigger of ['stop', 'hidden', 'pagehide']) test(`${trigger} cancels a pending RandomX engine load`, async () => {
    const f = fixture({ xmr: true });
    f.elements['miner-consent'].checked = true;
    const pending = f.elements['start-miner'].emit('click');
    assert.equal(f.scripts.length, 1);
    assert.equal(f.scripts[0].src, './assets/randomx/embed.js?v=3');
    if (trigger === 'stop') f.elements['stop-miner'].emit('click');
    else if (trigger === 'pagehide') f.context.events.pagehide();
    else {
        f.document.hidden = true;
        f.document.events.visibilitychange();
    }
    f.installCpu();
    await pending;
    assert.equal(f.scripts[0].removed, true);
    assert.equal(f.scripts[0].onload, null);
    assert.equal(f.miners.length, 0);
    assert.equal(f.elements['miner-status'].dataset.state, 'idle');
});

for (const isolated of [false, true]) test(`XMR full power uses ${isolated ? 'the shared dataset' : 'bounded light mode'}`, async () => {
    const f = fixture({ xmr: true, isolated });
    f.installCpu();
    f.elements['full-power-mode'].checked = true;
    f.elements['full-power-mode'].emit('input');
    f.elements['miner-consent'].checked = true;
    await f.elements['start-miner'].emit('click');
    const miner = f.miners[0];
    assert.equal(miner.options.wallet, xmrWallet);
    assert.equal(miner.options.proxy, 'wss://relay.example/xmr');
    assert.equal(miner.options.routeQuery, false);
    assert.equal(miner.options.workload, 100);
    assert.equal(miner.options.allowFullWorkload, true);
    assert.equal(miner.options.maxThreads, 8);
    assert.equal(miner.options.mode, isolated ? 'full' : 'light');
    assert.equal(miner.starts, 1);
    miner.emit({ phase: 'mining', running: true, threads: 3, hashrate: 12.34, accepted: 2, rejected: 1 });
    assert.equal(f.elements['miner-status'].dataset.state, 'running');
    assert.equal(f.elements['hash-rate'].textContent, '12.34 H/s');
    assert.equal(f.elements['accepted-shares'].textContent, '2');
    assert.equal(f.elements['rejected-shares'].textContent, '1');
    f.elements['miner-consent'].checked = false;
    f.elements['miner-consent'].emit('change');
    assert.equal(miner.stops, 1);
    assert.equal(f.elements['hash-rate'].textContent, '0 H/s');
    assert.equal(f.timers.size, 0);
});

test('a terminal XMR engine error is shown, without starting GPU mining', async () => {
    const f = fixture({ xmr: true });
    f.installCpu();
    f.elements['miner-consent'].checked = true;
    await f.elements['start-miner'].emit('click');
    const miner = f.miners[0];
    miner.emit({ phase: 'stopped' });
    miner.emit({ phase: 'error', error: { message: 'Pool rejected login' } });
    assert.equal(miner.stops, 1);
    assert.equal(f.elements['miner-status'].dataset.state, 'error');
    assert.equal(f.elements['miner-status'].textContent, 'Pool rejected login');
    assert.equal(f.workers.length + f.sockets.length, 0);
});

test('XMR Full power uses its own thread cap without overwriting the normal cap', async () => {
    const f = fixture({ xmr: true, isolated: true });
    f.installCpu();
    const normal = f.elements['thread-count'];
    const full = f.elements['full-thread-count'];
    const toggle = f.elements['full-power-mode'];
    normal.value = '2';
    toggle.checked = true;
    toggle.emit('input');
    assert.equal(full.hidden, false);
    assert.equal(f.elements['thread-cap-label'].htmlFor, 'full-thread-count');
    full.value = '6';
    full.emit('input');
    f.elements['miner-consent'].checked = true;
    await f.elements['start-miner'].emit('click');
    assert.equal(f.miners[0].options.maxThreads, 6);
    assert.equal(f.miners[0].options.workload, 100);
    assert.equal(full.disabled, true);
    f.elements['stop-miner'].emit('click');
    toggle.checked = false;
    toggle.emit('input');
    assert.equal(full.hidden, true);
    assert.equal(normal.value, '2');
});
