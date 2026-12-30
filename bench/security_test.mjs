import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCompositor, sharedLayoutMatches, sharedContentMatches } from './ktx2web.js';

const tests = [];
const test = (name, run) => tests.push({ name, run });

function bytes(path) {
  return fs.readFileSync(new URL(path, import.meta.url));
}

function wasmDataUrl(path) {
  return `data:application/wasm;base64,${bytes(path).toString('base64')}`;
}

async function makeCompositor() {
  return createCompositor(wasmDataUrl('./ktx2web.wasm'), wasmDataUrl('./ktx2web_decoded.wasm'));
}

function makeKtx2({ width = 4, height = 4, levels = 1 } = {}) {
  const size = 80 + levels * 24 + levels * 16;
  const result = new Uint8Array(size);
  result.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(result.buffer);
  const put32 = (at, value) => view.setUint32(at, value >>> 0, true);
  const put64 = (at, value) => view.setBigUint64(at, BigInt(value), true);
  put32(12, 0);
  put32(16, 1);
  put32(20, width);
  put32(24, height);
  put32(28, 0);
  put32(32, 0);
  put32(36, 1);
  put32(40, levels);
  put32(44, 0);
  const dataStart = 80 + levels * 24;
  for (let level = 0; level < levels; level++) {
    put64(80 + level * 24, dataStart + level * 16);
    put64(88 + level * 24, 16);
    put64(96 + level * 24, 16);
    result[dataStart + level * 16] = 0x17;
  }
  return result;
}

function makeOpaqueKtx2() {
  const input = makeKtx2();
  const dataStart = 80 + 24;
  input[dataStart + 3] = 0xe0;
  input[dataStart + 4] = 0x1f;
  return input;
}

async function instantiate(path) {
  const { instance } = await WebAssembly.instantiate(bytes(path), {});
  const wasm = instance.exports;
  wasm.__wasm_call_ctors();
  return wasm;
}

function allocation(wasm, size) {
  const pointer = wasm.blood_alloc(size, 16) >>> 0;
  assert.notEqual(pointer, 0, `allocation failed for ${size}`);
  return pointer;
}

async function compositeResult(path, input, exportName = 'ktx2web_composite') {
  const wasm = await instantiate(path);
  const inputPointer = allocation(wasm, input.length);
  const overlayPointer = allocation(wasm, input.length);
  const tablePointer = allocation(wasm, 16);
  const outputPointer = allocation(wasm, 1024 * 1024);
  const allocations = [
    [inputPointer, input.length], [overlayPointer, input.length],
    [tablePointer, 16], [outputPointer, 1024 * 1024],
  ];
  try {
    new Uint8Array(wasm.memory.buffer).set(input, inputPointer);
    new Uint8Array(wasm.memory.buffer).set(input, overlayPointer);
    new BigUint64Array(wasm.memory.buffer, tablePointer, 2).set([0n, BigInt(input.length)]);
    const args = [inputPointer, input.length, overlayPointer, input.length, 1,
      tablePointer, 2, outputPointer, 1024 * 1024];
    if (exportName === 'ktx2web_composite_keyed') args.push(0x8080ff, 8);
    return { result: wasm[exportName](...args) >>> 0, memory: wasm.memory.buffer.byteLength };
  } finally {
    for (const [pointer, size] of allocations.reverse()) wasm.blood_free(pointer, size);
  }
}

async function decodeResult(path, input, level, outputSize = 64) {
  const wasm = await instantiate(path);
  const inputPointer = allocation(wasm, input.length);
  const outputPointer = allocation(wasm, outputSize);
  try {
    new Uint8Array(wasm.memory.buffer).set(input, inputPointer);
    return { result: wasm.ktx2web_decode_rgba_level(inputPointer, input.length, level, outputPointer, outputSize) >>> 0,
      memory: wasm.memory.buffer.byteLength };
  } finally {
    wasm.blood_free(outputPointer, outputSize);
    wasm.blood_free(inputPointer, input.length);
  }
}

for (const path of ['./ktx2web.wasm', './ktx2web_decoded.wasm']) {
  test(`${path}: unsafe mip counts return malformed instead of trapping`, async () => {
    const input = makeKtx2({ levels: 65 });
    for (const name of ['ktx2web_composite', 'ktx2web_composite_alpha', 'ktx2web_composite_keyed']) {
      const { result } = await compositeResult(path, input, name);
      assert.equal(result, 0, name);
    }
    const { result } = await decodeResult(path, input, 64);
    assert.equal(result, 0);
  });

  test(`${path}: truncated level indexes are rejected`, async () => {
    const input = makeKtx2({ levels: 2 }).slice(0, 80);
    const { result } = await compositeResult(path, input);
    assert.equal(result, 0);
  });

  test(`${path}: valid compositing still succeeds`, async () => {
    const input = makeKtx2();
    for (const name of ['ktx2web_composite', 'ktx2web_composite_alpha', 'ktx2web_composite_keyed']) {
      const { result } = await compositeResult(path, input, name);
      assert.ok(result > 0, `${name} returned ${result}`);
    }
  });

  test(`${path}: decoded count overflow returns malformed`, async () => {
    const wasm = await instantiate(path);
    const decodedPointer = allocation(wasm, 4);
    const tablePointer = allocation(wasm, 16);
    const maskPointer = allocation(wasm, 5);
    const maskTablePointer = allocation(wasm, 16);
    const outputPointer = allocation(wasm, 1024);
    const allocations = [[decodedPointer, 4], [tablePointer, 16], [maskPointer, 5],
      [maskTablePointer, 16], [outputPointer, 1024]];
    try {
      new Uint8Array(wasm.memory.buffer).set([1, 2, 3, 4], decodedPointer);
      new Uint8Array(wasm.memory.buffer).set([1, 1, 2, 3, 4], maskPointer);
      new BigUint64Array(wasm.memory.buffer, tablePointer, 2).set([0n, 4n]);
      new BigUint64Array(wasm.memory.buffer, maskTablePointer, 2).set([0n, 5n]);
      const result = wasm.ktx2web_composite_decoded_alpha(
        decodedPointer, 4, tablePointer, 2, maskPointer, 5, maskTablePointer, 2,
        0xffffffff, 0xffffffff, 4n, 4n, outputPointer, 1024,
      ) >>> 0;
      assert.equal(result, 0);
    } finally {
      for (const [pointer, size] of allocations.reverse()) wasm.blood_free(pointer, size);
    }
  });

  test(`${path}: short output buffers are rejected before transcoding`, async () => {
    const input = bytes('../testdata/bench_base.ktx2');
    const { result, memory } = await decodeResult(path, input, 0, 4);
    assert.equal(result, 0);
    assert.ok(memory < 8 * 1024 * 1024, `short output triggered ${memory} bytes of memory`);
  });

  test(`${path}: zstd metadata must match the UASTC block count`, async () => {
    const input = bytes('../testdata/test_uastc_zstd.ktx2').slice();
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    view.setUint32(20, 1, true);
    view.setUint32(24, 1, true);
    const { result } = await decodeResult(path, input, 0, 4);
    assert.equal(result, 0);
  });

  test(`${path}: zstd output cannot trigger a header-sized allocation`, async () => {
    const original = bytes('../testdata/test_uastc_zstd.ktx2');
    const withExpected = (expected) => {
      const input = original.slice();
      new DataView(input.buffer, input.byteOffset, input.byteLength).setBigUint64(96, BigInt(expected), true);
      return input;
    };
    const small = await decodeResult(path, withExpected(4096), 0, 256 * 256 * 4);
    assert.equal(small.result, 0);
    assert.ok(small.memory < 64 * 1024 * 1024, `small output grew to ${small.memory}`);
    const huge = await decodeResult(path, withExpected(1024 * 1024 * 1024), 0, 256 * 256 * 4);
    assert.equal(huge.result, 0);
    assert.ok(huge.memory < 64 * 1024 * 1024, `huge declaration grew to ${huge.memory}`);
  });
}

test('public wrapper rejects malicious headers before allocation', async () => {
  const composite = await makeCompositor();
  const valid = makeKtx2();
  const huge = makeKtx2({ width: 0xffffffff, height: 1 });
  await assert.rejects(composite(huge, [valid]), /dimensions exceed the RGBA limit/);
  await assert.rejects(composite(makeKtx2({ levels: 65 }), [valid]), /unsupported mip count/);
  const hugeExpected = makeKtx2();
  const expectedView = new DataView(hugeExpected.buffer);
  expectedView.setUint32(44, 2, true);
  expectedView.setBigUint64(96, BigInt(256 * 1024 * 1024 + 1), true);
  await assert.rejects(composite(hugeExpected, [valid]), /output is too large/);
  await assert.rejects(composite(new Uint8Array(20), [valid]), /truncated header/);
  await assert.rejects(composite(valid, Array.from({ length: 257 }, () => valid)), /too many overlays/);
});

test('public wrapper supports valid original and cached paths with bounded memory', async () => {
  const composite = await makeCompositor();
  const input = makeKtx2();
  const original = await composite(input, [input]);
  assert.ok(original.length > 0);
  assert.ok(composite.getDiagnostics().memoryBytes < 256 * 1024 * 1024);
  const key = {};
  const cached = await composite(input, [input], true, key);
  assert.ok(cached.length > 0);
  const warm = await composite(input, [input], true, key);
  assert.ok(warm.length > 0);
  assert.equal(composite.getDiagnostics().route, 'cached');
  assert.equal(composite.getDiagnostics().hits, 1);
});

test('shared viewer layouts allow prefixes but reject mismatches', () => {
  const shared = { count: 20, total: 2000 };
  assert.equal(sharedLayoutMatches(shared, 5, 500), true);
  assert.equal(sharedLayoutMatches(shared, 20, 2000), true);
  assert.equal(sharedLayoutMatches(shared, 21, 2100), false);
  assert.equal(sharedLayoutMatches(shared, 5, 2001), false);
  assert.equal(sharedLayoutMatches(null, 5, 500), true);
});

test('shared viewer content checks reject same-size replacements', () => {
  const shared = { count: 2, hashes: ['a', 'b'] };
  assert.equal(sharedContentMatches(shared, ['a', 'b'], 2), true);
  assert.equal(sharedContentMatches(shared, ['a'], 1), true);
  assert.equal(sharedContentMatches(shared, ['x', 'b'], 2), false);
  assert.equal(sharedContentMatches(shared, ['a'], 2), false);
});

test('demo cannot silently skip composite hash verification', () => {
  const source = bytes('./gltf_demo.html').toString('utf8');
  assert.match(source, /SHA-256 is required for composite verification/);
  assert.doesNotMatch(source, /hashStatus === 'unavailable'/);
});

test('browser wrapper bypasses stale WASM caches', () => {
  const source = bytes('./ktx2web.js').toString('utf8');
  assert.match(source, /fetch\(url, \{ cache: 'no-store' \}\)/);
});

test('deployed viewer uses checked input and allocation helpers', () => {
  const source = bytes('./three_viewer.html').toString('utf8');
  assert.match(source, /textureInfo\(baseBytes\)/);
  assert.match(source, /checkedSize\(n, 'allocation'\)/);
  assert.match(source, /sharedLayoutMatches\(shared, count, total\)/);
  assert.match(source, /sharedContentMatches\(shared, sharedHashes, count\)/);
  assert.doesNotMatch(source, /const targetMB = 256/);
  assert.doesNotMatch(source, /function outputCapacity\(/);
});

test('cached alpha detects same-length input mutations', async () => {
  const composite = await makeCompositor();
  const base = makeOpaqueKtx2();
  const overlay = makeOpaqueKtx2();
  overlay[105] = 1;
  const key = {};
  const first = await composite(base, [overlay], true, key);
  overlay[105] = 2;
  const second = await composite(base, [overlay], true, key);
  assert.notDeepEqual(second, first, 'mutated input reused stale decoded bytes');
  assert.equal(composite.getDiagnostics().misses, 2);
  const third = await composite(base, [overlay], true, key);
  assert.deepEqual(third, second);
  assert.equal(composite.getDiagnostics().hits, 1);
});

let failures = 0;
for (const { name, run } of tests) {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (error) {
    failures++;
    console.error(`not ok ${name}: ${error.message}`);
  }
}
if (failures) process.exitCode = 1;
else console.log(`ok ${tests.length} security tests`);
