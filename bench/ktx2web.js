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

export async function createCompositor(
  url = new URL('./ktx2web.wasm', import.meta.url),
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

  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`WASM fetch failed: HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  const wasm = instance.exports;
  memory = wasm.memory;
  wasm.__wasm_call_ctors();

  return async function composite(base, overlays, alpha = false) {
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

    try {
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
      const written = wasm[compositeName](
        basePointer, base.length,
        overlaysPointer, total, overlays.length,
        tablePointer, overlays.length * 2,
        outputPointer, outputSize,
      ) >>> 0;
      if (written === 0) throw new Error('KTX2 compositing failed');

      const result = new Uint8Array(written);
      result.set(new Uint8Array(memory.buffer, outputPointer, written));
      return result;
    } finally {
      for (let i = allocations.length - 1; i >= 0; i--) {
        const [pointer, size] = allocations[i];
        wasm.blood_free(pointer, size);
      }
    }
  };
}
