"""
Gera os ícones PNG da extensão LimpaSites (16, 32, 48 e 128 px)
usando supersampling 4x.
"""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "assets" / "icons"
SIZES = (16, 32, 48, 128)


def _vertical_gradient(width: int, height: int, stops: list[tuple[float, tuple[int, int, int, int]]]) -> Image.Image:
    """Cria gradiente vertical suave via interpolação linear."""
    grad = Image.new("RGBA", (1, height))
    px = grad.load()
    for y in range(height):
        t = y / max(1, height - 1)
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if t0 <= t <= t1:
                local = (t - t0) / max(1e-6, t1 - t0)
                r = int(c0[0] + (c1[0] - c0[0]) * local)
                g = int(c0[1] + (c1[1] - c0[1]) * local)
                b = int(c0[2] + (c1[2] - c0[2]) * local)
                a = int(c0[3] + (c1[3] - c0[3]) * local)
                px[0, y] = (r, g, b, a)
                break
    return grad.resize((width, height), Image.Resampling.NEAREST)


def _radial_top_glow(size: int) -> Image.Image:
    """Brilho sutil no topo."""
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = glow.load()
    cx = size * 0.5
    cy = size * 0.08
    max_r = size * 0.68
    for y in range(size):
        dy = y - cy
        for x in range(size):
            dx = x - cx
            d = (dx * dx + dy * dy) ** 0.5
            if d < max_r:
                k = 1.0 - (d / max_r)
                alpha = int(56 * (k * k * k))
                if alpha > 0:
                    px[x, y] = (232, 240, 255, alpha)
    return glow


def _spark_polygon(cx: float, cy: float, outer: float, inner: float) -> list[tuple[float, float]]:
    """Polígono de estrela/faísca de 4 pontas nítida."""
    import math
    pts: list[tuple[float, float]] = []
    # 4 arcos quadráticos côncavos entre os 4 vértices cardeais
    cardinals = [
        (cx, cy - outer),
        (cx + outer, cy),
        (cx, cy + outer),
        (cx - outer, cy),
    ]
    ctrl_offset = inner * 0.72
    controls = [
        (cx + ctrl_offset, cy - ctrl_offset),
        (cx + ctrl_offset, cy + ctrl_offset),
        (cx - ctrl_offset, cy + ctrl_offset),
        (cx - ctrl_offset, cy - ctrl_offset),
    ]
    steps = 10
    for i in range(4):
        p0 = cardinals[i]
        pc = controls[i]
        p2 = cardinals[(i + 1) % 4]
        for j in range(steps):
            t = j / steps
            mt = 1.0 - t
            x = mt * mt * p0[0] + 2 * mt * t * pc[0] + t * t * p2[0]
            y = mt * mt * p0[1] + 2 * mt * t * pc[1] + t * t * p2[1]
            pts.append((x, y))
    return pts


def create_icon(size: int) -> Image.Image:
    scale = 4 if size <= 64 else 3
    s = size * scale

    canvas = Image.new("RGBA", (s, s), (0, 0, 0, 0))

    margin = int(s * (0.047 if size >= 32 else 0.03))
    radius = int(s * 0.22)
    box = [margin, margin, s - margin - 1, s - margin - 1]

    # Máscara do squircle
    mask = Image.new("L", (s, s), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(box, radius=radius, fill=255)

    # Fundo escuro
    bg = _vertical_gradient(
        s,
        s,
        [
            (0.0, (32, 37, 48, 255)),
            (0.52, (17, 20, 26, 255)),
            (1.0, (9, 11, 15, 255)),
        ],
    )
    canvas.paste(bg, (0, 0), mask)

    # Brilho especular superior
    glow = _radial_top_glow(s)
    clipped_glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    clipped_glow.paste(glow, (0, 0), mask)
    canvas = Image.alpha_composite(canvas, clipped_glow)

    # Contorno sutil na borda
    rim_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    rim_draw = ImageDraw.Draw(rim_layer)
    stroke_w = max(2, int(s * 0.015))
    rim_draw.rounded_rectangle(box, radius=radius, outline=(255, 255, 255, 68), width=stroke_w)
    rim_grad = _vertical_gradient(
        s,
        s,
        [
            (0.0, (255, 255, 255, 255)),
            (0.32, (255, 255, 255, 110)),
            (1.0, (255, 255, 255, 52)),
        ],
    )
    rim_alpha = rim_layer.getchannel("A")
    combined_alpha = Image.eval(rim_alpha, lambda a: a)
    rim_colored = Image.new("RGBA", (s, s), (255, 255, 255, 0))
    rim_colored.paste(rim_grad, (0, 0), combined_alpha)
    canvas = Image.alpha_composite(canvas, rim_colored)

    # Glifo minimalista: 3 camadas empilhadas sendo limpas + faísca superior direita
    glyph = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glyph)

    cx = s * 0.50
    half_w = s * (0.285 if size >= 32 else 0.31)
    diamond_h = s * (0.145 if size >= 32 else 0.16)
    band_thick = s * (0.068 if size >= 32 else 0.082)

    def draw_chevron_layer(y_center: float, alpha: int) -> None:
        pts = [
            (cx - half_w, y_center - diamond_h * 0.12),
            (cx, y_center + diamond_h * 0.88),
            (cx + half_w, y_center - diamond_h * 0.12),
            (cx + half_w * 0.78, y_center - diamond_h * 0.12 - band_thick),
            (cx, y_center + diamond_h * 0.88 - band_thick * 1.18),
            (cx - half_w * 0.78, y_center - diamond_h * 0.12 - band_thick),
        ]
        gd.polygon(pts, fill=(224, 232, 245, alpha))

    if size >= 32:
        draw_chevron_layer(s * 0.655, 108)
        draw_chevron_layer(s * 0.525, 170)
    else:
        draw_chevron_layer(s * 0.615, 165)

    # Camada superior sólida branca (alta nitidez)
    top_cy = s * (0.375 if size >= 32 else 0.40)
    top_diamond = [
        (cx, top_cy - diamond_h),
        (cx + half_w, top_cy),
        (cx, top_cy + diamond_h),
        (cx - half_w, top_cy),
    ]
    gd.polygon(top_diamond, fill=(255, 255, 255, 255))

    # Faísca de limpeza no canto superior direito
    spark_cx = s * 0.755
    spark_cy = s * 0.235
    spark_outer = s * (0.095 if size >= 32 else 0.11)
    spark_inner = spark_outer * 0.22
    gd.polygon(_spark_polygon(spark_cx, spark_cy, spark_outer, spark_inner), fill=(255, 255, 255, 255))

    canvas = Image.alpha_composite(canvas, glyph)

    # Downsample suave LANCZOS
    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        icon = create_icon(size)
        path = OUT_DIR / f"icon{size}.png"
        icon.save(path, format="PNG", optimize=True)
        print(f"Gerado: {path.relative_to(ROOT)} ({size}x{size})")


if __name__ == "__main__":
    main()
