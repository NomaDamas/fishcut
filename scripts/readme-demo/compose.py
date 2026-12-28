# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""찍은 프레임을 편집 계획대로 잘라 한 영상으로 만든다. 쓰는 법: uv run compose.py <계획.json> <결과.mp4>

계획은 plan.py가 쓴다. 카메라 값은 찍은 창의 CSS 픽셀이고 시각은 회차 시작부터 잰 초다. 커서, 누른 키, 문구, 시계는 여기서 그린다.
장면마다 프로세스 하나로 그린 뒤 이어 붙인다.
"""
import bisect
import json
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import cache

from PIL import Image, ImageDraw, ImageFont

WHITE = (255, 255, 255, 255)
CURSOR = [(4, 3), (4, 25), (9.4, 20.2), (13, 28.6), (16.8, 27), (13.2, 18.8), (20.4, 18.4)]


class Take:
    """한 회차의 프레임과 커서. 시각은 회차 시작부터 잰 초다."""

    def __init__(self, folder: str):
        with open(f"{folder}/take.json", encoding="utf-8") as file:
            data = json.load(file)
        self.files = [f"{folder}/{frame['name']}" for frame in data["frames"]]
        self.shown = [frame["t"] - data["t0"] for frame in data["frames"]]
        self.pointer = [event for event in data["events"] if event["type"] in ("move", "down", "up")]
        self.moved = [event["t"] - data["t0"] for event in self.pointer]
        self.last = (-1, None)

    def picture(self, t: float) -> Image.Image:
        """그 시각에 보이던 화면."""
        i = max(0, bisect.bisect_right(self.shown, t) - 1)
        if self.last[0] != i:
            self.last = (i, Image.open(self.files[i]).convert("RGB"))
        return self.last[1]

    def cursor(self, t: float) -> tuple[float, float, bool]:
        """그 시각의 커서 자리와, 단추를 누르고 있는지."""
        i = max(0, bisect.bisect_right(self.moved, t) - 1)
        presses = (event["type"] for event in reversed(self.pointer[: i + 1]) if event["type"] != "move")
        return self.pointer[i]["x"], self.pointer[i]["y"], next(presses, "up") == "down"


class Stage:
    """README용 바깥 판. 둥근 테두리 안에 화면을 놓고 그 아래에 문구와 시계를 적는다."""

    def __init__(self, plan: dict):
        style = plan["stage"]
        size = width, height = plan["size"]
        self.pad, self.foot, self.size = style["pad"], style["foot"], style["size"]
        self.text, self.dim = tuple(style["text"]), tuple(style["dim"])
        self.bold = ImageFont.truetype(plan["font_bold"], self.size)
        self.regular = ImageFont.truetype(plan["font"], self.size)
        self.mask = rounded_box(size, style["radius"], 4, 0, "L", fill=255)
        self.edge = rounded_box(size, style["radius"], 4, 1, outline=(*style["line"], 255), width=6)
        self.board = Image.new("RGB", (width + 2 * self.pad, height + self.pad + self.foot), tuple(style["bg"]))

    def line(self, caption: str, clock: str) -> tuple[Image.Image, float]:
        """문구 한 줄과 그 폭. 시계의 숫자는 모두 같은 폭에 놓아 흔들리지 않는다."""
        left, _, right, bottom = self.bold.getbbox(caption)
        digit = max(self.bold.getlength(c) for c in "0123456789")
        gap = self.size * 0.62
        end = right + int(gap + digit * (len(clock) - 0.55)) if clock else right
        image = Image.new("RGBA", (end + 4, bottom + 12))
        draw = ImageDraw.Draw(image)
        draw.text((0, 0), caption, font=self.bold, fill=self.text)
        x = right + gap
        for c in clock:
            step = digit if c.isdigit() else digit * 0.45
            draw.text((x + (step - self.regular.getlength(c)) / 2, 0), c, font=self.regular, fill=self.dim)
            x += step
        return image, end - left

    def put(self, frame: Image.Image, caption: str, clock: str, opacity: float) -> Image.Image:
        board = self.board.copy()
        board.paste(frame, (self.pad, self.pad), self.mask)
        paste(board, self.edge, self.pad, self.pad)
        line, width = self.line(caption, clock)
        top = self.pad + frame.height + (self.foot - sum(self.bold.getmetrics())) / 2
        paste(board, line, (board.width - width) / 2, top, opacity)
        return board


def ease(k: float) -> float:
    """느리게 시작하고 느리게 멈춘다."""
    return 4 * k**3 if k < 0.5 else 1 - (-2 * k + 2) ** 3 / 2


def value_at(keys: list, k: float, curve=lambda part: part) -> list:
    """장면의 k(0에서 1) 자리의 값. keys는 [자리, 값...]의 목록이고 두 자리 사이를 curve로 잇는다."""
    a, b = next(((a, b) for a, b in zip(keys, keys[1:]) if k <= b[0]), keys[-2:])
    part = curve(min(1, max(0, (k - a[0]) / (b[0] - a[0]))))
    return [p + (q - p) * part for p, q in zip(a[1:], b[1:])]


def rounded_box(size: tuple, radius: float, scale: int, inset: int, mode: str = "RGBA", **style) -> Image.Image:
    """모서리가 둥근 상자. scale배로 그린 뒤 줄여 가장자리를 매끄럽게 한다."""
    width, height = size[0] * scale, size[1] * scale
    image = Image.new(mode, (width, height))
    corners = [inset, inset, width - inset - 1, height - inset - 1]
    ImageDraw.Draw(image).rounded_rectangle(corners, int(radius * scale), **style)
    return image.resize(size, Image.LANCZOS)


@cache
def cursor_image(size: float) -> Image.Image:
    """흰 테두리가 있는 검은 화살표. 끝은 (4, 3) * size에 있다."""
    image = Image.new("RGBA", (28 * 8, 36 * 8))
    draw = ImageDraw.Draw(image)
    shape = [(x * 8, y * 8) for x, y in CURSOR]
    draw.line(shape + shape[:2], fill=WHITE, width=27, joint="curve")
    draw.polygon(shape, fill=(12, 12, 14, 255))
    return image.resize((int(28 * size), int(36 * size)), Image.LANCZOS)


@cache
def key_card(key: str, note: str, unit: float, key_font: str, note_font: str) -> Image.Image:
    """누른 키와, 그 키가 옮긴 편집을 적은 카드."""
    big = ImageFont.truetype(key_font, int(50 * unit))
    big.set_variation_by_name("Semibold")
    small = ImageFont.truetype(note_font, int(33 * unit))
    side, gap, height = int(34 * unit), int(24 * unit) if note else 0, int(104 * unit)
    width = int(side * 2 + big.getlength(key) + gap + small.getlength(note))
    card = rounded_box((width, height), 20 * unit, 3, 3, fill=(38, 41, 48, 250), outline=(255, 255, 255, 84), width=4)
    draw = ImageDraw.Draw(card)
    draw.text((side, height / 2), key, font=big, fill=WHITE, anchor="lm")
    if note:
        x = side + big.getlength(key) + gap
        draw.text((x, height / 2 + 1), note, font=small, fill=(214, 219, 228, 255), anchor="lm")
    return card


def paste(base: Image.Image, image: Image.Image, x: float, y: float, opacity: float = 1) -> None:
    """RGBA 그림을 얹는다. 화면 밖으로 나간 부분은 버린다."""
    strength = min(1, max(0, opacity))
    base.paste(image, (round(x), round(y)), image.getchannel("A").point(lambda alpha: int(alpha * strength)))


def crop(picture: Image.Image, plan: dict, camera: list) -> tuple[Image.Image, float, float, float]:
    """카메라가 보는 부분을 결과 크기로 만든다. 그 부분의 왼쪽 위와, 창의 1픽셀이 결과에서 몇 픽셀인지도 돌려준다."""
    (width, height), (window_width, window_height) = plan["size"], plan["view"]
    x, y, zoom = camera
    w = window_width / zoom
    h = w * height / width
    left = min(max(x - w / 2, 0), window_width - w)
    top = min(max(y - h / 2, 0), window_height - h)
    density = picture.width / window_width
    right, bottom = min((left + w) * density, picture.width), min((top + h) * density, picture.height)
    frame = picture.resize((width, height), Image.LANCZOS, box=(left * density, top * density, right, bottom))
    return frame, left, top, width / w


def render(plan: dict, shot: dict, out: str) -> None:
    """장면 하나를 무손실 영상으로 그린다."""
    width, height = plan["size"]
    unit = height / 800
    take = Take(shot["take"])
    stage = Stage(plan) if "stage" in plan else None
    size = "x".join(map(str, stage.board.size if stage else plan["size"]))
    source = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", size, "-r", str(plan["fps"]), "-i", "-"]
    lossless = ["-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv444p"]
    encoder = subprocess.Popen([os.environ["FISHCUT_FFMPEG"], "-v", "error", "-y", *source, *lossless, out], stdin=subprocess.PIPE)
    count = round(shot["out"] * plan["fps"])
    for i in range(count):
        k, now = i / (count - 1), i / plan["fps"]
        t = value_at(shot["time"], k)[0]
        camera = value_at(shot["cam"], k, ease)
        frame, left, top, scale = crop(take.picture(t), plan, camera)
        if shot.get("cursor", True):
            x, y, held = take.cursor(t)
            arrow = round(0.92 * unit * camera[2] ** 0.5 * (0.88 if held else 1), 2)
            paste(frame, cursor_image(arrow), (x - left) * scale - 4 * arrow, (y - top) * scale - 3 * arrow)
        for start, key, seconds, note in shot.get("keys", []):
            if start <= now < start + seconds:
                card = key_card(key, note, unit, plan["font_key"], plan["font_bold"])
                x, y = width * plan["key_at"][0] - card.width / 2, height * plan["key_at"][1] - card.height / 2
                paste(frame, card, x, y, min((now - start) / 0.08 + 0.2, (start + seconds - now) / 0.12))
        if stage:
            passed = max(0, t - shot["clock_from"]) if "clock_from" in shot else None
            clock = "" if passed is None else f"{int(passed // 60)}:{int(passed % 60):02d}"
            frame = stage.put(frame, shot["caption"], clock, min(now / 0.18, (shot["out"] - now) / 0.14))
        encoder.stdin.write(frame.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise RuntimeError(f"ffmpeg가 장면을 쓰지 못했다: {out}")


def main(plan_file: str, out: str) -> None:
    with open(plan_file, encoding="utf-8") as file:
        plan = json.load(file)
    parts = [f"{out}.{i}.mkv" for i in range(len(plan["shots"]))]
    with ProcessPoolExecutor(len(parts)) as pool:
        list(pool.map(render, [plan] * len(parts), plan["shots"], parts))
    listing = f"{out}.txt"
    with open(listing, "w", encoding="utf-8") as file:
        file.writelines(f"file '{part}'\n" for part in parts)
    source = ["-f", "concat", "-safe", "0", "-i", listing]
    encoding = ["-c:v", "libx264", "-preset", "medium", "-crf", str(plan["crf"]), "-pix_fmt", "yuv420p"]
    subprocess.run([os.environ["FISHCUT_FFMPEG"], "-v", "error", "-y", *source, *encoding, "-movflags", "+faststart", out], check=True)
    for path in (*parts, listing):
        os.remove(path)
    print(out)


if __name__ == "__main__":
    main(*sys.argv[1:])
