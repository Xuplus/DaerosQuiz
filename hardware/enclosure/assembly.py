"""The assembly pictures: the real components and every wire, inside the printed parts.

    blender --background --factory-startup --python assembly.py
    python labels.py            (adds the names; needs Pillow)

The wires are real 3D paths: each is checked against the printed parts and the
components, so a picture never shows a route that doesn't exist. `WIRES` is the
wiring: from, to, colour.
"""

import json
import math
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

import build as B  # noqa: E402

OUT = os.path.join(HERE, "render", "raw")
UNDER = B.DECK_Z                  # the deck's underside
LEG_Z = B.DECK_TOP - 3.3          # tips of the switches' legs
PIN_Z = UNDER - B.C3_PAD - 1.0    # component side of the ESP32 board
HELP_Z = UNDER - 2.0 - 1.6        # component side of the stripboard

# ------------------------------------------------------------------ where things connect

C3_RIGHT = ["5V", "G", "3.3", "4", "3", "2", "1", "0"]        # from the USB end
C3_LEFT = ["5", "6", "7", "8", "9", "10", "20", "21"]


def c3(pin):
    side, col = (1, C3_RIGHT) if pin in C3_RIGHT else (-1, C3_LEFT)
    return Vector((side * 7.62, B.C3_AT[1] + (col.index(pin) - 3.5) * 2.54, PIN_Z))


ROW_NAMES = {1: "SWITCH", 2: "3.3", 4: "5V", 5: "1", 6: "GND", 9: "0"}


def hole(row, col):
    """A hole of the stripboard: row 1 is next to the power switch, column 7 next to the ESP32."""
    return Vector((B.HELPER_AT[0] + 2.54 * (4 - col), B.HELPER_AT[1] + 2.54 * (5 - row), HELP_Z))


SWITCHES = [B.BIG, *B.CELLS]


def leg(i, signal):
    """Two diagonal legs of a switch: one for the signal, one for ground."""
    x, y = SWITCHES[i]
    if i == 0:
        return Vector((x + (3.25 if signal else -3.25), y + (-2.25 if signal else 2.25), LEG_Z))
    return Vector((x + (-2.25 if signal else 2.25), y + (3.25 if signal else -3.25), LEG_Z))


# The LED's legs, from the end near the player: red, the long one (ground), green, blue.
# Red, green and blue each get a resistor right at the leg, inside heat-shrink tube.
LED_LEGS = ("red", "-", "green", "blue")


def led_leg(c, z):
    return Vector((B.LED[0], B.LED[1] + (LED_LEGS.index(c) - 1.5) * B.LED_PITCH, z))


RES_Z = UNDER - 2.2
RESISTORS = {c: (Vector((-26.5, y, RES_Z)), Vector((-17.5, y, RES_Z))) for c, y in (("red", 125.6), ("green", 129.0), ("blue", 132.4))}

V = lambda *p: Vector(p)
ROCKER_1 = V(B.ROCKER_AT[0], B.L - B.ROCKER_BODY[1] - 0.2, B.ROCKER_AT[1] + 3.4)
ROCKER_2 = V(B.ROCKER_AT[0], B.L - B.ROCKER_BODY[1] - 0.2, B.ROCKER_AT[1] - 3.4)
BATT_P, BATT_N = V(20.5, 65.6, 16.0), V(13.0, 65.6, 16.0)

RED, ORANGE, BLACK = "red", "orange", "black"

WIRES = [
    # Power
    ("battery + to power switch", RED, [BATT_P, V(20.5, 68, 15.6), V(20.6, 78, 12.0), V(20.2, 92, 9.8), V(20.4, 110, 9.8), V(21.0, 122, 12.6), V(23.4, 127.5, 16.2), ROCKER_1]),
    ("power switch to stripboard", RED, [ROCKER_2, V(24.0, 127, 10.0), V(23.6, 120, 11.5), V(23.0, 110, 15.5), V(22.4, 105.8, 18.2), hole(1, 7)]),
    ("battery - to stripboard", BLACK, [BATT_N, V(13.0, 68, 15.8), V(15.4, 76, 14.8), V(20.4, 82.0, 14.8), V(23.2, 88.6, 15.6), hole(6, 7)]),
    # The ESP32's pins on the stripboard
    ("stripboard to ESP32 5V", ORANGE, [hole(4, 7), V(20.2, 98.6, 19.2), V(13.6, 108, 19.4), V(10.9, 118, 19.4), V(9.8, 121.8, 19.2), c3("5V")]),
    ("stripboard to ESP32 G", BLACK, [hole(6, 6), V(21.8, 93.4, 17.4), V(16.2, 104, 17.0), V(12.2, 117, 17.4), V(10.4, 124.2, 18.6), c3("G")]),
    ("stripboard to ESP32 3.3", "cyan", [hole(2, 7), V(19.6, 104.5, 19.2), V(14.6, 115, 19.3), V(12.6, 123, 19.2), V(10.4, 127.3, 19.0), c3("3.3")]),
    ("stripboard to ESP32 1", "pink", [hole(5, 7), V(20.8, 96.6, 15.0), V(16.2, 106, 15.0), V(12.0, 122, 15.4), V(11.0, 133, 16.2), c3("1")]),
    ("stripboard to ESP32 0", "grey", [hole(9, 7), V(20.9, 86.6, 17.4), V(20.0, 92, 15.2), V(18.0, 100, 13.4), V(13.6, 118, 13.4), V(10.6, 133.0, 13.4), V(10.2, 137.4, 14.0), V(10.0, 140.0, 16.6), c3("0")]),
    # Buttons
    ("big button", "pink", [hole(5, 6), V(21.6, 96.8, 18.6), V(17.0, 99.4, 20.0), V(10.0, 104.6, 19.8), V(5.4, 108.6, 21.4), leg(0, True)]),
    ("triangle button", "yellow", [leg(1, True), V(-24.6, 68, 21.6), V(-26.0, 78, 21.2), V(-20.6, 93, 21.2), V(-8, 102.6, 21.0), V(5.0, 100.8, 22.2), V(13.6, 109, 22.5), V(13.8, 124, 22.2), V(11.8, 131.4, 20.8), V(10.0, 132.8, 19.4), c3("3")]),
    ("diamond button", "white", [leg(2, True), V(14.2, 69, 21.4), V(10.4, 77, 21.2), V(9.4, 92, 21.2), V(11.6, 104, 21.1), V(12.0, 119, 21.4), V(10.9, 128.4, 20.6), V(9.9, 130.1, 19.4), c3("4")]),
    ("circle button", "purple", [leg(3, True), V(-27.6, 36, 21.6), V(-28.4, 48, 21.2), V(-29.2, 64, 21.0), V(-29.0, 79, 19.4), V(-24.4, 96, 17.8), V(-16.0, 108, 17.6), V(-11.9, 117, 17.6), V(-10.0, 121.8, 18.4), c3("5")]),
    ("square button", "brown", [leg(4, True), V(12.8, 35.0, 21.4), V(9.2, 43, 20.4), V(8.6, 56, 20.4), V(9.0, 68, 20.4), V(1, 80, 20.0), V(-8.0, 98, 19.4), V(-13.4, 110, 20.2), V(-13.4, 119, 20.2), V(-10.8, 124.6, 19.3), c3("6")]),
    # The status LED
    ("LED red", RED, [RESISTORS["red"][1], V(-14.0, 125.8, 21.2), V(-10.6, 127.4, 20.2), c3("7")]),
    ("LED green", "green", [RESISTORS["green"][1], V(-14.4, 130.0, 21.4), V(-11.0, 133.6, 20.2), c3("10")]),
    ("LED blue", "blue", [RESISTORS["blue"][1], V(-14.8, 132.2, 20.6), V(-11.2, 134.0, 18.4), V(-9.4, 137.0, 18.2), c3("20")]),
    # One ground wire for every button's other leg and the LED's long leg, from one to the next
    ("ground to diamond", BLACK, [hole(6, 5), V(27.5, 90.0, 18.6), V(27.5, 81, 18.2), V(27.4, 72, 20.0), V(27.0, 62, 21.4), leg(2, False)]),
    ("ground diamond to square", BLACK, [leg(2, False), V(21.6, 48, 21.2), V(21.6, 32, 21.2), leg(4, False)]),
    ("ground square to circle", BLACK, [leg(4, False), V(13.0, 16.6, 21.4), V(-9.0, 16.6, 21.4), leg(3, False)]),
    ("ground circle to triangle", BLACK, [leg(3, False), V(-18.4, 32, 21.2), V(-18.4, 48, 21.2), leg(1, False)]),
    ("ground triangle to big", BLACK, [leg(1, False), V(-13.4, 64, 21.4), V(-12.6, 78, 21.8), V(-9.4, 96, 22.5), V(-6.0, 107, 22.6), leg(0, False)]),
    ("ground big to LED", BLACK, [leg(0, False), V(-10.0, 117.0, 22.2), V(-24.0, 118.4, 21.6), V(-31.4, 124, 20.6), V(-32.8, 133.6, 20.6), led_leg("-", UNDER - 1.4)]),
]

COLOURS = {
    "red": (0.75, 0.02, 0.02), "orange": (1.0, 0.25, 0.0), "black": (0.012, 0.012, 0.014), "green": (0.02, 0.45, 0.08),
    "cyan": (0.0, 0.5, 0.62), "pink": (0.95, 0.1, 0.4), "grey": (0.28, 0.3, 0.34), "yellow": (0.95, 0.62, 0.0),
    "blue": (0.02, 0.12, 0.75), "purple": (0.28, 0.03, 0.55), "brown": (0.22, 0.075, 0.02), "white": (0.8, 0.8, 0.8),
}

# ------------------------------------------------------------------ drawing

MATS = {}


def mat(name, rgb, rough=0.5, metal=0.0, emit=0.0):
    if name not in MATS:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        b.inputs["Base Color"].default_value = (*rgb, 1)
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        if emit:
            b.inputs["Emission Color"].default_value = (*rgb, 1)
            b.inputs["Emission Strength"].default_value = emit
        MATS[name] = m
    return MATS[name]


GROUPS = {}


def put(group, ob, m):
    ob.data.materials.clear()
    ob.data.materials.append(m)
    GROUPS.setdefault(group, []).append(ob)
    return ob


def smooth(points, step=0.5):
    """Catmull-Rom through the points."""
    p = [points[0] * 2 - points[1], *points, points[-1] * 2 - points[-2]]
    out = []
    for i in range(1, len(p) - 2):
        a, b, c, d = p[i - 1:i + 3]
        # Centripetal, so a tight corner doesn't loop.
        t = [0.0]
        for u, v in ((a, b), (b, c), (c, d)):
            t.append(t[-1] + max(1e-3, (v - u).length) ** 0.5)
        n = max(2, int((c - b).length / step))
        for k in range(n):
            s = t[1] + (t[2] - t[1]) * k / n
            mix = lambda q, r, ta, tb: q * ((tb - s) / (tb - ta)) + r * ((s - ta) / (tb - ta))
            a1, a2, a3 = mix(a, b, t[0], t[1]), mix(b, c, t[1], t[2]), mix(c, d, t[2], t[3])
            b1, b2 = mix(a1, a2, t[0], t[2]), mix(a2, a3, t[1], t[3])
            out.append(mix(b1, b2, t[1], t[2]))
    out.append(points[-1].copy())
    return out


def tube(points, r, name="tube"):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution, cu.use_fill_caps = "3D", r, 5 if r < 1 else 24, True
    sp = cu.splines.new("POLY")
    sp.points.add(len(points) - 1)
    for q, p in zip(sp.points, points):
        q.co = (*p, 1)
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def rod(a, b, r):
    return tube([Vector(a), Vector(b)], r)


def blob(p, r=0.95):
    """A solder joint."""
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=r)
    me = bpy.data.meshes.new("solder")
    bm.to_mesh(me)
    bm.free()
    me.transform(Matrix.Translation(p) @ Matrix.Diagonal((1, 1, 0.65, 1)))
    ob = bpy.data.objects.new("solder", me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def components():
    black = mat("black plastic", (0.02, 0.02, 0.022), 0.45)
    metal = mat("metal", (0.75, 0.75, 0.78), 0.3, 0.9)
    tin = mat("solder", (0.7, 0.7, 0.72), 0.3, 0.8)
    gold = mat("gold", (0.85, 0.55, 0.15), 0.35, 0.8)
    white = mat("white", (0.8, 0.8, 0.78))

    # Tactile switches
    for i, (x, y) in enumerate(SWITCHES):
        g, z = f"switch{i}", B.DECK_TOP
        put(g, B.box(x - 3, x + 3, y - 3, y + 3, z, z + 3.2), black)
        put(g, B.box(x - 2.9, x + 2.9, y - 2.9, y + 2.9, z + 3.2, z + 3.5), metal)
        put(g, B.cyl(1.75, x, y, z + 3.5, z + 5), black)
        for a in (-1, 1):
            for b in (-1, 1):
                lx, ly = (a * 3.25, b * 2.25) if i == 0 else (b * 2.25, a * 3.25)
                put(g, rod((x + lx, y + ly, z + 0.6), (x + lx, y + ly, LEG_Z - 0.2), 0.35), metal)
        for s in (True, False):
            put("joints", blob(leg(i, s)), tin)

    # The status LED, standing on the deck, with a resistor on three of its legs
    x, y = B.LED
    z = B.DECK_TOP
    glass = mat("led", (0.9, 0.92, 0.9), 0.25, 0, 0.25)
    put("led", B.cyl(B.LED_RIM / 2, x, y, z, z + 1.0), glass)
    top = B.LED_D / 2
    dome = [(z + 0.9, B.circle(top, x, y)), (z + B.LED_H - top, B.circle(top, x, y))]
    dome += [(z + B.LED_H - top + top * math.sin(a), B.circle(top * math.cos(a), x, y)) for a in (0.3, 0.6, 0.9, 1.2, 1.45)]
    put("led", B.loft(dome), glass)
    for c in LED_LEGS:
        put("led", rod(led_leg(c, z + 0.2), led_leg(c, UNDER - 1.4), 0.28), metal)
    for c, (a, b) in RESISTORS.items():
        bend = {"red": [V(-29.6, 131.0, 21.4), V(-29.0, 126.6, 21.6)], "green": [V(-29.2, 134.6, 21.0), V(-28.4, 130.2, 21.6)], "blue": [V(-27.6, 137.6, 21.6), V(-27.6, 133.6, 21.6)]}[c]
        put("resistors", tube(smooth([led_leg(c, UNDER - 1.0), *bend, a]), 0.45), mat("sleeve " + c, (0.03, 0.03, 0.035), 0.6))
        put("resistors", rod(a + V(0.6, 0, 0), b - V(1.2, 0, 0), 1.35), mat("resistor", (0.72, 0.5, 0.27)))
        put("resistors", rod(a, b, 0.4), metal)
        bands = ((0.95, 0.25, 0.0), (0.95, 0.25, 0.0), (0.2, 0.07, 0.02)) if c == "red" else ((0.2, 0.07, 0.02), (0.01, 0.01, 0.01), (0.2, 0.07, 0.02))
        for k, rgb in enumerate(bands):
            q = a + V(2.0 + 1.3 * k, 0, 0)
            put("resistors", rod(q, q + V(0.6, 0, 0), 1.41), mat("band " + str(rgb), rgb))

    # ESP32-C3 SuperMini, component side out, USB towards the batteries
    x, y = B.C3_AT
    z = UNDER - B.C3_PAD
    put("esp32", B.box(x - 9, x + 9, y - 11.25, y + 11.25, z - 1, z), mat("pcb", (0.012, 0.014, 0.018), 0.35))
    put("esp32", B.prism(B.rrect(9, 7.4, 1.5, x, y - 8.9), z - 4.2, z - 1), metal)
    put("esp32", B.box(x - 3.6, x + 3.6, y - 12.7, y - 12.55, z - 3.6, z - 1.7), black)
    chip = B.box(-2.5, 2.5, -2.5, 2.5, z - 1.9, z - 1)
    chip.data.transform(Matrix.Translation((x, y + 2.6, 0)) @ Matrix.Rotation(math.pi / 4, 4, "Z"))
    put("esp32", chip, mat("chip", (0.05, 0.05, 0.055), 0.3))
    for s in (-1, 1):
        put("esp32", B.box(x + s * 2.6 - 1.5, x + s * 2.6 + 1.5, y - 4.3, y - 2.0, z - 2.4, z - 1), metal)
        put("esp32", B.cyl(0.75, x + s * 2.6, y - 3.15, z - 2.9, z - 2.4), black)
    put("esp32", B.box(x - 3.6, x + 3.6, y + 8.7, y + 10.5, z - 2.0, z - 1), mat("aerial", (0.8, 0.05, 0.03)))
    used = ("5V", "G", "3.3", "4", "3", "1", "0", "5", "6", "7", "10", "20")
    for p in C3_RIGHT + C3_LEFT:
        q = c3(p)
        put("esp32", B.cyl(0.95, q.x, q.y, z - 1.06, z + 0.02), gold)
        if p in used:
            put("joints", blob(q), tin)

    # Stripboard: copper strips on the far side, components facing out
    hx, hy = B.HELPER_AT
    w, h = B.HELPER[0] / 2, B.HELPER[1] / 2
    put("helper", B.box(hx - w, hx + w, hy - h, hy + h, HELP_Z, HELP_Z + 1.6), mat("board", (0.62, 0.42, 0.2), 0.7))
    put("helper", B.box(hx - w + 1, hx + w - 1, hy - h + 1, hy + h - 1, HELP_Z + 1.65, UNDER - 0.02), mat("foam", (0.15, 0.15, 0.16), 0.9))
    for r in range(1, 10):
        a, b = hole(r, 1), hole(r, 7)
        put("helper", B.box(b.x - 1.2, a.x + 1.2, a.y - 1.0, a.y + 1.0, HELP_Z + 1.6, HELP_Z + 1.65), mat("copper", (0.7, 0.28, 0.1), 0.35, 0.8))
        for c in range(1, 8):
            q = hole(r, c)
            put("helper", B.cyl(0.5, q.x, q.y, HELP_Z - 0.03, HELP_Z), black)

    def axial(name, r1, r2, col, body, size, bands=()):
        a, b = hole(r1, col), hole(r2, col)
        m, up, d = (a + b) / 2, Vector((0, 0, -1.6)), (b - a).normalized()
        put(name, tube(smooth([a, a + up * 0.7, a + up + d * 0.8, m + up, b + up - d * 0.8, b + up * 0.7, b], 0.2), 0.28), metal)
        put(name, rod(m + up - d * size[0] / 2, m + up + d * size[0] / 2, size[1]), body)
        for t, c in bands:
            q = m + up + d * t * size[0] / 2
            put(name, rod(q - d * 0.28, q + d * 0.28, size[1] + 0.06), mat("band " + str(c), c))

    tan = mat("resistor", (0.72, 0.5, 0.27))
    R, O, Y, BR, BK, G = (0.7, 0.02, 0.02), (0.95, 0.25, 0.0), (0.95, 0.65, 0.0), (0.2, 0.07, 0.02), (0.01, 0.01, 0.01), (0.7, 0.5, 0.1)
    axial("diode", 1, 4, 1, black, (4.8, 1.35), [(-0.0 + 0.62, (0.8, 0.8, 0.8))])
    axial("r2", 6, 9, 1, tan, (5.6, 1.15), [(-0.7, R), (-0.35, R), (0.0, Y), (0.7, G)])
    axial("r1", 1, 9, 2, tan, (5.6, 1.15), [(-0.7, R), (-0.35, R), (0.0, Y), (0.7, G)])
    axial("r9", 2, 5, 4, tan, (5.6, 1.15), [(-0.7, BR), (-0.35, BK), (0.0, O), (0.7, G)])
    a, b = hole(6, 3), hole(9, 3)
    m = (a + b) / 2 + Vector((0, 0, -2.1))
    put("c1", tube(smooth([a, a + Vector((0, 0, -0.8)), m + (a - m) * 0.3], 0.2), 0.25), metal)
    put("c1", tube(smooth([b, b + Vector((0, 0, -0.8)), m + (b - m) * 0.3], 0.2), 0.25), metal)
    put("c1", rod(m - Vector((1.0, 0, 0)), m + Vector((1.0, 0, 0)), 1.9), mat("ceramic", (0.75, 0.33, 0.05)))

    # Power switch
    rx, rz = B.ROCKER_AT
    bw, bh = B.ROCKER_BODY[0] / 2, B.ROCKER_BODY[2] / 2
    put("rocker", B.box(rx - bw, rx + bw, B.L - B.ROCKER_BODY[1] + 6, B.L, rz - bh, rz + bh), black)
    put("rocker", B.box(rx - 5.25, rx + 5.25, B.L + 0.02, B.L + 1.6, rz - 7.5, rz + 7.5), black)
    key = B.prism([(rx - 3.4, B.L + 1.6), (rx + 3.4, B.L + 1.6), (rx + 3.4, B.L + 3.2), (rx - 3.4, B.L + 3.2)], rz - 5.6, rz + 5.6)
    put("rocker", key, mat("rocker key", (0.6, 0.02, 0.02), 0.4))
    for t in (ROCKER_1, ROCKER_2):
        put("rocker", B.box(rx - 1.4, rx + 1.4, B.L - B.ROCKER_BODY[1], B.L - B.ROCKER_BODY[1] + 6.1, t.z - 0.3, t.z + 0.3), metal)
        put("joints_rocker", blob(t + Vector((0, 0.8, 0))), tin)

    # Batteries in their holder, open side towards the door
    w, ln, h = B.HOLDER
    y0, z0 = B.HOLDER_Y, B.HOLDER_Z
    tray = B.box(-w / 2, w / 2, y0, y0 + ln, z0, z0 + h)
    B.cut(tray, B.box(-w / 2 + 1.2, w / 2 - 1.2, y0 + 1.2, y0 + ln - 1.2, z0 - 1, z0 + h - 1.4))
    put("holder", tray, black)
    for k in range(3):
        x, zc = (k - 1) * 15.0, z0 + 6.6
        s = 1 if k % 2 == 0 else -1
        mid = y0 + ln / 2
        put("cells", rod((x, mid - s * 24.5, zc), (x, mid + s * 8, zc), 7.05), mat("cell", (0.02, 0.02, 0.025), 0.3))
        put("cells", rod((x, mid + s * 8, zc), (x, mid + s * 24, zc), 7.05), mat("cell top", (0.72, 0.36, 0.12), 0.3, 0.6))
        put("cells", rod((x, mid + s * 24, zc), (x, mid + s * 25.4, zc), 2.6), metal)
        put("holder", tube([Vector((x + 4.5 * math.cos(q) * 0.8, mid - s * (27.4 - abs(q) * 0.03), zc + 4.5 * math.sin(q) * 0.8)) for q in [i * 0.4 for i in range(32)]], 0.35), metal)

    # Screws
    for i, (x, y) in enumerate(B.BOSS):
        g = "screws"
        put(g, B.loft([(0.1, B.circle(2.9, x, y)), (1.8, B.circle(1.5, x, y))]), metal)
        put(g, B.cyl(1.45, x, y, 1.8, 12), metal)
        put(g, B.box(x - 1.9, x + 1.9, y - 0.35, y + 0.35, 0.02, 0.12), black)
        put(g, B.box(x - 0.35, x + 0.35, y - 1.9, y + 1.9, 0.02, 0.12), black)

    paths = {}
    for name, colour, pts in WIRES:
        path = smooth(pts)
        paths[name] = path
        put("wires", tube(path, 0.6, name), mat("wire " + colour, COLOURS[colour], 0.35))
    for t in [hole(r, c) for r, c in ((1, 7), (2, 7), (4, 7), (5, 7), (5, 6), (6, 7), (6, 6), (6, 5), (9, 7))]:
        put("joints", B.cyl(0.75, t.x, t.y, t.z - 0.4, t.z), tin)
    return paths


RAYS = [Vector(d).normalized() for d in ((0.0123, 0.0217, 1), (1, 0.0371, 0.0193), (0.0411, 1, 0.0287))]


def crossings(tree, p, d):
    n, o = 0, p.copy()
    while n < 60:
        hit = tree.ray_cast(o, d)
        if hit[0] is None:
            break
        n += 1
        o = hit[0] + d * 1e-4
    return n


def check_wires(paths, solids):
    """No wire may pass through a printed part or a component (its ends excepted)."""
    bad = []
    trees = []
    for ob in solids:
        me = ob.data
        trees.append((ob.name, BVHTree.FromPolygons([v.co for v in me.vertices], [p.vertices for p in me.polygons])))
    for name, path in paths.items():
        for p in path:
            if min((p - path[0]).length, (p - path[-1]).length) < 4.0:
                continue
            for part, tree in trees:
                if part == "helper" and ("stripboard" in name or name in ("big button", "ground to diamond")):
                    continue    # it ends there
                _, _, _, dist = tree.find_nearest(p)
                inside = sum(crossings(tree, p, d) % 2 for d in RAYS) >= 2
                if inside or dist < 0.45:
                    bad.append(f"{name} touches {part} at {p.x:.1f}, {p.y:.1f}, {p.z:.1f} ({'inside' if inside else f'{dist:.2f} mm'})")
                    break
    return bad


def check_pairs(paths):
    """No two wires may go through each other (near a shared end they may)."""
    bad = []
    things = {**paths, **{f"LED {c} resistor": smooth([a, (a + b) / 2, b]) for c, (a, b) in RESISTORS.items()}}
    names = list(things)
    for i, m in enumerate(names):
        for n in names[i + 1:]:
            ends = [things[t][k] for t in (m, n) for k in (0, -1)]
            far = lambda pts: [p for p in pts if all((p - e).length > 4.0 for e in ends)]
            near = min((((p - q).length, p) for p in far(things[m]) for q in far(things[n])), key=lambda x: x[0], default=None)
            need = 1.15 + (0.8 if "resistor" in m + n else 0)
            if near and near[0] < need:
                p = near[1]
                bad.append(f"{m} and {n} are {near[0]:.2f} mm apart at {p.x:.1f}, {p.y:.1f}, {p.z:.1f}")
    return bad


# ------------------------------------------------------------------ pictures


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    os.makedirs(OUT, exist_ok=True)
    mocks = {n: o for n, o in B.mocks()}
    case, deck, back, door, big = B.make_case(1), B.make_deck(), B.make_back(), B.make_door(), B.make_big()
    smalls = [B.make_small(k) for k in range(4)]
    inlays = [B.make_inlay(k) for k in range(4)]
    paths = components()

    solids = [case, deck, back, door] + [mocks[n] for n in ("batteries", "esp32", "helper", "rocker")]
    bad = check_wires(paths, solids) + check_pairs(paths)
    for b in bad:
        print("WIRE:", b)
    print(f"{len(paths)} wires, {len(bad)} points touching something")
    for m in mocks.values():
        B.drop(m)

    blue, plate = mat("case", (0.04, 0.2, 0.8)), mat("deck", (0.36, 0.4, 0.45))
    cap, dark = mat("buttons", (0.85, 0.85, 0.83)), mat("inlay", (0.03, 0.03, 0.035))
    put("case", case, blue), put("deck", deck, plate), put("back", back, blue), put("door", door, mat("door", (0.1, 0.1, 0.11)))
    put("buttons", big, cap)
    for s, i in zip(smalls, inlays):
        put("buttons", s, cap), put("buttons", i, dark)

    if "--no-render" in B.ARGS:
        sys.exit(1 if bad else 0)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device, scene.cycles.samples, scene.cycles.use_denoising = "CPU", 64, True
    scene.view_settings.view_transform = "Standard"
    scene.world = bpy.data.worlds.new("w")
    scene.world.use_nodes = True
    bg = next(n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value, bg.inputs[1].default_value = (0.95, 0.96, 0.98, 1), 0.7
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy, sun.data.angle = 2.2, 0.35
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type, cam.data.clip_end = "ORTHO", 5000
    scene.collection.objects.link(sun), scene.collection.objects.link(cam)
    scene.camera = cam
    views = {}

    def shot(name, groups, look, up, at, width, size, marks, moves=None, light=None):
        moves = moves or {}
        for g, obs in GROUPS.items():
            for o in obs:
                o.hide_render = g not in groups
                o.location = moves.get(g, (0, 0, 0))
        z = Vector(look).normalized()
        x = Vector(up).cross(z).normalized()
        y = z.cross(x)
        at = Vector(at)
        cam.matrix_world = Matrix.Translation(at + z * 1000) @ Matrix((x, y, z)).transposed().to_4x4()
        cam.data.ortho_scale = width if size[0] >= size[1] else width * size[1] / size[0]
        sun.rotation_euler = Vector(light or (z * 1.2 + x * -0.5 + y * 0.5)).to_track_quat("Z", "Y").to_euler()
        scene.render.resolution_x, scene.render.resolution_y = size
        scene.render.filepath = os.path.join(OUT, name + ".png")
        bpy.ops.render.render(write_still=True)
        k = size[0] / width
        pts = {}
        for key, (p, g) in marks.items():
            q = Vector(p) + Vector(moves.get(g, (0, 0, 0))) - at
            pts[key] = (size[0] / 2 + q.dot(x) * k, size[1] / 2 - q.dot(y) * k)
        views[name] = {"size": size, "marks": pts}

    switches = [f"switch{i}" for i in range(5)]
    small_parts = ["diode", "r1", "r2", "r9", "c1"]
    board = ["esp32", "helper", *small_parts]
    hx, hy = B.HELPER_AT

    # 1. Everything apart
    mv = {"buttons": (0, 0, 120), "case": (0, 0, 62), "back": (0, 0, -98), "door": (0, -42, -98), "screws": (0, 0, -125)}
    mv.update({g: (0, 0, 18) for g in switches})
    mv["led"] = (52, 10, 80)    # beside the big button, where it can be seen
    mv.update({g: (52, 40, -30) for g in board})
    mv.update({"holder": (0, 0, -38), "cells": (0, 0, -62), "rocker": (0, 32, 62)})
    shot("exploded", ["buttons", "case", "deck", "led", *switches, *board, "holder", "cells", "rocker", "back", "door", "screws"],
         (0.95, -1.25, 0.62), (0, 0, 1), (8, 78, 6), 310, (1550, 1900), {
        "big": ((-18, 100, B.TOP + 10), "buttons"), "small": ((-36, 26, B.TOP + 2), "buttons"), "case": ((-42, 20, 18), "case"),
        "rocker": ((B.ROCKER_AT[0] + 3, B.L + 1, 12), "rocker"), "switch": ((SWITCHES[3][0] - 2, SWITCHES[3][1] - 2, B.DECK_TOP + 3), "switch3"),
        "led": ((B.LED[0] + 3, B.LED[1], B.DECK_TOP + 1), "led"),
        "deck": ((-39, 14, B.DECK_Z + 1), "deck"), "esp32": ((8, 124, PIN_Z), "esp32"), "helper": ((38.5, hy, HELP_Z + 1), "helper"),
        "holder": ((-24, 12, 12), "holder"), "cells": ((-15, 9, 10), "cells"),
        "back": ((-42, 60, 1.5), "back"), "door": ((-20, 2, 2.5), "door"), "screws": ((B.BOSS[1][0], B.BOSS[1][1], 6), "screws"),
    }, mv)

    # 2. Top of the deck, from the front
    tops = {f"switch{i}": ((x, y, B.DECK_TOP + 5), "deck") for i, (x, y) in enumerate(SWITCHES)}
    tops["led"] = ((*B.LED, B.DECK_TOP + 8), "deck")
    tops["tongue"] = ((15, 112, B.DECK_TOP), "deck")
    shot("top", ["deck", "led", "resistors", *switches, "wires", "joints"], (0, -0.0001, 1), (0, 1, 0), (0, 75, 0), 96, (1200, 1920), tops)

    # 3. Underside: all the wires. The battery holder is left out, so they can be seen.
    under = {"rocker": ((B.ROCKER_AT[0], 140, 10), "x"), "esp32": ((0, 134, 15), "x"), "helper": ((36, 88, HELP_Z), "x"), "led": (led_leg("-", UNDER - 1.2), "x"),
             **{f"res {c}": ((a + b) / 2, "x") for c, (a, b) in RESISTORS.items()},
             "batt+": ((20.5, 68, 15), "x"), "batt-": ((13, 68, 15), "x"), "holder": ((-22, 30, 20), "x")}
    under.update({f"switch{i}": (leg(i, True), "x") for i in range(5)})
    for n, path in paths.items():
        for f in range(5, 100, 5):
            under[f"{n}@{f}"] = (path[len(path) * f // 100], "x")
    for i in range(4):
        for sx in (-1, 1):
            under[f"hc{i}{sx}"] = ((sx * B.HOLDER[0] / 2, B.HOLDER_Y + (B.HOLDER[1] if i % 2 else 0), B.HOLDER_Z + B.HOLDER[2]), "x")
    everything = ["deck", "led", "resistors", *switches, *board, "rocker", "joints", "joints_rocker", "wires"]
    shot("under", everything, (0, -0.0001, -1), (0, 1, 0), (0, 76, 0), 96, (1200, 1920), under)

    # 4. The same, close up on the electronics
    close = {f"pin {p}": (c3(p), "x") for p in C3_RIGHT + C3_LEFT}
    close.update({"usb": ((0, 121, 16), "x"), "rocker1": (ROCKER_1, "x"), "rocker2": (ROCKER_2, "x")})
    close.update({f"leg {c}": (led_leg(c, UNDER - 1.2), "x") for c in LED_LEGS})
    close.update({f"res {c}": ((a + b) / 2, "x") for c, (a, b) in RESISTORS.items()})
    close.update({f"row {r}": (hole(r, 1) + Vector((1.1, 0, 0)), "x") for r in range(1, 10)})
    shot("boards", everything, (0, -0.0001, -1), (0, 1, 0), (2, 111, 0), 84, (1600, 1440), close)

    # 5. The little stripboard by itself
    helper = {f"row {r}": (hole(r, 1), "x") for r in range(1, 10)}
    helper.update({f"wire {r} {c}": (hole(r, c), "x") for r in range(1, 10) for c in (5, 6, 7)})
    mid = lambda a, b, c: (hole(a, c) + hole(b, c)) / 2 - Vector((0, 0, 2))
    helper.update({"diode": (mid(1, 4, 1), "x"), "r2": (mid(6, 9, 1), "x"), "r1": (mid(1, 9, 2), "x"), "c1": (mid(6, 9, 3), "x"), "r9": (mid(2, 5, 4), "x")})
    shot("stripboard", ["helper", *small_parts], (0, -0.0001, -1), (0, 1, 0), (hx, hy, 0), 28, (1100, 1150), helper)

    # 6. Finished, with the batteries in, before the back goes on
    inside = {"holder": ((-23, 63, 6), "x"), "cells": ((0, 40, 4), "x"), "esp32": ((2, 138, 16), "x"), "helper": ((36, 92, 18), "x"), "rocker": ((24, 140, 8), "x"),
              "case": ((-41, 100, 3), "x"), "post": ((B.BOSS[2][0], B.BOSS[2][1], 3), "x"), "foot": ((-30, 112, 3.1), "x")}
    shot("inside", ["case", "holder", "cells", "buttons", *everything], (-0.35, -0.55, -1), (0, 1, 0), (0, 76, 12), 190, (1600, 1300), inside)

    with open(os.path.join(OUT, "views.json"), "w", encoding="utf8") as f:
        json.dump(views, f, indent=1)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "assembly.blend"), compress=True)
    print("pictures done")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        import traceback
        traceback.print_exc()
        sys.exit(2)
