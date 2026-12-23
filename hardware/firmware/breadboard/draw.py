"""Draws the breadboard wiring of a test controller (../README.md): wiring.svg and steps.svg.

    python draw.py        (then open them in a browser, or screenshot them to .png)

CONNECTIONS is the wiring. It's checked against the pins in controller.ino, and
every wire must end in the same strip of five holes as its pin.
"""
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
P = 26                      # px between holes
X0, TOP = 120, 250          # column 1, and the top edge of the breadboard
COLS = 30
# ESP32-C3 SuperMini seen from the side with the parts, USB on the left
PINS_TOP = ["5V", "G", "3.3", "4", "3", "2", "1", "0"]     # row h, columns 1-8
PINS_BOTTOM = ["5", "6", "7", "8", "9", "10", "20", "21"]  # row d, columns 1-8
ROWS = {"-": 1.9, "+": 0.9, **{r: 3.9 + i for i, r in enumerate("jihgf")}, **{r: 10.9 + i for i, r in enumerate("edcba")}, "-b": 18.0, "+b": 17.0}
ROWS = {k: TOP + v * P for k, v in ROWS.items()}

# symbol, its left column (its legs are in rows e and f, in that column and two to the
# right), ESP32 pin, the pin's hole, the button's hole, colour. Legs facing each other
# over the groove are always joined; pressing joins the left pair to the right pair.
BUTTONS = [
    ("▲", 12, "3", "j5", "j12", "#d99f00"),
    ("◆", 16, "4", "j4", "j16", "#1f74e0"),
    ("●", 20, "5", "a1", "a20", "#8a3fd1"),
    ("■", 24, "6", "a2", "a24", "#1b9e4b"),
    ("BIG", 28, "1", "j7", "j28", "#e2357f"),
]
BLACK = "#1d2126"
# what, from, to, ESP32 pin, colour, step. "-" is the ground line; any hole of it will do.
CONNECTIONS = [
    ("G", "j2", "-2", "G", BLACK, 2),
    ("0", "j8", "-8", "0", BLACK, 2),
    ("LED", "j10", "-10", "-", BLACK, 3),
    *[(b[0] + " ground", f"j{b[1]+2}", f"-{b[1]+2 - ((b[1]+2) % 6 == 0)}", "-", BLACK, 4) for b in BUTTONS],
    *[(b[0], b[3], b[4], b[2], b[5], 5) for b in BUTTONS],
]
INK, SOFT = "#14181f", "#5a6372"


def hole(h):
    m = re.fullmatch(r"([a-j]|[-+]b?)(\d+)", h)
    return X0 + (int(m[2]) - 1) * P, ROWS[m[1]]


def strip(h):
    """The five joined holes a hole belongs to: (column, upper or lower half)."""
    return int(h[1:]), h[0] in "fghij"


def check():
    ino = open(os.path.join(HERE, "..", "controller", "controller.ino"), encoding="utf8").read()
    num = lambda n: re.search(n + r" = (\d+);", ino)[1]
    small = re.search(r"PIN_SMALL\[SMALL_BUTTONS\] = \{([\d, ]+)\}", ino)[1].replace(" ", "").split(",")
    pin = {(i + 1, up): n for up, names in ((True, PINS_TOP), (False, PINS_BOTTOM)) for i, n in enumerate(names)}
    assert [b[2] for b in BUTTONS] == [*small, num("PIN_BIG")]
    assert pin[strip("j8")] == num("PIN_BATTERY") and pin[strip("j2")] == "G" and pin[strip("a6")] == num("PIN_LED")
    grounds = [strip(c[1]) for c in CONNECTIONS if c[2][0] == "-"]
    for sym, col, p, a, b, _ in BUTTONS:
        assert pin[strip(a)] == p, sym
        assert strip(b)[0] == col and (col + 2, True) in grounds, sym   # left legs: the pin; right legs: ground
        assert (col, True) not in grounds and (col, False) not in grounds
    assert strip("a10") == strip("e10") and strip("f10") in grounds
    used = [h for c in CONNECTIONS for h in c[1:3]] + ["a6", "a10", "e10", "f10"] + [f"{r}{i}" for r in "hd" for i in range(1, 9)]
    used += [f"{r}{b[1]+d}" for b in BUTTONS for r in "ef" for d in (0, 2)]
    assert len(used) == len(set(used)), "two things in one hole"
    print("wiring matches controller.ino,", len(CONNECTIONS), "wires")


def text(x, y, s, size=17, fill=INK, anchor="start", weight=400):
    return f'<text x="{x}" y="{y}" font-size="{size}" xml:space="preserve" fill="{fill}" text-anchor="{anchor}" font-weight="{weight}" dominant-baseline="central">{s}</text>'


def note(x, y, s, size=16, weight=400):
    """Text on a paper-coloured patch, so the holes behind don't disturb it."""
    return f'<rect x="{x-6}" y="{y-size*.8}" width="{len(s)*size*.53+12}" height="{size*1.6}" rx="4" fill="#fbfaf6"/>' + text(x, y, s, size, INK, "start", weight)


def path(pts, r=13):
    """A polyline with rounded corners."""
    d = f"M{pts[0][0]},{pts[0][1]}"
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        def near(p):
            n = max(abs(p[0] - b[0]), abs(p[1] - b[1]))
            k = min(r, n / 2) / n
            return b[0] + (p[0] - b[0]) * k, b[1] + (p[1] - b[1]) * k
        p, q = near(a), near(c)
        d += f" L{p[0]},{p[1]} Q{b[0]},{b[1]} {q[0]},{q[1]}"
    return d + f" L{pts[-1][0]},{pts[-1][1]}"


RIGHT = X0 + (COLS - 1) * P + 34
BOTTOM = TOP + 19 * P
OVER = {"BIG": 36, "▲": 80, "◆": 124}
UNDER = {"■": 36, "●": 80}


def route(c):
    what, a, b = c[:3]
    (ax, ay), (bx, by) = hole(a), hole(b)
    if b[0] == "-":
        return [(ax, ay), (bx, by)]
    y = TOP - OVER[what] if what in OVER else BOTTOM + UNDER[what]
    return [(ax, ay), (ax, y), (bx, y), (bx, by)]


def scene(step=None):
    """Everything, or what's there after a step, with that step's parts in full colour."""
    o = []
    new = lambda s: 1 if step is None or s == step else 0.28
    there = lambda s: step is None or s <= step
    # Breadboard
    o.append(f'<rect x="{X0-34}" y="{TOP}" width="{RIGHT-X0+34}" height="{BOTTOM-TOP}" rx="10" fill="#fbfaf6" stroke="#cfccc2" stroke-width="2"/>')
    mid = (ROWS["e"] + ROWS["f"]) / 2
    o.append(f'<rect x="{X0-34}" y="{mid-9}" width="{RIGHT-X0+34}" height="18" fill="#e9e6dc"/>')
    for k, c in (("-", "#2b6be0"), ("+", "#dd3b3b")):
        for b in ("", "b"):
            y = ROWS[k + b]
            ly = y + (13 if (k == "-") else -13)
            o.append(f'<line x1="{X0-14}" x2="{RIGHT-20}" y1="{ly}" y2="{ly}" stroke="{c}" stroke-width="2.5"/>')
            for x in (X0 - 23, RIGHT - 10):
                o.append(text(x, y, "−" if k == "-" else "+", 22, c, "middle", 700))
            for i in range(COLS):
                if i % 6 != 5:
                    o.append(f'<rect x="{X0+i*P-4}" y="{y-4}" width="8" height="8" rx="1.5" fill="#4a4d52"/>')
    for r in "abcdefghij":
        y = ROWS[r]
        for x in (X0 - 23, RIGHT - 10):
            o.append(text(x, y, r, 16, SOFT, "middle"))
        for i in range(COLS):
            o.append(f'<rect x="{X0+i*P-4}" y="{y-4}" width="8" height="8" rx="1.5" fill="#4a4d52"/>')
    for i in [1] + list(range(5, COLS + 1, 5)) + [b[1] for b in BUTTONS if b[1] % 5]:
        for y in (ROWS["j"] - 20, ROWS["a"] + 20):
            o.append(text(X0 + (i - 1) * P, y, i, 13, SOFT, "middle"))
    # ESP32-C3
    if there(1):
        x, y, w, h = X0 - 24, ROWS["h"] - 14, 7 * P + 48, ROWS["d"] - ROWS["h"] + 28
        o.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="7" fill="#1b2027"/>')
        o.append(f'<rect x="{x-16}" y="{y+h/2-29}" width="54" height="58" rx="8" fill="#c9ced6" stroke="#8d949f" stroke-width="2"/>')
        o.append(text(x + 11, y + h / 2, "USB", 14, INK, "middle", 700))
        o.append(text(x + w / 2 + 22, y + h / 2 - 9, "ESP32-C3", 18, "#fff", "middle", 700))
        o.append(text(x + w / 2 + 22, y + h / 2 + 13, "controller", 14, "#aeb6c2", "middle"))
        for names, r, d in ((PINS_TOP, "h", 21), (PINS_BOTTOM, "d", -21)):
            for i, n in enumerate(names):
                px = X0 + i * P
                o.append(f'<circle cx="{px}" cy="{ROWS[r]}" r="7.5" fill="#e8bd55" stroke="#8a6a1c"/>')
                o.append(text(px, ROWS[r] + d, n, 14, "#fff", "middle", 700))
    # LED and resistor
    if there(3):
        o.append(f'<g opacity="{max(new(3), .45)}">')
        (ax, ay), (bx, by) = hole("a6"), hole("a10")
        o.append(f'<line x1="{ax}" x2="{bx}" y1="{ay}" y2="{by}" stroke="#8b929c" stroke-width="5"/>')
        m = (ax + bx) / 2
        o.append(f'<rect x="{m-33}" y="{ay-12}" width="66" height="24" rx="10" fill="#d9b382" stroke="#a98450" stroke-width="1.5"/>')
        for dx, c in ((-20, "#c22"), (-8, "#c22"), (4, "#6b3b16"), (20, "#c9a227")):
            o.append(f'<rect x="{m+dx-3}" y="{ay-12}" width="6" height="24" fill="{c}"/>')
        (ex, ey), (fx, fy) = hole("e10"), hole("f10")
        o.append(f'<line x1="{ex}" x2="{fx}" y1="{ey}" y2="{fy}" stroke="#8b929c" stroke-width="5"/>')
        ly = (ey + fy) / 2
        o.append(f'<circle cx="{ex}" cy="{ly}" r="23" fill="#ff6a5e" stroke="#c2382d" stroke-width="3"/>' + text(ex, ly + 1, "LED", 15, "#fff", "middle", 700))
        for hx, hy_ in ((ax, ay), (bx, by), (ex, ey), (fx, fy)):
            o.append(f'<circle cx="{hx}" cy="{hy_}" r="6" fill="#6f7782" stroke="#fff" stroke-width="1.5"/>')
        if step == 3:
            o.append(note(fx + 14, fy - 1, "short leg", 15) + note(ex + 14, ey + 1, "long leg", 15))
        if step is None:
            o.append(note(ex + 14, ROWS["c"], "LED: long leg in e10, short leg in f10", 15))
        if step in (None, 3):
            o.append(note(bx + 14, by - 1, "resistor", 15))
        o.append("</g>")
    # The buttons, over the groove
    if there(4):
        for sym, col, _, _, _, c in BUTTONS:
            x, y = X0 + col * P, mid
            for d in (0, 2):
                lx = X0 + (col - 1 + d) * P
                o.append(f'<line x1="{lx}" x2="{lx}" y1="{ROWS["f"]}" y2="{ROWS["e"]}" stroke="#9aa1ab" stroke-width="6"/>')
                for q in "ef":
                    o.append(f'<circle cx="{lx}" cy="{ROWS[q]}" r="6" fill="#6f7782" stroke="#fff" stroke-width="1.5"/>')
            o.append(f'<rect x="{x-31}" y="{y-31}" width="62" height="62" rx="6" fill="#2a2e35" stroke="#0e1013" stroke-width="1.5"/>')
            o.append(f'<circle cx="{x}" cy="{y}" r="23" fill="{c}"/>' + text(x, y + 1, sym, {"BIG": 17, "●": 36}.get(sym, 25), "#fff", "middle", 700))
    # Wires: a pale edge keeps crossings readable
    for c in sorted((c for c in CONNECTIONS if there(c[5])), key=lambda c: new(c[5])):
        pts = route(c)
        op = new(c[5])
        o.append(f'<g opacity="{op}"><path d="{path(pts)}" stroke="#fff" stroke-width="12" fill="none"/><path d="{path(pts)}" stroke="{c[4]}" stroke-width="6.5" fill="none" stroke-linecap="round"/>')
        for x, y in (pts[0], pts[-1]):
            o.append(f'<circle cx="{x}" cy="{y}" r="7" fill="{c[4]}" stroke="#fff" stroke-width="2"/>')
        if c[5] == 5:
            t = f"{c[0]}  {c[1]} → {c[2]}  (pin {c[3]})"
            w = 9.6 * len(t) + 14
            cx = (pts[1][0] + pts[2][0]) / 2 + (90 if c[0] == "BIG" else 0)
            o.append(f'<rect x="{cx-w/2}" y="{pts[1][1]-15}" width="{w}" height="30" rx="8" fill="{c[4]}" stroke="#fff" stroke-width="2"/>' + text(cx, pts[1][1] + 1, t, 17, "#fff", "middle", 700))
        o.append("</g>")
    return "\n".join(o)


W, H = RIGHT + 90, BOTTOM + 125
HEAD = '<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="Segoe UI, Arial, sans-serif"><rect width="100%" height="100%" fill="#eef0f3"/>'


def wiring():
    s = HEAD.format(w=W, h=H)
    s += text(40, 42, "Test controller: where every wire goes", 34, INK, "start", 700)
    s += text(40, 80, "Unplug the USB cable first. The black wires are all ground: they go to the line marked − (blue).", 19, SOFT)
    return s + scene() + "</svg>"


STEPS = [
    ("Push the ESP32 in", "USB towards the edge, parts facing up. Its pins go in rows h and d, columns 1 to 8, over the groove."),
    ("Two short ground wires", "j2 to the − line (that's pin G), and j8 to the − line (pin 0)."),
    ("The LED", "Resistor from a6 to a10. Long leg in e10, short leg in f10. Then a wire from j10 to the − line."),
    ("The five buttons", "Over the groove, legs in rows e and f. Then a ground wire from each one's right leg: j14, j18, j22, j26, j30."),
    ("A wire from the ESP32 to each button", "j5 to j12, j4 to j16, a1 to a20, a2 to a24, j7 to j28."),
]


def steps():
    ph, pw, rows = 640, 1130, 3
    w, h = pw * 2 + 90, 110 + rows * (ph + 110)
    s = HEAD.format(w=w, h=h) + text(40, 50, "Step by step", 38, INK, "start", 700)
    for i, (t, d) in enumerate(STEPS):
        x, y = 30 + (i % 2) * (pw + 30), 100 + (i // 2) * (ph + 110)
        s += f'<rect x="{x}" y="{y}" width="{pw}" height="{ph+90}" rx="14" fill="#fff"/>'
        s += f'<circle cx="{x+42}" cy="{y+42}" r="23" fill="{INK}"/>' + text(x + 42, y + 43, i + 1, 25, "#fff", "middle", 700)
        s += text(x + 80, y + 31, t, 25, INK, "start", 700) + text(x + 80, y + 62, d, 18, SOFT)
        if i < 4:  # nothing outside the breadboard yet: closer
            s += f'<g transform="translate({x+50},{y+95}) scale(1.22) translate({-(X0-50)},{-TOP})">' + scene(i + 1) + "</g>"
        else:
            s += f'<g transform="translate({x+150},{y+90}) scale(.84) translate({-(X0-50)},{-(TOP-145)})">' + scene(i + 1) + "</g>"
    x, y = 30 + pw + 30, 100 + 2 * (ph + 110)
    s += f'<rect x="{x}" y="{y}" width="{pw}" height="{ph+90}" rx="14" fill="#fff"/><circle cx="{x+42}" cy="{y+42}" r="23" fill="{INK}"/>' + text(x + 42, y + 43, 6, 25, "#fff", "middle", 700)
    s += text(x + 80, y + 31, "Plug in the USB cable", 25, INK, "start", 700) + text(x + 80, y + 62, "The receiver must be plugged into the PC too.", 18, SOFT)
    for n, (a, b) in enumerate((("LED lights for half a second", "it's on, and the LED is the right way round"), ("then stays lit", "connected to the receiver"),
                                ("a short blink every 2 s instead", "it can't find the receiver"), ("LED never lights", "turn the LED round, and check a6, a10 and j10"))):
        s += text(x + 80, y + 130 + n * 52, a, 21, INK, "start", 700) + text(x + 480, y + 130 + n * 52, b, 20, SOFT)
    s += text(x + 80, y + 372, "Your buttons", 23, INK, "start", 700)
    for n, (sym, *_, c) in enumerate(BUTTONS):
        cx, cy = x + 130 + n * 190, y + 460
        s += f'<circle cx="{cx}" cy="{cy}" r="46" fill="{c}"/>' + text(cx, cy + 2, sym, {"BIG": 28, "●": 66}.get(sym, 44), "#fff", "middle", 700)
        s += text(cx, cy + 76, "joins, sends…" if sym == "BIG" else f"answer {n+1}", 20, INK, "middle", 700)
    return s + "</svg>", w, h


if __name__ == "__main__":
    check()
    open(os.path.join(HERE, "wiring.svg"), "w", encoding="utf8").write(wiring())
    s, w, h = steps()
    open(os.path.join(HERE, "steps.svg"), "w", encoding="utf8").write(s)
    print("wiring", W, H, "steps", w, h)
