import math
import random
import subprocess
from pathlib import Path

from make_blood_texture import SIZE, over, write_png

ROOT = Path(__file__).resolve().parents[1]
TEXTURES = ROOT / "testdata" / "dining_table" / "textures"
MASK = ROOT / "output" / "cloth_mask_gray.png"


def make_overlay(name, seed, palette, blob_count):
    rng = random.Random(seed)
    pixels = bytearray(SIZE * SIZE * 4)
    blobs = []
    for _ in range(blob_count):
        blobs.append({
            "x": rng.uniform(40, SIZE - 40),
            "y": rng.uniform(40, SIZE - 40),
            "rx": rng.uniform(24, 82),
            "ry": rng.uniform(20, 72),
            "phase": rng.uniform(0, math.tau),
            "color": rng.choice(palette),
            "alpha": 255,
        })
    for blob in list(blobs):
        for _ in range(rng.randint(2, 6)):
            angle = rng.uniform(0, math.tau)
            distance = rng.uniform(0.8, 1.5)
            blobs.append({
                "x": blob["x"] + math.cos(angle) * blob["rx"] * distance,
                "y": blob["y"] + math.sin(angle) * blob["ry"] * distance,
                "rx": rng.uniform(3, 14),
                "ry": rng.uniform(3, 14),
                "phase": rng.uniform(0, math.tau),
                "color": blob["color"],
                "alpha": rng.randint(180, 245),
            })

    for blob in blobs:
        rx = blob["rx"]
        ry = blob["ry"]
        reach = max(rx, ry) * 1.35 + 8
        x0 = max(0, int(blob["x"] - reach))
        x1 = min(SIZE - 1, int(blob["x"] + reach))
        y0 = max(0, int(blob["y"] - reach))
        y1 = min(SIZE - 1, int(blob["y"] + reach))
        red, green, blue = blob["color"]
        phase = blob["phase"]
        for y in range(y0, y1 + 1):
            dy = (y - blob["y"]) / ry
            for x in range(x0, x1 + 1):
                dx = (x - blob["x"]) / rx
                theta = math.atan2(dy, dx)
                wobble = 1.0 + 0.16 * math.sin(3 * theta + phase) + 0.09 * math.sin(7 * theta + phase * 1.7) + 0.04 * math.sin(11 * theta - phase)
                distance = math.sqrt(dx * dx + dy * dy) / max(0.65, wobble)
                if distance >= 1.0:
                    continue
                edge = min(1.0, (1.0 - distance) * max(rx, ry) / 7.0)
                alpha = round(blob["alpha"] * edge)
                variation = int(10 * math.sin(x * 0.11 + y * 0.07 + phase))
                at = (y * SIZE + x) * 4
                over(pixels, at, max(0, min(255, red + variation)), max(0, min(255, green + variation // 2)), max(0, min(255, blue + variation // 2)), alpha)

    mask = subprocess.check_output(["magick", str(MASK), "-depth", "8", "gray:-"])
    for i in range(SIZE * SIZE):
        at = i * 4
        pixels[at + 3] = round(pixels[at + 3] * mask[i] / 255)
    path = TEXTURES / f"{name}.png"
    write_png(path, pixels)
    colored = sum(1 for i in range(3, len(pixels), 4) if pixels[i])
    dominant = sum(1 for i in range(0, len(pixels), 4) if pixels[i + 3] and ((pixels[i] > pixels[i + 1] and pixels[i] > pixels[i + 2]) or (pixels[i + 1] > pixels[i] and pixels[i + 1] > pixels[i + 2])))
    print(f"wrote {path} ({colored} colored pixels, {dominant} dominant-color pixels)")


def main():
    blood_palettes = [
        [(112, 3, 10), (145, 9, 16), (82, 2, 7), (132, 17, 22), (98, 6, 12)],
        [(130, 5, 14), (165, 18, 25), (95, 4, 10), (120, 25, 30), (110, 10, 18)],
        [(105, 2, 8), (150, 12, 18), (75, 3, 6), (140, 20, 24), (100, 8, 14)],
        [(125, 8, 16), (160, 20, 28), (90, 5, 10), (115, 15, 22), (135, 5, 12)],
        [(100, 4, 12), (145, 15, 22), (80, 2, 8), (130, 22, 28), (110, 12, 20)],
    ]
    slime_palettes = [
        [(20, 120, 45), (35, 155, 65), (10, 90, 35), (60, 175, 80), (25, 135, 55)],
        [(35, 145, 55), (55, 180, 75), (15, 105, 40), (75, 195, 90), (30, 130, 50)],
        [(15, 110, 40), (30, 165, 60), (45, 190, 80), (20, 125, 45), (65, 175, 85)],
        [(25, 135, 50), (45, 170, 70), (10, 95, 35), (70, 190, 85), (35, 150, 60)],
    ]
    for index, palette in enumerate(blood_palettes, start=2):
        make_overlay(f"blood_cloth_{index:02d}_1k", 0xB100D + index * 977, palette, 18 + index)
    for index, palette in enumerate(slime_palettes, start=1):
        make_overlay(f"slime_cloth_{index:02d}_1k", 0x51A3 + index * 1237, palette, 16 + index)


if __name__ == "__main__":
    main()
