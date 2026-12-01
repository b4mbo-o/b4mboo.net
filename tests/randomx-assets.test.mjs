import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

const root = new URL('../assets/randomx/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root)));

test('vendored RandomX assets match the recorded distribution hashes', () => {
    assert.equal(manifest.version, '0.3.0');
    for (const [filename, expected] of Object.entries(manifest.files)) {
        const data = readFileSync(new URL(filename, root));
        assert.equal(data.length, expected.bytes, filename);
        assert.equal(createHash('sha256').update(data).digest('hex'), expected.sha256, filename);
    }
    for (const license of ['LICENSE', 'RandomX.LICENSE']) assert.ok(readFileSync(new URL(license, root)).length > 1000);
});

test('explicit full power can use eight light workers when RAM permits', () => {
    const window = {};
    const location = new URL('https://b4mboo.net/donate.html');
    const navigator = { hardwareConcurrency: 8 };
    runInNewContext(readFileSync(new URL('embed.js', root), 'utf8'), {
        window, location, navigator, URL, document: { currentScript: null, readyState: 'complete' }
    });
    const options = {
        wallet: 'test-wallet', pool: 'pool.example', mode: 'light', headless: true,
        workload: 100, maxThreads: 8, replicas: 0, memory: 40, memoryCap: 2.5
    };
    assert.equal(window.RandomXEmbed.plan(options, navigator).threads, 6);
    const fullPower = { ...options, allowFullWorkload: true };
    assert.equal(window.RandomXEmbed.plan(fullPower, navigator).threads, 8);
    assert.equal(window.RandomXEmbed.plan(fullPower, { ...navigator, deviceMemory: 2 }).threads, 2);
});

test('parallel batches grow with difficulty and stay inside the nonce span', () => {
    const worker = { self: {}, importScripts() {} };
    runInNewContext(readFileSync(new URL('worker.js', root), 'utf8'), worker);
    assert.equal(worker.miningBatchSize(32, 4096n), 64);
    assert.equal(worker.miningBatchSize(32, 65536n), 128);
    const batch = worker.miningBatchSize(32, 1n << 60n);
    assert.equal(batch, 256);
    const job = { _nonce: 252, _nonceSpace: 256, _nonceRemaining: 5, _nonceBase: 256, _noncePrefix: 0x12000000 };
    const end = worker.nextNonceRange(job, batch);
    const start = worker.nextNonceRange(job, batch);
    assert.equal(end.startNonce, 0x120001fd);
    assert.equal(end.count, 3);
    assert.equal(start.startNonce, 0x12000100);
    assert.equal(start.count, 2);
    assert.equal(worker.nextNonceRange(job, batch), null);
});

for (const filename of ['randomx.wasm', 'randomx_st.wasm']) {
    test(`vendored ${filename} compiles without executing mining`, async () => {
        const module = await WebAssembly.compile(readFileSync(new URL(filename, root)));
        assert.ok(module instanceof WebAssembly.Module);
    });
}
