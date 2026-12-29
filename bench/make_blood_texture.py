import math
import random
import struct
import zlib
from pathlib import Path

SIZE = 1024
SEED = 0xB100D
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "testdata" / "dining_table" / "textures" / "blood_splotches_1k.png"


def chunk(kind, payload):
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)


def write_png(path, pixels):
    raw = bytearray()
    stride = SIZE * 4
    for y in range(SIZE):
        raw.append(0)
        raw.extend(pixels[y * stride:(y + 1) * stride])
    header = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


def over(pixels, at, red, green, blue, alpha):
    if alpha <= 0:
        return
    old_alpha = pixels[at + 3] / 255.0
    new_alpha = alpha / 255.0
    result_alpha = new_alpha + old_alpha * (1.0 - new_alpha)
    if result_alpha <= 0:
        return
    for offset, value in enumerate((red, green, blue)):
        old = pixels[at + offset] / 255.0
        pixels[at + offset] = round(255 * (value / 255.0 * new_alpha + old * old_alpha * (1.0 - new_alpha)) / result_alpha)
    pixels[at + 3] = round(255 * result_alpha)


def main():
    rng = random.Random(SEED)
    pixels = bytearray(SIZE * SIZE * 4)
    palette = [(112, 3, 10), (145, 9, 16), (82, 2, 7), (132, 17, 22), (98, 6, 12)]
    blobs = []
    for _ in range(22):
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
                over(pixels, at, max(0, min(255, red + variation)), max(0, green), max(0, min(255, blue + variation // 2)), alpha)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    write_png(OUT, pixels)
    colored = sum(1 for i in range(3, len(pixels), 4) if pixels[i])
    red_dominant = sum(1 for i in range(0, len(pixels), 4) if pixels[i + 3] and pixels[i] > pixels[i + 1] and pixels[i] > pixels[i + 2])
    print(f"wrote {OUT} ({colored} colored pixels, {red_dominant} red-dominant)")


if __name__ == "__main__":
    main()
