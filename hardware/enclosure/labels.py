"""Adds names, leader lines and wire colours to the pictures assembly.py made.

    python labels.py            (needs Pillow)
"""

import json
import os
import re

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "render", "raw")
OUT = os.path.join(HERE, "render")

INK, SOFT, LINE = (24, 28, 36), (74, 82, 96), (60, 68, 82)
WIRE = {"red": (214, 30, 30), "orange": (245, 130, 20), "black": (30, 30, 32), "green": (32, 160, 70), "cyan": (0, 165, 190), "pink": (236, 72, 140), "grey": (128, 132, 142), "yellow": (240, 190, 0), "blue": (40, 90, 220), "purple": (140, 60, 200), "brown": (130, 78, 45), "white": (250, 250, 250)}


def font(size, bold=False):
    for f in (("seguisb.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf") if bold else ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf")):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default(size)


def write(d, xy, text, f, fill):
    """Text whose ▲ ◆ ● ■ are drawn, since few fonts have them all."""
    x, y = xy
    for part in re.split("([▲◆●■])", text):
        if part and part in "▲◆●■":
            r, cx, cy = f.size * 0.36, x + f.size * 0.42, y + f.size * 0.72
            if part == "●":
                d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill)
            else:
                pts = {"▲": [(0, -1.1), (1.1, 0.85), (-1.1, 0.85)], "◆": [(0, -1.2), (1.2, 0), (0, 1.2), (-1.2, 0)], "■": [(-0.9, -0.9), (0.9, -0.9), (0.9, 0.9), (-0.9, 0.9)]}[part]
                d.polygon([(cx + a * r, cy + b * r) for a, b in pts], fill=fill)
            x += f.size * 0.9
        else:
            d.text((x, y), part, font=f, fill=fill)
            x += d.textlength(part, font=f)


def wrap(d, text, f, width):
    lines, line = [], ""
    for word in text.split():
        t = (line + " " + word).strip()
        if line and d.textlength(t, font=f) > width:
            lines.append(line)
            line = word
        else:
            line = t
    return lines + [line] if line else lines


class Sheet:
    """A picture with a margin on each side for its labels."""

    def __init__(self, name, title, sub, left, right, crop=None):
        with open(os.path.join(RAW, "views.json"), encoding="utf8") as f:
            self.marks = json.load(f)[name]["marks"]
        im = Image.open(os.path.join(RAW, name + ".png")).convert("RGB")
        x0, y0, x1, y1 = crop or (0, 0, *im.size)
        im = im.crop((x0, y0, x1, y1))
        self.T, self.S, self.H = font(26, True), font(22), font(44, True)
        self.w, self.h = left + im.width + right, im.height + 130
        self.paper = im.getpixel((3, im.height // 2))
        self.im = Image.new("RGB", (self.w, self.h), self.paper)
        self.im.paste(im, (left, 130))
        self.ox, self.oy = left - x0, 130 - y0
        self.left, self.right = left, right
        self.d = ImageDraw.Draw(self.im)
        self.d.text((36, 22), title, font=self.H, fill=INK)
        self.d.text((38, 80), sub, font=font(25), fill=SOFT)
        self.items = {"l": [], "r": []}

    def at(self, key):
        x, y = self.marks[key]
        return x + self.ox, y + self.oy

    def label(self, side, key, title, text="", wire=None):
        self.items[side].append((self.at(key), title, text, wire))

    def finish(self, name, last=None):
        d = self.d
        for side, items in self.items.items():
            if not items:
                continue
            items.sort(key=lambda i: i[0][1])
            width = (self.left if side == "l" else self.right) - 66
            blocks = []
            for p, title, text, wire in items:
                tl = wrap(d, title, self.T, width - (34 if wire else 0))
                sl = wrap(d, text, self.S, width) if text else []
                blocks.append([p, tl, sl, wire, 34 * len(tl) + 28 * len(sl)])
            gap, top, bottom = 20, 146, self.h - 20
            ys = [b[0][1] - 17 for b in blocks]
            for _ in range(400):
                ys[0] = max(ys[0], top)
                for i in range(1, len(ys)):
                    over = ys[i - 1] + blocks[i - 1][4] + gap - ys[i]
                    if over > 0:
                        ys[i - 1] -= over / 2
                        ys[i] += over / 2
                ys[-1] = min(ys[-1], bottom - blocks[-1][4])
            for y, (p, tl, sl, wire, _) in zip(ys, blocks):
                x = 30 if side == "l" else self.w - self.right + 40
                edge = self.left - 22 if side == "l" else self.w - self.right + 26
                c = WIRE[wire] if wire else LINE
                rim = (110, 116, 128) if wire == "white" else (255, 255, 255)
                my = y + 18
                tx = x + (34 if wire else 0)
                used = max(d.textlength(t, font=self.T) for t in tl) + (34 if wire else 0)
                start = min(x + used + 12, edge) if side == "l" else edge
                for col, w in ((self.paper, 8), (c, 3)):
                    d.line([(start, my), (edge, my), p], fill=col, width=w, joint="curve")
                d.ellipse([p[0] - 9, p[1] - 9, p[0] + 9, p[1] + 9], fill=c, outline=rim, width=3)
                if wire:
                    d.rounded_rectangle([x, y + 8, x + 24, y + 28], 6, fill=c, outline=rim if wire == "white" else None, width=2)
                for t in tl:
                    write(d, (tx, y), t, self.T, INK)
                    y += 34
                for t in sl:
                    write(d, (x, y), t, self.S, SOFT)
                    y += 28
        if last:
            last()
        self.im.save(os.path.join(OUT, name + ".jpg"), quality=88)
        print(name, self.im.size)


def exploded():
    s = Sheet("exploded", "What's in it", "Front at the top, back at the bottom", 440, 440, (190, 60, 1500, 1780))
    s.label("l", "small", "Four small buttons", "3D-printed")
    s.label("r", "big", "Big button", "3D-printed")
    s.label("l", "case", "Case", "3D-printed, in the seat's colour")
    s.label("r", "rocker", "Power switch", "pushes in from outside and clicks")
    s.label("l", "switch", "Tactile switch ×5", "6×6×5 mm, one under each button")
    s.label("r", "led", "Status LED", "5 mm, any colour. Looks out through a hole in the case")
    s.label("l", "deck", "Deck", "3D-printed plate that everything is mounted on")
    s.label("r", "esp32", "ESP32-C3 board", "the brain and the radio")
    s.label("r", "diode", "Diode 1N5817", "in the wire from the power switch")
    s.label("l", "holder", "3×AA battery holder", "glued under the deck, open side to the back")
    s.label("l", "cells", "3 AA batteries", "3 × 1.5 V = 4.5 V")
    s.label("r", "back", "Back plate", "3D-printed")
    s.label("l", "door", "Battery door", "3D-printed, slides out")
    s.label("r", "screws", "4 screws", "M3 × 12, countersunk")
    s.finish("exploded")


def top():
    s = Sheet("top", "Deck, seen from the front", "The side under the buttons: five switches and the LED", 420, 420)
    s.label("l", "led", "Status LED", "long leg nearest you; the short one is the ground")
    s.label("l", "switch0", "Switch for the big button")
    s.label("r", "tongue", "Springy tongue", "bends when a button is slammed. No glue in the gaps!")
    s.label("l", "switch1", "Switch ▲ (1)")
    s.label("r", "switch2", "Switch ◆ (2)")
    s.label("l", "switch3", "Switch ● (3)")
    s.label("r", "switch4", "Switch ■ (4)")
    s.finish("deck_top")


def under():
    s = Sheet("under", "All the wires, seen from the back", "Left and right are swapped, as when you turn it over. The battery holder is left out to show the wires behind it", 450, 450)
    c = [s.at(f"hc{i}{sx}") for i, sx in ((1, 1), (1, -1), (0, -1), (0, 1))]
    x0, y0, x1, y1 = min(p[0] for p in c), min(p[1] for p in c), max(p[0] for p in c), max(p[1] for p in c)
    veil = Image.new("RGBA", s.im.size, (0, 0, 0, 0))
    v = ImageDraw.Draw(veil)
    v.rectangle([x0, y0, x1, y1], fill=(30, 40, 60, 26))
    s.im.paste(Image.alpha_composite(s.im.convert("RGBA"), veil).convert("RGB"))
    s.d = ImageDraw.Draw(s.im)
    for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
        n = int(max(abs(b[0] - a[0]), abs(b[1] - a[1])) // 22)
        for k in range(0, n, 2):
            q = lambda t: (a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n)
            s.d.line([q(k), q(k + 1)], fill=(40, 50, 70), width=4)
    s.label("l", "rocker", "Power switch")
    s.label("l", "power switch to diode@35", "Switched +", "power switch to the diode", "red")
    s.label("l", "diode", "Diode 1N5817", "stripe towards the ESP32")
    s.label("l", "battery + to power switch@5", "Battery +", "holder's red wire to the power switch", "red")
    s.label("l", "battery - to ESP32 G@10", "Battery −", "holder's black wire to pin G", "black")
    s.label("l", "diamond button@15", "◆ to pin 4", "", "white")
    s.label("l", "ground, ESP32 G to diamond@60", "Ground", "one wire from pin G to ◆, ■, ●, ▲, the big button and the LED", "black")
    s.label("l", "hc01", "Battery holder goes here", "glued on the two square pads")
    s.label("l", "big button@75", "Big button to pin 1", "", "pink")
    s.label("r", "esp32", "ESP32-C3 board", "USB end towards the batteries")
    s.label("r", "led", "Status LED", "its legs, from the other side")
    s.label("r", "res +", "Resistor, 220 Ω", "on the LED's long leg")
    s.label("r", "ground big to LED@40", "Ground, last piece", "to the LED's short leg", "black")
    s.label("r", "triangle button@30", "▲ to pin 3", "", "yellow")
    s.label("r", "circle button@40", "● to pin 5", "", "purple")
    s.label("r", "square button@60", "■ to pin 6", "", "brown")
    s.label("r", "ground square to circle@50", "Ground, ■ to ●", "", "black")
    s.label("r", "switch3", "Switch legs", "wire two legs that are diagonal")
    s.finish("wiring")


def boards():
    s = Sheet("boards", "The electronics, close up", "From the back. Pin names are the ones printed on the ESP32 board", 400, 420)
    f = font(24, True)
    for k in s.marks:
        if k.startswith("pin "):
            x, y = s.at(k)
            left = x < s.at("usb")[0]
            s.d.text((x + 25 if left else x - 25, y), k[4:], font=f, fill=(255, 255, 255), anchor="lm" if left else "rm")
    s.label("l", "pin 0", "0: not used")
    s.label("l", "pin 1", "1: big button", "", "pink")
    s.label("l", "pin 3", "3: button ▲", "", "yellow")
    s.label("l", "pin 4", "4: button ◆", "", "white")
    s.label("l", "pin G", "G: ground", "two wires: battery − and the buttons", "black")
    s.label("l", "pin 5V", "5V", "from the diode", "orange")
    s.label("l", "diode", "Diode 1N5817", "stripe towards the ESP32")
    s.label("r", "pin 10", "10: LED", "", "blue")
    s.label("r", "leg -", "LED's short leg", "ground, no resistor", "black")
    s.label("r", "res +", "220 Ω", "red red brown, on the LED's long leg")
    s.label("r", "pin 6", "6: button ■", "", "brown")
    s.label("r", "pin 5", "5: button ●", "", "purple")
    s.label("r", "usb", "USB-C", "only to load the firmware")
    s.finish("boards")


def inside():
    s = Sheet("inside", "Ready for the back plate", "Everything in place, seen from the back", 400, 420, (330, 0, 1290, 1300))
    s.label("l", "rocker", "Power switch")
    s.label("l", "diode", "Diode 1N5817")
    s.label("l", "holder", "Battery holder")
    s.label("r", "cells", "3 AA batteries", "the middle one is turned round; follow the marks in yours")
    s.label("r", "esp32", "ESP32-C3 board")
    s.label("r", "foot", "Feet", "rest on the back plate, so a slam goes into the table")
    s.label("r", "post", "Screw post", "one in each corner")
    s.finish("inside")


if __name__ == "__main__":
    exploded(), top(), under(), boards(), inside()
