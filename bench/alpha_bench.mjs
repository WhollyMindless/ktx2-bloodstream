import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `usage: node bench/alpha_bench.mjs [options]

Options:
  --candidate PATH  Candidate WASM (default: bench/ktx2web_decoded.wasm)
  --baseline PATH   Baseline WASM (default: bench/ktx2web.wasm)
  --mode MODE       all, paired, or cache (default: all)
  --case NAME       demo-alpha, demo-fast, or bench-alpha
  --runs N          Timed calls per round (default: 15)
  --rounds N        Alternating rounds (default: 5)
  --label NAME      Label for JSONL rows (default: alpha)
  --out PATH        JSONL output (default: output/alpha_ab.jsonl)
  --help            Show this help`;

function parseArgs(args) {
  const options = {
    candidate: 'bench/ktx2web_decoded.wasm', baseline: 'bench/ktx2web.wasm',
    mode: 'all', case: null, runs: 15, rounds: 5, label: 'alpha',
    out: 'output/alpha_ab.jsonl',
  };
  const names = new Set(['candidate', 'baseline', 'mode', 'case', 'runs', 'rounds', 'label', 'out']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (!arg.startsWith('--') || !names.has(arg.slice(2))) throw new Error(`Unknown option: ${arg}\n${USAGE}`);
    const name = arg.slice(2), value = args[++i];
    if (value === undefined) throw new Error(`Missing value for ${arg}\n${USAGE}`);
    options[name] = name === 'runs' || name === 'rounds' ? Number(value) : value;
  }
  if (!Number.isInteger(options.runs) || options.runs < 1 || !Number.isInteger(options.rounds) || options.rounds < 1) {
    throw new Error(`runs and rounds must be positive integers\n${USAGE}`);
  }
  if (!['all', 'paired', 'cache'].includes(options.mode)) throw new Error(`Invalid mode: ${options.mode}\n${USAGE}`);
  return options;
}

const options = parseArgs(process.argv.slice(2));
const demoNames = [
  'blood_cloth_1k', 'blood_cloth_02_1k', 'blood_cloth_03_1k', 'blood_cloth_04_1k',
  'blood_cloth_05_1k', 'blood_cloth_06_1k', 'slime_cloth_01_1k', 'slime_cloth_02_1k',
  'slime_cloth_03_1k', 'slime_cloth_04_1k',
];
const specs = {
  'demo-alpha': {
    alpha: true, base: 'testdata/dining_table/ktx2/dining_table_diff_1k.ktx2',
    overlays: demoNames.map(name => `testdata/dining_table/ktx2/${name}.ktx2`),
  },
  'demo-fast': {
    alpha: false, base: 'testdata/dining_table/ktx2/dining_table_diff_1k.ktx2',
    overlays: demoNames.map(name => `testdata/dining_table/ktx2/${name}.ktx2`),
  },
  'bench-alpha': {
    alpha: true, base: 'testdata/bench_base.ktx2',
    overlays: Array.from({ length: 20 }, (_, i) => `testdata/color_overlay_${String(i).padStart(2, '0')}.ktx2`),
  },
};
const selectedSpecs = Object.entries(specs).filter(([name, spec]) =>
  (!options.case || options.case === name) && (options.mode !== 'cache' || spec.alpha));
if (selectedSpecs.length === 0) throw new Error(`No matching case: ${options.case}\n${USAGE}`);

function resolveRoot(value) {
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function outputCapacity(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(20, true), height = view.getUint32(24, true);
  const levelCount = Math.max(1, view.getUint32(40, true));
  let blocks = 0;
  for (let level = 0; level < levelCount; level++) {
    const w = Math.max(1, Math.floor(width / (2 ** level)));
    const h = Math.max(1, Math.floor(height / (2 ** level)));
    blocks += Math.ceil(w / 4) * Math.ceil(h / 4);
  }
  return blocks * 16 + levelCount * 24 + 8192;
}

function textureInfo(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(20, true), height: view.getUint32(24, true),
    levels: Math.max(1, view.getUint32(40, true)),
  };
}

function rgbaLength(meta, level) {
  const width = Math.max(1, Math.floor(meta.width / (2 ** level)));
  const height = Math.max(1, Math.floor(meta.height / (2 ** level)));
  return width * height * 4;
}

function blockCount(meta, level) {
  const width = Math.max(1, Math.floor(meta.width / (2 ** level)));
  const height = Math.max(1, Math.floor(meta.height / (2 ** level)));
  return Math.ceil(width / 4) * Math.ceil(height / 4);
}

async function createInstance(file, targetBytes) {
  let memory;
  const imports = { env: {
    __assert_fail: () => { throw new Error('WASM assert failed'); },
    _ZSt15get_new_handlerv: () => 0,
    __cxa_guard_acquire: pointer => {
      const byte = new Uint8Array(memory.buffer, pointer, 1);
      if (byte[0] !== 0) return 0;
      byte[0] = 1;
      return 1;
    },
    __cxa_guard_release: () => {},
    _abort_js: () => { throw new Error('WASM abort'); },
    emscripten_resize_heap: requested => {
      const current = memory.buffer.byteLength;
      if (requested <= current) return 1;
      return memory.grow(Math.ceil((requested - current) / 65536)) >= 0 ? 1 : 0;
    },
  }, wasi_snapshot_preview1: {
    fd_close: () => 0,
    fd_write: (fd, iovs, iovsLength, written) => {
      new DataView(memory.buffer).setUint32(written, 0, true);
      return 0;
    },
    fd_seek: () => 0,
  } };
  const bytes = fs.readFileSync(file);
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const wasm = instance.exports;
  memory = wasm.memory;
  wasm.__wasm_call_ctors();
  if (memory.buffer.byteLength < targetBytes) {
    const pages = Math.ceil((targetBytes - memory.buffer.byteLength) / 65536);
    if (memory.grow(pages) < 0) throw new Error(`Could not grow WASM memory for ${file}`);
  }
  return {
    wasm, memory, path: file,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

function freeAllocations(wasm, allocations) {
  for (let i = allocations.length - 1; i >= 0; i--) {
    const [pointer, size] = allocations[i];
    wasm.blood_free(pointer, size);
  }
}

function makeOriginalState(spec, instance, base, overlays) {
  const total = overlays.reduce((sum, bytes) => sum + bytes.length, 0);
  const outputSize = outputCapacity(base), allocations = [];
  const { wasm, memory } = instance;
  const alloc = size => {
    const pointer = wasm.blood_alloc(size, 16) >>> 0;
    if (pointer === 0) throw new Error(`Allocation failed for ${size} bytes`);
    allocations.push([pointer, size]);
    return pointer;
  };
  const free = () => freeAllocations(wasm, allocations);
  try {
    const basePointer = alloc(base.length), overlaysPointer = alloc(total);
    const tablePointer = alloc(overlays.length * 16), outputPointer = alloc(outputSize);
    const heap = new Uint8Array(memory.buffer);
    heap.set(base, basePointer);
    const table = new BigUint64Array(memory.buffer, tablePointer, overlays.length * 2);
    let offset = 0;
    for (let i = 0; i < overlays.length; i++) {
      const bytes = overlays[i];
      heap.set(bytes, overlaysPointer + offset);
      table[i * 2] = BigInt(offset);
      table[i * 2 + 1] = BigInt(bytes.length);
      offset += bytes.length;
    }
    let written = 0;
    const call = () => {
      written = wasm[spec.alpha ? 'ktx2web_composite_alpha' : 'ktx2web_composite'](
        basePointer, base.length, overlaysPointer, total, overlays.length,
        tablePointer, overlays.length * 2, outputPointer, outputSize,
      ) >>> 0;
      if (written === 0) throw new Error('Original composite failed');
      return written;
    };
    const hash = () => crypto.createHash('sha256')
      .update(new Uint8Array(memory.buffer, outputPointer, written)).digest('hex');
    return { call, hash, free, instance };
  } catch (error) {
    free();
    throw error;
  }
}

function prepareDecoded(instance, base, overlays) {
  const { wasm, memory } = instance;
  const baseMeta = textureInfo(base), overlayMeta = overlays.map(textureInfo), levels = baseMeta.levels;
  for (const meta of overlayMeta) {
    if (meta.width !== baseMeta.width || meta.height !== baseMeta.height || meta.levels !== levels) {
      throw new Error('Overlay metadata mismatch');
    }
  }
  const inputs = [base, ...overlays], metas = [baseMeta, ...overlayMeta];
  const arenaSize = metas.reduce((sum, meta) => sum + Array.from(
    { length: levels }, (_, level) => rgbaLength(meta, level),
  ).reduce((a, b) => a + b, 0), 0);
  const maskArenaSize = metas.reduce((sum, meta) => sum + Array.from(
    { length: levels }, (_, level) => blockCount(meta, level) * 5,
  ).reduce((a, b) => a + b, 0), 0);
  const tableEntries = inputs.length * levels * 2, tableBytes = tableEntries * 8;
  const outputSize = outputCapacity(base), allocations = [];
  const alloc = (size, track = true) => {
    const pointer = wasm.blood_alloc(size, 16) >>> 0;
    if (pointer === 0) throw new Error(`Allocation failed for ${size} bytes`);
    if (track) allocations.push([pointer, size]);
    return pointer;
  };
  const free = () => freeAllocations(wasm, allocations);
  let arenaPointer = 0, tablePointer = 0, maskArenaPointer = 0, maskTablePointer = 0;
  try {
    arenaPointer = alloc(arenaSize);
    tablePointer = alloc(tableBytes);
    maskArenaPointer = alloc(maskArenaSize);
    maskTablePointer = alloc(tableBytes);
    let arenaOffset = 0, maskArenaOffset = 0;
    for (let inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
      const bytes = inputs[inputIndex], meta = metas[inputIndex];
      const inputPointer = alloc(bytes.length, false);
      try {
        new Uint8Array(memory.buffer).set(bytes, inputPointer);
        for (let level = 0; level < levels; level++) {
          const len = rgbaLength(meta, level), blocks = blockCount(meta, level);
          const written = wasm.ktx2web_decode_rgba_level_masked(
            inputPointer, bytes.length, level,
            arenaPointer + arenaOffset, len,
            maskArenaPointer + maskArenaOffset, blocks * 5,
          ) >>> 0;
          if (written !== len) throw new Error(`Decode failed for input ${inputIndex} level ${level}: ${written} != ${len}`);
          const entry = (inputIndex * levels + level) * 2;
          const table = new BigUint64Array(memory.buffer, tablePointer, tableEntries);
          table[entry] = BigInt(arenaOffset);
          table[entry + 1] = BigInt(len);
          const maskTable = new BigUint64Array(memory.buffer, maskTablePointer, tableEntries);
          maskTable[entry] = BigInt(maskArenaOffset);
          maskTable[entry + 1] = BigInt(blocks * 5);
          arenaOffset += len;
          maskArenaOffset += blocks * 5;
        }
      } finally {
        wasm.blood_free(inputPointer, bytes.length);
      }
    }
    if (arenaOffset !== arenaSize || maskArenaOffset !== maskArenaSize) throw new Error('Decoded arena size mismatch');
    let written = 0;
    const outputPointer = alloc(outputSize);
    const call = () => {
      written = wasm.ktx2web_composite_decoded_alpha(
        arenaPointer, arenaSize, tablePointer, tableEntries,
        maskArenaPointer, maskArenaSize, maskTablePointer, tableEntries,
        overlays.length, levels, BigInt(baseMeta.width), BigInt(baseMeta.height),
        outputPointer, outputSize,
      ) >>> 0;
      if (written === 0) throw new Error('Decoded composite failed');
      return written;
    };
    const hash = () => crypto.createHash('sha256')
      .update(new Uint8Array(memory.buffer, outputPointer, written)).digest('hex');
    return {
      call, hash, free, instance,
      cacheBytes: arenaSize + tableBytes + maskArenaSize + tableBytes,
    };
  } catch (error) {
    free();
    throw error;
  }
}

function makeRow(label, mode, caseName, round, state, times) {
  return {
    label: `${label}-${mode}-${state.role}-r${round}`, case: caseName, round,
    mode, role: state.role, runs: times.length, medianMs: median(times),
    meanMs: times.reduce((a, b) => a + b, 0) / times.length,
    minMs: Math.min(...times), maxMs: Math.max(...times), timesMs: times,
    sha256: state.hash(), wasmPath: state.instance.path, wasmSha256: state.instance.sha256,
    cacheBytes: state.cacheBytes ?? 0, memoryBytes: state.instance.memory.buffer.byteLength,
  };
}

function runRound(label, mode, caseName, round, states, expected) {
  const times = Object.fromEntries(states.map(state => [state.role, []]));
  for (let i = 0; i < options.runs; i++) {
    const order = i % 2 === 0 ? states : [...states].reverse();
    for (const state of order) {
      const start = performance.now();
      state.call();
      times[state.role].push(performance.now() - start);
      if (state.hash() !== expected.get(state.role)) {
        throw new Error(`${caseName} output changed for ${state.role} in round ${round}`);
      }
    }
  }
  return states.map(state => makeRow(label, mode, caseName, round, state, times[state.role]));
}

const baseline = options.mode === 'cache' ? null : await createInstance(
  resolveRoot(options.baseline), 256 * 1024 * 1024,
);
const candidate = await createInstance(
  resolveRoot(options.candidate), options.mode === 'paired' ? 256 * 1024 * 1024 : 512 * 1024 * 1024,
);
const outputPath = resolveRoot(options.out);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
const rows = [];
fs.writeFileSync(outputPath, JSON.stringify({
  label: options.label, mode: options.mode, runs: options.runs, rounds: options.rounds,
  case: options.case ?? 'all', cases: selectedSpecs.map(([name]) => name),
  baselineWasm: baseline?.path ?? null, baselineSha256: baseline?.sha256 ?? null,
  candidateWasm: candidate.path, candidateSha256: candidate.sha256,
}) + '\n');

function emit(row) {
  rows.push(row);
  fs.appendFileSync(outputPath, JSON.stringify(row) + '\n');
}

function runCase(caseName, spec) {
  const base = fs.readFileSync(resolveRoot(spec.base));
  const overlays = spec.overlays.map(file => fs.readFileSync(resolveRoot(file)));
  const baselineState = baseline === null ? null : makeOriginalState(spec, baseline, base, overlays);
  const candidateState = makeOriginalState(spec, candidate, base, overlays);
  let cacheState = null;
  try {
    if (options.mode !== 'paired' && spec.alpha) cacheState = prepareDecoded(candidate, base, overlays);
    baselineState?.call();
    candidateState.call();
    cacheState?.call();
    const expectedHash = candidateState.hash();
    if (baselineState && baselineState.hash() !== expectedHash) {
      throw new Error(`${caseName} baseline/candidate output mismatch`);
    }
    if (cacheState && cacheState.hash() !== expectedHash) {
      throw new Error(`${caseName} original/cached output mismatch`);
    }
    if (options.mode !== 'cache' && baselineState) {
      baselineState.role = 'baseline';
      candidateState.role = 'candidate';
      const expected = new Map([['baseline', expectedHash], ['candidate', expectedHash]]);
      const states = [baselineState, candidateState];
      for (let round = 1; round <= options.rounds; round++) {
        for (const row of runRound(options.label, 'paired', caseName, round, states, expected)) emit(row);
      }
    }
    if (options.mode !== 'paired' && cacheState) {
      candidateState.role = 'original';
      cacheState.role = 'cached';
      const expected = new Map([['original', expectedHash], ['cached', expectedHash]]);
      const states = [candidateState, cacheState];
      for (let round = 1; round <= options.rounds; round++) {
        for (const row of runRound(options.label, 'cache', caseName, round, states, expected)) emit(row);
      }
    }
  } finally {
    cacheState?.free();
    candidateState.free();
    baselineState?.free();
  }
}

for (const [caseName, spec] of selectedSpecs) runCase(caseName, spec);

const summaries = new Map();
for (const row of rows) {
  const key = `${row.case} ${row.mode} ${row.role}`;
  if (!summaries.has(key)) summaries.set(key, []);
  summaries.get(key).push(row.medianMs);
}
for (const [key, values] of summaries) console.log(`${key}: ${median(values).toFixed(2)} ms`);
console.log(`Wrote ${rows.length} rows to ${outputPath}`);
