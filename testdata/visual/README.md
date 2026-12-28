# Visual test fixtures

These 32×32 fixtures cover the current BC3 opaque-block compositor with block-aligned source images.

| Case | Base | Overlay | Known-good output |
| --- | --- | --- | --- |
| Albedo | `albedo_base.ktx2` | `albedo_overlay.ktx2` | `albedo_expected.png` |
| Normal | `normal_base.ktx2` | `normal_overlay.ktx2` | `normal_expected.png` |
| Metallic/roughness | `metallic_roughness_base.ktx2` | `metallic_roughness_overlay.ktx2` | `metallic_roughness_expected.png` |

The reference PNGs were generated independently from the BC3 blocks produced by KTX-Software transcoding. The visual test compares decoded pixels, not compressed PNG bytes, so PNG encoder differences do not cause false failures.

These fixtures exercise the default block-copy rules for all three roles. The viewer's normal-map path separately uses `keyOn=0x8080FF` and tolerance `8`; the fixtures do not define metallic/roughness channel processing. The viewer uses the full-size `normal_grid.ktx2` 2048×2048 5×4 ring-grid overlay with `../bench_base.ktx2`, and uses `../bench_base.ktx2` plus the 20 `../color_overlay_*.ktx2` files for albedo. Its metallic/roughness overlay is `metallic_roughness_grid.ktx2`, packed with ImageMagick: G is roughness (black to white), B is metalness (white to black), and R/A are white. Three.js reads G for `roughnessMap` and B for `metalnessMap`. Those full-size viewer inputs are not part of the 32×32 comparison suite.

Run the comparisons from the repository root after building the native tools:

```sh
python3 bench/visual_test.py
```
