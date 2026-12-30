# KTX2 Bloodstream

![Animated overview: swap one material tile and upload one combined KTX2 texture](bench/hero.gif)

Combine a base KTX2 texture with overlays into one BC3 texture.

Opaque block-copy benchmarks (ms):

| Platform | 5 overlays | 10 overlays | 15 overlays | 20 overlays |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 8.32 ms | 15.06 ms | 23.04 ms | 29.18 ms |
| Android | — | — | — | 50 ms |

[Static hero preview](bench/hero.png) · [Try the WebGL demo](https://abogartz.github.io/ktx2-bloodstream/bench/three_viewer.html) · [Minimal Three.js example](bench/simple.html)

[![GLTF demo: one original KTX2 vs 10-overlay alpha and opaque composites](bench/gltf_demo.png)](https://abogartz.github.io/ktx2-bloodstream/bench/gltf_demo.html)

KTX2 is a texture file format. BC3 is the compressed GPU format used for the output. Mip levels are smaller copies used at a distance.

`KTX2 Bloodstream` combines a base texture with one or more overlays and returns KTX2 bytes for upload. Add it to an HTML or WebGL project to create color, normal, and material maps without manually merging pixels.

## Use in HTML / WebGL

The default browser module is `bench/ktx2web.wasm`. [`bench/ktx2web.js`](bench/ktx2web.js) handles loading, allocation, and overlay packing. Keyed alpha caching lazily loads `bench/ktx2web_decoded.wasm`. The complete minimal Three.js scene is [`bench/simple.html`](bench/simple.html).

```js
import { createCompositor } from './ktx2web.js';

const composite = await createCompositor();
const bytes = await composite(baseBytes, [overlayBytes]);

const loader = new KTX2Loader();
loader.detectSupport(renderer);
const url = URL.createObjectURL(new Blob([bytes]));
const texture = await loader.loadAsync(url);
URL.revokeObjectURL(url);
```

`baseBytes` and `overlayBytes` are `Uint8Array` objects containing KTX2 files. The optional third argument enables alpha blending; with `alpha=true`, a fourth cache key reuses decoded inputs. The examples use Three.js 0.183.0, which handles the BC3/DXT5 output directly. The larger [`bench/three_viewer.html`](bench/three_viewer.html) demonstrates benchmarks and keyed normal maps.

### Run the examples locally

The hosted demo needs no local build. To rebuild the default browser module, install Blood and Emscripten, then run:

```sh
./build_web_wasm.sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/bench/simple.html` for the minimal scene, or `http://127.0.0.1:8000/bench/three_viewer.html` for the benchmark viewer.

## Native tools (optional)

Install the Blood compiler and put `blood` on `PATH` to build the command-line tools:

```sh
blood build ktx2copy.main -o ktx2copy
blood build png.main -o ktx2png

./ktx2copy testdata/test_uastc.ktx2 testdata/mip_overlay.ktx2 output/composite.ktx2
./ktx2png output/composite.ktx2 output/composite.png
```

This writes a 9-level BC3 KTX2 file and a PNG preview of its first mip level.

## Checks

```sh
blood test --engine native
blood check
blood lint
```

After building `ktx2copy` and `ktx2png`, run `python3 bench/visual_test.py` for the pixel-level visual checks.

### Alpha compositing A/B harness

If you are changing alpha compositing, you can use the Node harness to compare WASM builds without a browser. From the repository root, run:

```sh
node bench/alpha_bench.mjs --mode all --case demo-alpha --runs 15 --rounds 5 --out output/alpha_ab.jsonl
```

Use `--mode paired` to compare the original compositor in baseline and candidate WASM files, `--mode cache` to compare original and decoded-arena compositing in the candidate, or `--mode all` to run both. Pass `--candidate` and `--baseline` to select other WASM files. Use `--case bench-alpha` for the all-solid control or `--case demo-fast` for the non-alpha control.

The JSONL output includes per-round median, mean, minimum, and maximum timings, output SHA-256 hashes, cache arena bytes, and WASM memory bytes. The command also prints overall median timings. Hash mismatches stop the run. The default candidate is `bench/ktx2web_decoded.wasm`; the default baseline is `bench/ktx2web.wasm`.

## Limits

Inputs must have matching dimensions and mip counts. The fast/non-alpha path copies opaque BC3 blocks only; use `alpha=true` for source-over blending.
