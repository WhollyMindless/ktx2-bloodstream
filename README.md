# KTX2 Bloodstream

Combine an infinite number of KTX2 files into a single combined texture. It's freakishly fast!

| Platform | 5 overlays | 10 overlays | 15 overlays | 20 overlays |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 8.32 ms | 15.06 ms | 23.04 ms | 29.18 ms |
| Android | — | — | — | 50 ms |

KTX2 is a texture file format. BC3 is the compressed GPU format used for the output. Mip levels are smaller copies used at a distance.

`KTX2 Bloodstream` combines a base texture with one or more overlays and returns a new KTX2 texture, masking off of transparencies or key color (as with normal maps). Add it to an HTML or WebGL project to create color, normal, and material maps without manually merging pixels.

![A base texture, an overlay, and their combined result](bench/demo.png)

[Try the live demo](https://abogartz.github.io/ktx2-bloodstream/bench/three_viewer.html) to see the result on a rotating 3D cube.

## Use in HTML / WebGL

The browser module is `bench/ktx2web.wasm`. It exports `ktx2web_composite` and `ktx2web_composite_keyed`, which return a new KTX2 texture.

1. Serve the WASM module and your KTX2 inputs from your site.
2. Load the module and call the compositor with your base and overlay bytes.
3. Pass the returned bytes to your WebGL texture loader.

The complete Three.js example is [`bench/three_viewer.html`](bench/three_viewer.html). The smaller HTML API example is [`bench/web_bench.html`](bench/web_bench.html). Both handle WASM memory and overlay packing.

After your Three.js renderer is set up, the final step is:

```js
const loader = new KTX2Loader();
loader.detectSupport(renderer);

const url = URL.createObjectURL(
  new Blob([compositeBytes], { type: 'application/octet-stream' })
);
const texture = await loader.loadAsync(url);
```

`compositeBytes` is the KTX2 data returned by the compositor. The complete viewer also includes the Three.js BC3/DXT5 format correction needed for these outputs.

### Run the examples locally

The hosted demo needs no local build. To rebuild the browser module, install Blood and Emscripten, then run:

```sh
./build_web_wasm.sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/bench/three_viewer.html`.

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

## Limits

By default, the compositor does not blend soft alpha edges. Inputs must have matching dimensions and mip counts, and overlays must be block-aligned and opaque where they replace the base.
