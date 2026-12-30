const PAGE_SIZE = 65536;
const MAX_LEVEL_COUNT = 64;
const MAX_OVERLAYS = 256;
const MAX_RGBA_BYTES = 256 * 1024 * 1024;
const MAX_ALLOCATION_BYTES = 512 * 1024 * 1024;
const MAX_CACHE_BYTES = 512 * 1024 * 1024;
const MAX_WASM_MEMORY = 1024 * 1024 * 1024;
const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

function invalid(message) {
  throw new Error(`Invalid KTX2 input: ${message}`);
}

function checkedAdd(a, b, label) {
  const result = a + b;
  if (!Number.isSafeInteger(result)) invalid(`${label} overflow`);
  return result;
}

function checkedMul(a, b, label) {
  const result = a * b;
  if (!Number.isSafeInteger(result)) invalid(`${label} overflow`);
  return result;
}

function checkedSize(size, label, limit = MAX_ALLOCATION_BYTES) {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) invalid(`${label} is too large`);
  return size;
}

function textureInfo(bytes) {
  if (!ArrayBuffer.isView(bytes)) invalid('expected a byte array');
  if (bytes.byteLength < 80) invalid('truncated header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < KTX2_IDENTIFIER.length; i++) {
    if (view.getUint8(i) !== KTX2_IDENTIFIER[i]) invalid('bad identifier');
  }
  const width = view.getUint32(20, true);
  const height = view.getUint32(24, true);
  const levels = view.getUint32(40, true);
  const scheme = view.getUint32(44, true);
  if (width === 0 || height === 0) invalid('zero dimensions');
  if (width > MAX_RGBA_BYTES / 4 || height > MAX_RGBA_BYTES / (width * 4)) {
    invalid('dimensions exceed the RGBA limit');
  }
  if (levels === 0 || levels > MAX_LEVEL_COUNT) invalid('unsupported mip count');
  if (80 + levels * 24 > bytes.byteLength) invalid('truncated level index');
  if (view.getUint32(12, true) !== 0 || view.getUint32(28, true) !== 0
      || view.getUint32(32, true) > 1 || view.getUint32(36, true) !== 1
      || (scheme !== 0 && scheme !== 2)) invalid('unsupported texture layout');
  const inputLength = BigInt(bytes.byteLength);
  for (let level = 0; level < levels; level++) {
    const at = 80 + level * 24;
    const offset = view.getBigUint64(at, true);
    const length = view.getBigUint64(at + 8, true);
    const expected = view.getBigUint64(at + 16, true);
    if (offset > inputLength || length > inputLength - offset) invalid(`invalid level ${level} range`);
    if (expected > BigInt(MAX_RGBA_BYTES)) invalid(`level ${level} output is too large`);
  }
  return { width, height, levels };
}

function levelSize(meta, level) {
  const divisor = 2 ** level;
  const width = Math.max(1, Math.floor(meta.width / divisor));
  const height = Math.max(1, Math.floor(meta.height / divisor));
  const rgba = checkedMul(checkedMul(width, height, 'pixel count'), 4, 'RGBA size');
  checkedSize(rgba, 'RGBA level', MAX_RGBA_BYTES);
  const blocks = checkedMul(Math.ceil(width / 4), Math.ceil(height / 4), 'block count');
  return { width, height, rgba, blocks };
}

function rgbaLength(meta, level) {
  return levelSize(meta, level).rgba;
}

function blockCount(meta, level) {
  return levelSize(meta, level).blocks;
}

function outputCapacity(bytes, meta = textureInfo(bytes)) {
  let blocks = 0;
  for (let level = 0; level < meta.levels; level++) {
    blocks = checkedAdd(blocks, checkedMul(levelSize(meta, level).blocks, 16, 'output blocks'), 'output size');
  }
  const indexBytes = checkedMul(meta.levels, 24, 'level index size');
  return checkedSize(checkedAdd(checkedAdd(blocks, indexBytes, 'output size'), 8192, 'output size'), 'output size');
}

function sumLengths(lengths, label, limit) {
  let total = 0;
  for (const length of lengths) total = checkedAdd(total, length, label);
  return checkedSize(total, label, limit);
}

function sharedLayoutMatches(shared, count, total) {
  if (shared === null) return true;
  return Number.isInteger(count) && count > 0 && count <= shared.count
    && Number.isSafeInteger(total) && total >= 0 && total <= shared.total;
}

function sharedContentMatches(shared, hashes, count) {
  return Array.isArray(shared.hashes) && shared.hashes.length === shared.count
    && hashes.length === count && hashes.every((hash, i) => hash === shared.hashes[i]);
}

function cacheSupported() {
  return typeof globalThis.crypto?.subtle?.digest === 'function';
}

async function hashInputs(inputs) {
  return Promise.all(inputs.map(async (bytes) => {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }));
}

async function createSingleCompositor(
  url = new URL('./ktx2web.wasm', import.meta.url),
  allowCache = true,
) {
  let memory;
  const imports = {
    env: {
      __assert_fail: () => { throw new Error('WASM assert failed'); },
      _ZSt15get_new_handlerv: () => 0,
      __cxa_guard_acquire: (pointer) => {
        if (!memory || pointer < 0 || pointer >= memory.buffer.byteLength) throw new Error('Invalid guard pointer');
        const byte = new Uint8Array(memory.buffer, pointer, 1);
        if (byte[0] !== 0) return 0;
        byte[0] = 1;
        return 1;
      },
      __cxa_guard_release: () => {},
      _abort_js: () => { throw new Error('WASM abort'); },
      emscripten_resize_heap: (requested) => {
        if (!memory || !Number.isSafeInteger(requested) || requested > MAX_WASM_MEMORY) return 0;
        const current = memory.buffer.byteLength;
        if (requested <= current) return 1;
        const pages = Math.ceil((requested - current) / PAGE_SIZE);
        return memory.grow(pages) >= 0 ? 1 : 0;
      },
    },
    wasi_snapshot_preview1: {
      fd_close: () => 0,
      fd_write: (fd, iovs, iovsLength, written) => {
        if (!memory || written < 0 || written + 4 > memory.buffer.byteLength) return 1;
        new DataView(memory.buffer).setUint32(written, 0, true);
        return 0;
      },
      fd_seek: () => 0,
    },
  };

  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`WASM fetch failed: HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  const wasm = instance.exports;
  memory = wasm.memory;
  wasm.__wasm_call_ctors();

  const ensureMemory = (requested) => {
    checkedSize(requested, 'WASM memory request', MAX_WASM_MEMORY);
    const current = memory.buffer.byteLength;
    if (requested <= current) return;
    const pages = Math.ceil((requested - current) / PAGE_SIZE);
    if (memory.grow(pages) < 0 || memory.buffer.byteLength < requested) {
      throw new Error('Could not grow WASM memory');
    }
  };

  // Alpha caching is opt-in. SHA-256 fingerprints detect in-place edits;
  // cacheKey selects the entry, while content hashes prevent stale reuse.
  let decodedCache = null;
  const diagnostics = {
    builds: 0, hits: 0, misses: 0, fallbacks: 0, invalidations: 0,
    lastCall: null,
  };
  const clearDecodedCache = () => {
    if (decodedCache === null) return;
    diagnostics.invalidations++;
    for (let i = decodedCache.allocations.length - 1; i >= 0; i--) {
      const [pointer, size] = decodedCache.allocations[i];
      wasm.blood_free(pointer, size);
    }
    decodedCache = null;
  };

  const buildDecodedCache = (base, overlays, key, hashes) => {
    const inputs = [base, ...overlays];
    const metas = inputs.map(textureInfo);
    const levels = metas[0].levels;
    for (const meta of metas) {
      if (meta.width !== metas[0].width || meta.height !== metas[0].height || meta.levels !== levels) {
        throw new Error('Overlay metadata mismatch');
      }
    }
    const arenaSizes = metas.map((meta) => {
      let total = 0;
      for (let level = 0; level < levels; level++) total = checkedAdd(total, rgbaLength(meta, level), 'decoded arena');
      return total;
    });
    const maskSizes = metas.map((meta) => {
      let total = 0;
      for (let level = 0; level < levels; level++) total = checkedAdd(total, blockCount(meta, level) * 5, 'mask arena');
      return total;
    });
    const arenaSize = sumLengths(arenaSizes, 'decoded arena', MAX_CACHE_BYTES);
    const maskArenaSize = sumLengths(maskSizes, 'mask arena', MAX_CACHE_BYTES);
    const tableEntries = checkedMul(checkedMul(inputs.length, levels, 'table entries'), 2, 'table entries');
    const tableBytes = checkedSize(checkedMul(tableEntries, 8, 'table bytes'), 'table bytes');
    checkedSize(checkedAdd(arenaSize, maskArenaSize, 'cache size'), 'cache size', MAX_CACHE_BYTES);
    const largestInput = Math.max(...inputs.map((input) => input.byteLength));
    ensureMemory(checkedAdd(checkedAdd(arenaSize, maskArenaSize, 'cache size'),
      checkedAdd(checkedMul(tableEntries, 16, 'cache tables'), largestInput, 'cache working set'), 'cache working set'));
    const allocations = [];
    const alloc = (size) => {
      checkedSize(size, 'allocation');
      const pointer = wasm.blood_alloc(size, 16) >>> 0;
      if (pointer === 0) throw new Error(`Could not allocate ${size} bytes`);
      if (pointer + size > memory.buffer.byteLength) {
        wasm.blood_free(pointer, size);
        throw new Error(`Allocation outside WASM memory: ${size} bytes`);
      }
      allocations.push([pointer, size]);
      return pointer;
    };
    let arenaPointer = 0, tablePointer = 0, maskArenaPointer = 0, maskTablePointer = 0;

    try {
      arenaPointer = alloc(arenaSize);
      tablePointer = alloc(tableBytes);
      maskArenaPointer = alloc(maskArenaSize);
      maskTablePointer = alloc(tableBytes);
      let arenaOffset = 0, maskArenaOffset = 0;
      for (let inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
        const bytes = inputs[inputIndex], meta = metas[inputIndex];
        checkedSize(bytes.byteLength, 'input allocation', MAX_INPUT_BYTES);
        const inputPointer = wasm.blood_alloc(bytes.byteLength, 16) >>> 0;
        if (inputPointer === 0) throw new Error(`Could not allocate ${bytes.byteLength} bytes`);
        try {
          if (inputPointer + bytes.byteLength > memory.buffer.byteLength) throw new Error('Input outside WASM memory');
          new Uint8Array(memory.buffer).set(bytes, inputPointer);
          for (let level = 0; level < levels; level++) {
            const size = levelSize(meta, level);
            const written = wasm.ktx2web_decode_rgba_level_masked(
              inputPointer, bytes.byteLength, level,
              arenaPointer + arenaOffset, size.rgba,
              maskArenaPointer + maskArenaOffset, size.blocks * 5,
            ) >>> 0;
            if (written !== size.rgba) throw new Error(`KTX2 decode failed for input ${inputIndex} level ${level}`);
            const entry = (inputIndex * levels + level) * 2;
            const table = new BigUint64Array(memory.buffer, tablePointer, tableEntries);
            table[entry] = BigInt(arenaOffset);
            table[entry + 1] = BigInt(size.rgba);
            const maskTable = new BigUint64Array(memory.buffer, maskTablePointer, tableEntries);
            maskTable[entry] = BigInt(maskArenaOffset);
            maskTable[entry + 1] = BigInt(size.blocks * 5);
            arenaOffset = checkedAdd(arenaOffset, size.rgba, 'decoded arena offset');
            maskArenaOffset = checkedAdd(maskArenaOffset, size.blocks * 5, 'mask arena offset');
          }
        } finally {
          wasm.blood_free(inputPointer, bytes.byteLength);
        }
      }
      if (arenaOffset !== arenaSize || maskArenaOffset !== maskArenaSize) {
        throw new Error('Decoded cache arena size mismatch');
      }
      return {
        key, inputs, lengths: inputs.map(bytes => bytes.byteLength), hashes, levels,
        width: metas[0].width, height: metas[0].height,
        arenaPointer, arenaSize, tablePointer, tableEntries,
        maskArenaPointer, maskArenaSize, maskTablePointer, allocations,
      };
    } catch (error) {
      for (let i = allocations.length - 1; i >= 0; i--) {
        const [pointer, size] = allocations[i];
        wasm.blood_free(pointer, size);
      }
      throw error;
    }
  };

  const composite = async function (base, overlays, alpha = false, cacheKey) {
    if (!Array.isArray(overlays) || overlays.length === 0) throw new Error('At least one overlay is required');
    if (overlays.length > MAX_OVERLAYS) invalid('too many overlays');
    const baseMeta = textureInfo(base);
    const overlayMetas = overlays.map(textureInfo);
    for (const meta of overlayMetas) {
      if (meta.width !== baseMeta.width || meta.height !== baseMeta.height || meta.levels !== baseMeta.levels) {
        throw new Error('Overlay metadata mismatch');
      }
    }
    const total = sumLengths(overlays.map(bytes => bytes.byteLength), 'overlay bytes', MAX_INPUT_BYTES);
    const outputSize = outputCapacity(base, baseMeta);
    const tableBytes = checkedSize(checkedMul(overlays.length, 16, 'overlay table'), 'overlay table');
    const canCache = allowCache && alpha && cacheKey !== undefined && cacheKey !== null && cacheSupported()
      && typeof wasm.ktx2web_decode_rgba_level_masked === 'function'
      && typeof wasm.ktx2web_composite_decoded_alpha === 'function';

    const allocations = [];
    const alloc = (size) => {
      checkedSize(size, 'allocation');
      const pointer = wasm.blood_alloc(size, 16) >>> 0;
      if (pointer === 0) throw new Error(`Could not allocate ${size} bytes`);
      if (pointer + size > memory.buffer.byteLength) {
        wasm.blood_free(pointer, size);
        throw new Error(`Allocation outside WASM memory: ${size} bytes`);
      }
      allocations.push([pointer, size]);
      return pointer;
    };
    const copyOutput = (written, outputPointer) => {
      if (written === 0 || written > outputSize) throw new Error('KTX2 compositing failed');
      if (outputPointer + written > memory.buffer.byteLength) throw new Error('KTX2 output outside WASM memory');
      const result = new Uint8Array(written);
      result.set(new Uint8Array(memory.buffer, outputPointer, written));
      return result;
    };

    try {
      if (canCache) {
        const inputs = [base, ...overlays];
        const hashes = await hashInputs(inputs);
        const matches = decodedCache !== null && decodedCache.key === cacheKey
          && decodedCache.inputs.length === inputs.length
          && decodedCache.inputs.every((bytes, i) => bytes === inputs[i]
            && bytes.byteLength === decodedCache.lengths[i])
          && decodedCache.hashes.every((hash, i) => hash === hashes[i]);
        let buildMs = 0, cacheHit = false;
        if (!matches) {
          diagnostics.misses++;
          clearDecodedCache();
          const buildStart = performance.now();
          decodedCache = buildDecodedCache(base, overlays, cacheKey, hashes);
          buildMs = performance.now() - buildStart;
          diagnostics.builds++;
        } else {
          diagnostics.hits++;
          cacheHit = true;
        }
        const outputPointer = alloc(outputSize);
        const compositeStart = performance.now();
        const written = wasm.ktx2web_composite_decoded_alpha(
          decodedCache.arenaPointer, decodedCache.arenaSize,
          decodedCache.tablePointer, decodedCache.tableEntries,
          decodedCache.maskArenaPointer, decodedCache.maskArenaSize,
          decodedCache.maskTablePointer, decodedCache.tableEntries,
          overlays.length, decodedCache.levels,
          BigInt(decodedCache.width), BigInt(decodedCache.height),
          outputPointer, outputSize,
        ) >>> 0;
        const compositeMs = performance.now() - compositeStart;
        const copyStart = performance.now();
        const result = copyOutput(written, outputPointer);
        const copyMs = performance.now() - copyStart;
        diagnostics.lastCall = { mode: 'decoded', cacheHit, buildMs, compositeMs, copyMs };
        return result;
      }

      if (alpha && cacheKey !== undefined && cacheKey !== null) diagnostics.fallbacks++;
      if (alpha) clearDecodedCache();
      ensureMemory(checkedAdd(checkedAdd(base.byteLength, total, 'input working set'),
        checkedAdd(tableBytes, outputSize, 'output working set'), 'working set'));
      const basePointer = alloc(base.byteLength);
      const overlaysPointer = alloc(total);
      const tablePointer = alloc(tableBytes);
      const outputPointer = alloc(outputSize);
      const heap = new Uint8Array(memory.buffer);
      heap.set(base, basePointer);

      const table = new BigUint64Array(memory.buffer, tablePointer, overlays.length * 2);
      let offset = 0;
      for (let i = 0; i < overlays.length; i++) {
        const bytes = overlays[i];
        heap.set(bytes, overlaysPointer + offset);
        table[i * 2] = BigInt(offset);
        table[i * 2 + 1] = BigInt(bytes.byteLength);
        offset = checkedAdd(offset, bytes.byteLength, 'overlay offset');
      }

      const compositeName = alpha ? 'ktx2web_composite_alpha' : 'ktx2web_composite';
      const compositeStart = performance.now();
      const written = wasm[compositeName](
        basePointer, base.byteLength,
        overlaysPointer, total, overlays.length,
        tablePointer, overlays.length * 2,
        outputPointer, outputSize,
      ) >>> 0;
      const compositeMs = performance.now() - compositeStart;
      const copyStart = performance.now();
      const result = copyOutput(written, outputPointer);
      const copyMs = performance.now() - copyStart;
      diagnostics.lastCall = {
        mode: alpha ? 'original-alpha' : 'original-fast', cacheHit: false,
        buildMs: 0, compositeMs, copyMs,
      };
      return result;
    } finally {
      for (let i = allocations.length - 1; i >= 0; i--) {
        const [pointer, size] = allocations[i];
        wasm.blood_free(pointer, size);
      }
    }
  };
  composite.getDiagnostics = () => ({
    ...diagnostics,
    lastCall: diagnostics.lastCall === null ? null : { ...diagnostics.lastCall },
    memoryBytes: memory.buffer.byteLength,
    cacheBytes: decodedCache === null ? 0 : decodedCache.allocations.reduce(
      (sum, [, size]) => sum + size, 0,
    ),
  });
  composite.invalidateDecodedCache = clearDecodedCache;
  return composite;
}

// Keep normal compositing on the original module. Keyed alpha calls lazily load
// a separate module so adding cache exports cannot change the original code path.
export async function createCompositor(
  url = new URL('./ktx2web.wasm', import.meta.url),
  decodedUrl = new URL('./ktx2web_decoded.wasm', import.meta.url),
) {
  const original = await createSingleCompositor(url, false);
  let cached = null, decodedInitMs = null, lastRoute = 'original';
  const composite = async (base, overlays, alpha = false, cacheKey) => {
    if (alpha && cacheKey !== undefined && cacheKey !== null && cacheSupported()) {
      lastRoute = 'cached';
      if (cached === null) {
        const initStart = performance.now();
        cached = await createSingleCompositor(decodedUrl, true);
        decodedInitMs = performance.now() - initStart;
      }
      return cached(base, overlays, true, cacheKey);
    }
    lastRoute = 'original';
    return original(base, overlays, alpha);
  };
  composite.getDiagnostics = () => {
    const source = lastRoute === 'cached' && cached !== null ? cached : original;
    const current = source.getDiagnostics?.() ?? {};
    const cachedDiagnostics = cached?.getDiagnostics?.() ?? {};
    return {
      ...current,
      builds: cachedDiagnostics.builds ?? current.builds ?? 0,
      hits: cachedDiagnostics.hits ?? current.hits ?? 0,
      misses: cachedDiagnostics.misses ?? current.misses ?? 0,
      fallbacks: cachedDiagnostics.fallbacks ?? current.fallbacks ?? 0,
      invalidations: cachedDiagnostics.invalidations ?? current.invalidations ?? 0,
      cacheBytes: cachedDiagnostics.cacheBytes ?? 0,
      decodedMemoryBytes: cachedDiagnostics.memoryBytes ?? null,
      decodedInitMs, route: lastRoute,
    };
  };
  composite.invalidateDecodedCache = () => {
    if (cached !== null) cached.invalidateDecodedCache();
  };
  return composite;
}

export {
  textureInfo, outputCapacity, sumLengths, checkedAdd, checkedMul, checkedSize, sharedLayoutMatches,
  sharedContentMatches, hashInputs, cacheSupported,
  MAX_OVERLAYS, MAX_RGBA_BYTES, MAX_WASM_MEMORY, MAX_INPUT_BYTES, MAX_ALLOCATION_BYTES,
};
