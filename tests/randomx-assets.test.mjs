import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../assets/randomx/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root)));

test('vendored RandomX assets match the pinned upstream distribution', () => {
    assert.equal(manifest.version, '0.3.0');
    for (const [filename, expected] of Object.entries(manifest.files)) {
        const data = readFileSync(new URL(filename, root));
        assert.equal(data.length, expected.bytes, filename);
        assert.equal(createHash('sha256').update(data).digest('hex'), expected.sha256, filename);
    }
    for (const license of ['LICENSE', 'RandomX.LICENSE']) assert.ok(readFileSync(new URL(license, root)).length > 1000);
});

for (const filename of ['randomx.wasm', 'randomx_st.wasm']) {
    test(`vendored ${filename} compiles without executing mining`, async () => {
        const module = await WebAssembly.compile(readFileSync(new URL(filename, root)));
        assert.ok(module instanceof WebAssembly.Module);
    });
}
