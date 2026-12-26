"""Generate crisp anti-aliased PNG icons (16, 32, 48, 128) for TagPulse Chrome Extension."""

from pathlib import Path
from PIL import Image, ImageDraw


def render_icon(size: int) -> Image.Image:
    # Render at 4x supersampling for sharp anti-aliased edges
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded square badge with rich indigo-to-teal accent feel
    pad = int(s * 0.06)
    radius = int(s * 0.24)
    draw.rounded_rectangle(
        [pad, pad, s - pad, s - pad],
        radius=radius,
        fill=(15, 23, 42, 255),  # Deep slate navy #0f172a
    )

    # Subtle top-left glow border
    border_w = max(2, int(s * 0.04))
    draw.rounded_rectangle(
        [pad, pad, s - pad, s - pad],
        radius=radius,
        outline=(99, 102, 241, 255),  # Indigo #6366f1
        width=border_w,
    )

    # Pulse heartbeat line across the badge in vibrant emerald #10b981
    stroke_w = max(3, int(s * 0.095))
    points = [
        (int(s * 0.17), int(s * 0.56)),
        (int(s * 0.33), int(s * 0.56)),
        (int(s * 0.43), int(s * 0.27)),
        (int(s * 0.56), int(s * 0.74)),
        (int(s * 0.67), int(s * 0.45)),
        (int(s * 0.74), int(s * 0.56)),
        (int(s * 0.84), int(s * 0.56)),
    ]
    draw.line(points, fill=(16, 185, 129, 255), width=stroke_w, joint="curve")

    # Accent status dot in upper-right corner (cyan/sky #38bdf8)
    dot_r = max(2, int(s * 0.08))
    dot_cx, dot_cy = int(s * 0.76), int(s * 0.26)
    draw.ellipse(
        [dot_cx - dot_r, dot_cy - dot_r, dot_cx + dot_r, dot_cy + dot_r],
        fill=(56, 189, 248, 255),
    )

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "extension" / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        icon = render_icon(size)
        icon.save(out_dir / f"icon{size}.png", format="PNG")
        print(f"Generated {out_dir / f'icon{size}.png'} ({size}x{size})")


if __name__ == "__main__":
    main()
