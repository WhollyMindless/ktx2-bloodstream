# ktx2-bloodstream

`ktx2-bloodstream` is a Blood-language tool for fast runtime compositing of dozens of KTX2 textures. It transcodes base and overlay images to BC3 GPU blocks, merges opaque overlay blocks, and writes a BC3 KTX2 file containing every input mip level (progressively smaller images) without decoding to RGBA or re-encoding the result. It does not blend soft alpha edges; overlays must be block-aligned and opaque where they replace the base.

Keywords: KTX2, BC3, texture compositing, Blood, WebAssembly, GPU.

The repository contains the Blood sources, a small C ABI for the Basis Universal transcoder, native command-line tools, PNG export, and a browser benchmark. Third-party source, compiled libraries, and generated benchmark outputs are ignored by default; the fixed WASM and texture inputs required by the Pages viewer are explicitly unignored for a future deployment commit.

## Requirements

You need the Blood compiler, a C++17 compiler, and the Basis Universal source tree at `vendor/basis_universal`. The native build uses `clang` and `clang++` from `PATH`.

Use `blood` on `PATH`, or set `BLOOD` to the compiler executable. You need the KTX-Software `ktx` tool only to regenerate the large benchmark fixtures. Emscripten is needed for the browser module, and Playwright is needed to run that benchmark in Chromium. Python 3 is needed only for the visual regression runner; it uses the standard library.

## Build and test

From the repository root, build the native transcoder library and the command-line tools:

```sh
./build_ktx2_lib.sh
blood build ktx2copy.main -o ktx2copy
blood build ktx2info.main -o ktx2info
blood build png.main -o ktx2png
blood build ktx2bench.main -o ktx2bench
blood build mkcolors.main -o mkcolors
```

Run the test, lint, and compiler checks with:

```sh
blood test
blood lint
blood check
```

The small fixtures under `testdata/` are included so the tests can run without generating the benchmark images. The 9-level `test_uastc.ktx2` and `mip_overlay.ktx2` fixtures exercise full-chain composition; the overlay differs at level 0 and matches the base at the smaller levels.

## Visual regression tests

After building `ktx2copy` and `ktx2png`, run:

```sh
python3 bench/visual_test.py
```

The suite composites 32×32 albedo, normal, and metallic/roughness fixtures and compares decoded RGBA pixels with the known-good PNGs in `testdata/visual/`. It checks every pixel, reports the first mismatch, and exits nonzero on failure. Actual outputs are written to `output/visual/`.

These cases verify the default BC3 opaque-block copy behavior for all three texture roles. The viewer separately enables the explicit purple key for normal maps; metallic/roughness keeps the default behavior.

## Command-line tools

Inspect a KTX2 header and level index:

```sh
./ktx2info testdata/test_uastc.ktx2
```

Composite two images and export the level-0 result as a PNG:

```sh
./ktx2copy testdata/test_uastc.ktx2 testdata/mip_overlay.ktx2 output/composite.ktx2
./ktx2png output/composite.ktx2 output/composite.png
```

By default, `ktx2copy` composites every mip level and writes the complete chain. Pass `all` explicitly when adding `keyOn`, or pass a numeric level to composite and write only that level. For example, `./ktx2copy base.ktx2 overlay.ktx2 output/normal.ktx2 all 0x8080FF 8` fills blank normal-map gaps with the key color across the chain, while `... 0 0x8080FF 8` processes only level 0. Full-chain composition requires matching dimensions and level counts; a numeric level requires that level in both inputs. The output is BC3, so block layouts must also match. `ktx2png` exports level 0 by default; pass a level number as its third argument to export a smaller mip.

## Benchmark fixtures and native benchmark

Generate the 2048 by 2048 base image and 20 color overlays by passing the `ktx` executable to `mkcolors`:

```sh
./mkcolors /path/to/ktx
./ktx2bench 10
```

The generator writes temporary RGBA files under `output/fixtures/` and removes them after encoding. The benchmark composites every input level, writes multi-level KTX2 files and a level-0 PNG preview under `output/`, and reports accumulated transcode and copy timings across the chain. These generated files are ignored by Git.

## Browser benchmark

Build the WebAssembly module and run the Playwright benchmark:

```sh
./build_web_wasm.sh
node bench/web_bench.mjs 5 10 15 20 --runs 10
```

The script starts a local HTTP server, so no manual web server is needed. If Playwright is installed outside this repository, set `PLAYWRIGHT_REQUIRE` to a `package.json` path from which Node can resolve it. Set `CHROME_PATH` to use a particular Chromium executable; otherwise Playwright uses its default browser.

For a different Emscripten installation, set `EMSCRIPTEN_LLVM` to its LLVM `bin` directory. The linker wrapper also accepts `EMSCRIPTEN_SYSROOT` for the wasm32 library directory, and `build_ktx2_wasm.sh` accepts `LLVM_AR`.

## WASM + Three.js viewer

Build the WebAssembly module and serve the repository root:

```sh
./build_web_wasm.sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/bench/three_viewer.html`. The page loads `bench/ktx2web.wasm` and calls `ktx2web_composite` for the albedo and metallic/roughness map pairs. Albedo uses `testdata/bench_base.ktx2` with all 20 `testdata/color_overlay_*.ktx2` overlays, producing the full color gradient. For the normal map, the page uses `ktx2web_composite_keyed` with `keyOn=0x8080FF` and tolerance `8`, combining the same base with the 2048×2048 `testdata/visual/normal_grid.ktx2` 5×4 ring-grid overlay; blank gaps become the normal-map purple. The metallic/roughness map uses the full-size 5×4 `testdata/visual/metallic_roughness_grid.ktx2` overlay, packed with ImageMagick: green is roughness (black at top-left to white at bottom-right), blue is metalness (white at top-left to black at bottom-right), and red/alpha are white. Three.js uses that same WASM-produced texture for `roughnessMap` (G) and `metalnessMap` (B). The left column decodes the level-0 BC3 payloads into flat canvases so you can inspect them without the cube lighting; the WASM output retains the complete input mip chain. The page applies those WASM-produced textures to a PBR cube with `KTX2Loader`, using `normalScale` set to `3` to make the ridges easy to see; it does not load precomposited output files. It also measures WASM merge latency for the three maps and for 5, 10, 15, and 20-overlay combinations. The pinned Three.js loader labels BC3 as DXT3, so the viewer corrects that to DXT5 before upload. Lighting uses a PMREM-filtered Venice Sunset HDR environment map and a material `envMapIntensity` of `2`, plus directional key, rim, and fill lights so reflections and specular changes remain visible as the cube rotates. The HDR and Three.js modules are loaded from jsDelivr, so the first view needs internet access.

## GitHub Pages demo

The fixed-input demo is [abogartz.github.io/ktx2-bloodstream/bench/three_viewer.html](https://abogartz.github.io/ktx2-bloodstream/bench/three_viewer.html). In GitHub, **Settings → Pages → Build and deployment → Source** is set to **GitHub Actions**. The workflow in `.github/workflows/pages.yml` packages the viewer, WASM module, and fixed benchmark inputs; it does not rebuild or precomposite the textures. Mobile browsers use one timed run plus one warm-up per merge; desktop browsers use five timed runs plus one warm-up. The cube renders before the remaining combo benchmarks, and the 20-overlay combo reuses the albedo measurement. The initial fixed-input download is still about 93 MB.

## Repository contents

- `src/` contains the KTX2 parser and writer, block compositor, transcoder interface, PNG codec, fixture generator, and benchmarks.
- `csrc/` contains the C ABI used by Blood.
- `build/` contains the WebAssembly linker wrapper.
- `bench/` contains the browser harness, visual regression runner, and native diagnostic programs.
- `testdata/` contains the small test fixtures, known-good visual references, and fixed inputs used by the Pages viewer; other generated benchmark fixtures are ignored.

Keep local names, email addresses, credentials, and private file metadata out of committed files. Use a repository-local, non-personal Git identity for local commits and review the staged diff before committing.
