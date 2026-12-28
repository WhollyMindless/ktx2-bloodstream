# Blood Infusion

You can use this project to composite UV-aligned KTX2 textures without decoding them to RGBA or re-encoding the result. The current pipeline transcodes the base and overlay images to BC3 GPU blocks, copies each opaque overlay block over the base, and writes a single-level BC3 KTX2 file. It does not blend soft alpha edges; overlays must be block-aligned and opaque where they replace the base.

The repository contains the Blood sources, a small C ABI for the Basis Universal transcoder, native command-line tools, PNG export, and a browser benchmark. Third-party source, compiled libraries, binaries, and generated benchmark outputs are not committed.

## Requirements

You need the Blood compiler, a C++17 compiler, and the Basis Universal source tree at `vendor/basis_universal`. The native build uses `clang` and `clang++` from `PATH`.

Use `blood` on `PATH`, or set `BLOOD` to the compiler executable. You need the KTX-Software `ktx` tool only to regenerate the large benchmark fixtures. Emscripten is needed for the browser module, and Playwright is needed to run that benchmark in Chromium.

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

The small fixtures under `testdata/` are included so the tests can run without generating the benchmark images.

## Command-line tools

Inspect a KTX2 header and level index:

```sh
./ktx2info testdata/test_uastc.ktx2
```

Composite two images and export the result as a PNG:

```sh
./ktx2copy testdata/test_uastc.ktx2 testdata/red_checker.ktx2 output/composite.ktx2
./ktx2png output/composite.ktx2 output/composite.png
```

`ktx2copy` accepts an optional final mip level. The output is BC3, so the input dimensions and block layout must match.

## Benchmark fixtures and native benchmark

Generate the 2048 by 2048 base image and 20 color overlays by passing the `ktx` executable to `mkcolors`:

```sh
./mkcolors /path/to/ktx
./ktx2bench 10
```

The generator writes temporary RGBA files under `output/fixtures/` and removes them after encoding. The benchmark writes its report and images under `output/`. These generated files are ignored by Git.

## Browser benchmark

Build the WebAssembly module and run the Playwright benchmark:

```sh
./build_web_wasm.sh
node bench/web_bench.mjs 5 10 15 20 --runs 10
```

The script starts a local HTTP server, so no manual web server is needed. If Playwright is installed outside this repository, set `PLAYWRIGHT_REQUIRE` to a `package.json` path from which Node can resolve it. Set `CHROME_PATH` to use a particular Chromium executable; otherwise Playwright uses its default browser.

For a different Emscripten installation, set `EMSCRIPTEN_LLVM` to its LLVM `bin` directory. The linker wrapper also accepts `EMSCRIPTEN_SYSROOT` for the wasm32 library directory, and `build_ktx2_wasm.sh` accepts `LLVM_AR`.

## Repository contents

- `src/` contains the KTX2 parser and writer, block compositor, transcoder interface, PNG codec, fixture generator, and benchmarks.
- `csrc/` contains the C ABI used by Blood.
- `build/` contains the WebAssembly linker wrapper.
- `bench/` contains the browser harness and native diagnostic programs.
- `testdata/` contains the small test fixtures; large generated benchmark fixtures are ignored.

Keep local names, email addresses, credentials, and private file metadata out of committed files. Use a repository-local, non-personal Git identity for local commits and review the staged diff before committing.
