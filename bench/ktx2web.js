const PAGE_SIZE = 65536;

function outputCapacity(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(20, true);
  const height = view.getUint32(24, true);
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
    width: view.getUint32(20, true),
    height: view.getUint32(24, true),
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
        const byte = new Uint8Array(memory.buffer, pointer, 1);
        if (byte[0] !== 0) return 0;
        byte[0] = 1;
        return 1;
      },
      __cxa_guard_release: () => {},
      _abort_js: () => { throw new Error('WASM abort'); },
      emscripten_resize_heap: (requested) => {
        const current = memory.buffer.byteLength;
        if (requested <= current) return 1;
        const pages = Math.ceil((requested - current) / PAGE_SIZE);
        return memory.grow(pages) >= 0 ? 1 : 0;
      },
    },
    wasi_snapshot_preview1: {
      fd_close: () => 0,
      fd_write: (fd, iovs, iovsLength, written) => {
        new DataView(memory.buffer).setUint32(written, 0, true);
        return 0;
      },
      fd_seek: () => 0,
    },
  };

  const response = await fetch(url);
  if (!response.ok) throw new Error(`WASM fetch failed: HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  const wasm = instance.exports;
  memory = wasm.memory;
  wasm.__wasm_call_ctors();

  // Alpha caching is opt-in. A key identifies immutable input bytes; replace it
  // or call invalidateDecodedCache() after editing any input in place.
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

  const buildDecodedCache = (base, overlays, key) => {
    const inputs = [base, ...overlays];
    const metas = inputs.map(textureInfo);
    const levels = metas[0].levels;
    for (const meta of metas) {
      if (meta.width !== metas[0].width || meta.height !== metas[0].height || meta.levels !== levels) {
        throw new Error('Overlay metadata mismatch');
      }
    }
    const arenaSize = metas.reduce((sum, meta) => sum + Array.from(
      { length: levels }, (_, level) => rgbaLength(meta, level),
    ).reduce((a, b) => a + b, 0), 0);
    const maskArenaSize = metas.reduce((sum, meta) => sum + Array.from(
      { length: levels }, (_, level) => blockCount(meta, level) * 5,
    ).reduce((a, b) => a + b, 0), 0);
    const tableEntries = inputs.length * levels * 2;
    const tableBytes = tableEntries * 8;
    const allocations = [];
    const alloc = (size) => {
      const pointer = wasm.blood_alloc(size, 16) >>> 0;
      if (pointer === 0) throw new Error(`Could not allocate ${size} bytes`);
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
        const inputPointer = wasm.blood_alloc(bytes.length, 16) >>> 0;
        if (inputPointer === 0) throw new Error(`Could not allocate ${bytes.length} bytes`);
        try {
          new Uint8Array(memory.buffer).set(bytes, inputPointer);
          for (let level = 0; level < levels; level++) {
            const len = rgbaLength(meta, level), blocks = blockCount(meta, level);
            const written = wasm.ktx2web_decode_rgba_level_masked(
              inputPointer, bytes.length, level,
              arenaPointer + arenaOffset, len,
              maskArenaPointer + maskArenaOffset, blocks * 5,
            ) >>> 0;
            if (written !== len) throw new Error(`KTX2 decode failed for input ${inputIndex} level ${level}`);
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
      if (arenaOffset !== arenaSize || maskArenaOffset !== maskArenaSize) {
        throw new Error('Decoded cache arena size mismatch');
      }
      return {
        key, inputs, lengths: inputs.map(bytes => bytes.length), levels,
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
    if (overlays.length === 0) throw new Error('At least one overlay is required');

    const total = overlays.reduce((sum, bytes) => sum + bytes.length, 0);
    const outputSize = outputCapacity(base);
    const targetBytes = 256 * 1024 * 1024;
    if (memory.buffer.byteLength < targetBytes) {
      const pages = Math.ceil((targetBytes - memory.buffer.byteLength) / PAGE_SIZE);
      if (memory.grow(pages) < 0) throw new Error('Could not grow WASM memory');
    }
    const allocations = [];
    const alloc = (size) => {
      const pointer = wasm.blood_alloc(size, 16) >>> 0;
      if (pointer === 0) throw new Error(`Could not allocate ${size} bytes`);
      allocations.push([pointer, size]);
      return pointer;
    };
    const copyOutput = (written, outputPointer) => {
      if (written === 0) throw new Error('KTX2 compositing failed');
      const result = new Uint8Array(written);
      result.set(new Uint8Array(memory.buffer, outputPointer, written));
      return result;
    };
    const canCache = allowCache && alpha && cacheKey !== undefined && cacheKey !== null
      && typeof wasm.ktx2web_decode_rgba_level_masked === 'function'
      && typeof wasm.ktx2web_composite_decoded_alpha === 'function';

    try {
      if (canCache) {
        const inputs = [base, ...overlays];
        const matches = decodedCache !== null && decodedCache.key === cacheKey
          && decodedCache.inputs.length === inputs.length
          && decodedCache.inputs.every((bytes, i) => bytes === inputs[i]
            && bytes.length === decodedCache.lengths[i]);
        let buildMs = 0, cacheHit = false;
        if (!matches) {
          diagnostics.misses++;
          clearDecodedCache();
          const buildStart = performance.now();
          decodedCache = buildDecodedCache(base, overlays, cacheKey);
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
      const basePointer = alloc(base.length);
      const overlaysPointer = alloc(total);
      const tablePointer = alloc(overlays.length * 16);
      const outputPointer = alloc(outputSize);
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

      const compositeName = alpha ? 'ktx2web_composite_alpha' : 'ktx2web_composite';
      const compositeStart = performance.now();
      const written = wasm[compositeName](
        basePointer, base.length,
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
    if (alpha && cacheKey !== undefined && cacheKey !== null) {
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
