# Visual test fixtures

These 32×32 fixtures cover the current BC3 opaque-block compositor with block-aligned source images.

| Case | Base | Overlay | Known-good output |
| --- | --- | --- | --- |
| Albedo | `albedo_base.ktx2` | `albedo_overlay.ktx2` | `albedo_expected.png` |
| Normal | `normal_base.ktx2` | `normal_overlay.ktx2` | `normal_expected.png` |
| Metallic/roughness | `metallic_roughness_base.ktx2` | `metallic_roughness_overlay.ktx2` | `metallic_roughness_expected.png` |

The reference PNGs were generated independently from the BC3 blocks produced by KTX-Software transcoding. The visual test compares decoded pixels, not compressed PNG bytes, so PNG encoder differences do not cause false failures.

Normal and metallic/roughness inputs use the same block-copy rules as albedo. The fixtures do not define special purple-keyed normal blending or metallic/roughness channel processing.

Run the comparisons from the repository root after building the native tools:

```sh
python3 bench/visual_test.py
```
