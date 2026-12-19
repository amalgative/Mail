#!/usr/bin/env python3
"""Generate packaging/icon.png, packaging/icon.ico, and packaging/icon.icns
from the exact Amalgative Mail Compact Orange (60u, #F97316) geometry.

Pure Python stdlib (zero external image dependencies).
"""
import math
import struct
import zlib
from pathlib import Path

SS = 4  # 4x4 supersampling per axis for crisp anti-aliased edges

ORANGE = (0xF9, 0x73, 0x16, 255)
WHITE = (255, 255, 255, 255)
BLACK = (0, 0, 0, 255)
TRANSPARENT = (0, 0, 0, 0)

# Exact polygons in the 0..100 viewBox (Compact 60u: flipped Amalgative A + white A).
ORANGE_POLY = [
    (20.0, 76.5),
    (20.0, 23.5),
    (54.0, 61.04),
    (46.0, 70.09),
    (32.0, 54.6),
    (32.0, 76.5),
]
WHITE_POLY = [
    (32.0, 76.5),
    (80.0, 23.5),
    (80.0, 76.5),
    (68.0, 76.5),
    (68.0, 54.6),
    (48.2, 76.5),
]


def in_rounded_rect(x: float, y: float, r: float = 22.0) -> bool:
    if x < 0.0 or x > 100.0 or y < 0.0 or y > 100.0:
        return False
    cx = min(max(x, r), 100.0 - r)
    cy = min(max(y, r), 100.0 - r)
    dx = x - cx
    dy = y - cy
    return dx * dx + dy * dy <= r * r


def in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def render_rgba(size: int) -> bytes:
    scale = 100.0 / size
    step = scale / SS
    offset = step * 0.5
    inv_samples = 1.0 / (SS * SS)
    out = bytearray(size * size * 4)

    for py in range(size):
        y0 = py * scale
        row_off = py * size * 4
        for px in range(size):
            x0 = px * scale
            # Fast-path corners strictly outside rounded rect
            if (x0 + scale < 22.0 or x0 > 78.0) and (y0 + scale < 22.0 or y0 > 78.0):
                if (
                    not in_rounded_rect(x0, y0)
                    and not in_rounded_rect(x0 + scale, y0)
                    and not in_rounded_rect(x0, y0 + scale)
                    and not in_rounded_rect(x0 + scale, y0 + scale)
                ):
                    continue
            r_sum = g_sum = b_sum = a_sum = 0.0
            for sy in range(SS):
                yy = y0 + sy * step + offset
                for sx in range(SS):
                    xx = x0 + sx * step + offset
                    if not in_rounded_rect(xx, yy):
                        continue
                    if in_poly(xx, yy, WHITE_POLY):
                        cr, cg, cb, ca = WHITE
                    elif in_poly(xx, yy, ORANGE_POLY):
                        cr, cg, cb, ca = ORANGE
                    else:
                        cr, cg, cb, ca = BLACK
                    r_sum += cr
                    g_sum += cg
                    b_sum += cb
                    a_sum += ca
            a = a_sum * inv_samples
            if a > 0.0:
                idx = row_off + px * 4
                # Un-premultiply RGB by alpha for clean straight RGBA PNG
                inv_a = 1.0 / (a_sum / 255.0)
                out[idx] = min(255, int(round(r_sum * inv_a)))
                out[idx + 1] = min(255, int(round(g_sum * inv_a)))
                out[idx + 2] = min(255, int(round(b_sum * inv_a)))
                out[idx + 3] = min(255, int(round(a)))
    return bytes(out)


def downsample(src: bytes, src_size: int, dst_size: int) -> bytes:
    if src_size == dst_size:
        return src
    out = bytearray(dst_size * dst_size * 4)
    ratio = src_size / dst_size
    for dy in range(dst_size):
        sy0 = int(math.floor(dy * ratio))
        sy1 = min(src_size, int(math.ceil((dy + 1) * ratio)))
        for dx in range(dst_size):
            sx0 = int(math.floor(dx * ratio))
            sx1 = min(src_size, int(math.ceil((dx + 1) * ratio)))
            rs = gs = bs = asum = 0.0
            cnt = 0
            for sy in range(sy0, sy1):
                for sx in range(sx0, sx1):
                    si = (sy * src_size + sx) * 4
                    a = src[si + 3] / 255.0
                    rs += src[si] * a
                    gs += src[si + 1] * a
                    bs += src[si + 2] * a
                    asum += a
                    cnt += 1
            if asum > 0.0:
                di = (dy * dst_size + dx) * 4
                out[di] = min(255, int(round(rs / asum)))
                out[di + 1] = min(255, int(round(gs / asum)))
                out[di + 2] = min(255, int(round(bs / asum)))
                out[di + 3] = min(255, int(round((asum / cnt) * 255.0)))
    return bytes(out)


def png_chunk(kind: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(kind + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


def encode_png(size: int, rgba: bytes) -> bytes:
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter type None
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")


def encode_ico(frames: list[tuple[int, bytes]]) -> bytes:
    # ICO header: reserved=0, type=1 (icon), count=len(frames)
    header = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries = bytearray()
    payload = bytearray()
    for size, png_data in frames:
        dim = 0 if size >= 256 else size
        entries.extend(
            struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png_data), offset)
        )
        payload.extend(png_data)
        offset += len(png_data)
    return header + bytes(entries) + bytes(payload)


def encode_icns(chunks: list[tuple[bytes, bytes]]) -> bytes:
    body = bytearray()
    for ostype, png_data in chunks:
        body.extend(ostype)
        body.extend(struct.pack(">I", len(png_data) + 8))
        body.extend(png_data)
    total = 8 + len(body)
    return b"icns" + struct.pack(">I", total) + bytes(body)


def main() -> None:
    out_dir = Path(__file__).resolve().parent
    rgba_512 = render_rgba(512)
    png_512 = encode_png(512, rgba_512)
    png_256 = encode_png(256, downsample(rgba_512, 512, 256))
    png_128 = encode_png(128, downsample(rgba_512, 512, 128))
    png_64 = encode_png(64, downsample(rgba_512, 512, 64))
    png_48 = encode_png(48, downsample(rgba_512, 512, 48))
    png_32 = encode_png(32, downsample(rgba_512, 512, 32))
    png_16 = encode_png(16, downsample(rgba_512, 512, 16))

    (out_dir / "icon.png").write_bytes(png_512)
    (out_dir / "icon.ico").write_bytes(
        encode_ico(
            [
                (256, png_256),
                (64, png_64),
                (48, png_48),
                (32, png_32),
                (16, png_16),
            ]
        )
    )
    (out_dir / "icon.icns").write_bytes(
        encode_icns(
            [
                (b"ic09", png_512),
                (b"ic08", png_256),
                (b"ic07", png_128),
            ]
        )
    )
    print(
        f"Generated icon.png ({len(png_512)} B), "
        f"icon.ico ({(out_dir / 'icon.ico').stat().st_size} B), "
        f"icon.icns ({(out_dir / 'icon.icns').stat().st_size} B)"
    )


if __name__ == "__main__":
    main()
