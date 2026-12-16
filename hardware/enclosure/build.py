"""Daero's Quiz controller: the 3D-printed enclosure, as a parametric Blender script.

    blender --background --factory-startup --python build.py

Writes print/stl/*.stl (already turned the way they print), controller.blend (the
assembled model) and, with `-- --render`, renders in render/. It checks every
part (closed mesh, no overhang that needs supports) and the assembly (nothing
collides, also with every button fully pressed) and fails if one is wrong.

All sizes are in mm. Assembled axes: x = width, y = length (0 = the end near the
player), z = height (0 = the outside of the back).
"""

import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []

# ------------------------------------------------------------------ bought parts
# Measure yours. These are the numbers to change if something doesn't fit.

SW_BODY = 6.0          # 6x6x5 tactile switch: body side
SW_BODY_H = 3.5        # …body height, without the plunger
SW_H = 5.0             # …height with the plunger (the last "5" in 6x6x5)
SW_CLICK = 0.25        # …how far the plunger moves
SW_LEG_LONG = 6.5      # …leg spacing, one way
SW_LEG_SHORT = 4.5     # …and the other
SW_LEG_HOLE = 1.3

LED_D = 5.0            # 5 mm LED: the dome
LED_RIM = 5.8          # …the rim at its base
LED_H = 8.6            # …height, without the legs
LED_PITCH = 1.27       # …between its four legs
LED_GAP = 0.4          # hole in the case, wider than the dome by this

HOLDER = (48.0, 58.0, 15.0)     # open 3xAA holder, cells side by side (w, l, h)
C3 = (18.0, 22.5, 5.0)          # ESP32-C3 SuperMini
HELPER = (17.78, 22.86, 6.0)    # stripboard with the diode and resistors: 7 x 9 holes
ROCKER_HOLE = (8.7, 13.7)       # KCD11 snap-in rocker switch (w, h of the hole)
ROCKER_BODY = (8.5, 20.0, 13.5)  # …the part behind the wall (w, depth, h)

# ------------------------------------------------------------------ the case

W, L = 84.0, 150.0
CORNER = 12.0
WALL = 2.4
BACK = 3.0             # back plate
FACE = 3.0             # front face
FIT = 0.3              # gap between printed parts that slide into each other

DECK = 2.4             # the inner plate that holds the switches and the LED
TONGUE = 1.6           # the springy tongue under each switch
SLIT = 0.9
DECK_Z = 24.0          # underside of the deck
DECK_TOP = DECK_Z + DECK

TRAVEL = 1.6           # a cap goes down this far, then its rim rests on the deck
PLAY = 0.2             # gap between the cap's post and the switch
CAP_GAP = 0.35         # around a cap, in its hole
CAP_WALL = 1.6
FLANGE = 1.6           # what keeps a cap from falling out
RIM_Z = DECK_TOP + TRAVEL          # bottom of a cap, at rest
FACE_IN = RIM_Z + 0.6 + FLANGE - CAP_GAP - 0.05   # underside of the face
TOP = FACE_IN + FACE
LEDGE = 1.6

BIG = (0.0, 112.0)
BIG_R = 30.0
BIG_PROUD = 10.0       # how far a cap stands out of the face
BIG_TOP = 2.0
SMALL = (32.0, 26.0)
SMALL_R = 5.0
SMALL_PROUD = 4.0
SMALL_TOP = 1.6
# Same order as the answer tiles on the TV: 1 ▲, 2 ◆, 3 ● and 4 ■.
CELLS = [(-20.0, 59.0), (20.0, 59.0), (-20.0, 26.0), (20.0, 26.0)]
LED = (-30.0, 138.0)               # the status LED, in the top left corner, away from the board's aerial

BOSS = [(-35.5, 6.5), (35.5, 6.5), (-35.5, 143.5), (35.5, 143.5)]
BOSS_R = 3.6
SCREW_PILOT = 2.6      # M3 straight into the plastic
SCREW_CLEAR = 3.4
SCREW_HEAD = 6.4

HOLDER_Y = 7.5
HOLDER_Z = DECK_Z - 5.0 - HOLDER[2]
DOOR_Y = 68.0
C3_AT = (0.0, 131.5)
C3_PAD = 3.0
HELPER_AT = (30.0, 94.77)
ROCKER_AT = (24.0, 13.5)           # x, z in the top wall

BIG_LEGS = [(-30, 112), (30, 112), (-14.7, 138), (14.7, 138), (-15.5, 86.3), (15.5, 86.3)]
SMALL_LEGS = [(sx * 33.0, y) for sx in (-1, 1) for y in (13.0, 42.5, 76.0)]

SEG = 96
PROBLEMS = []

# ------------------------------------------------------------------ geometry helpers


def rrect(w, h, r, cx=0.0, cy=0.0, n=SEG // 4):
    """A rounded rectangle, counter-clockwise."""
    r = max(0.01, min(r, w / 2 - 1e-3, h / 2 - 1e-3))
    pts = []
    for k, (sx, sy) in enumerate([(1, 1), (-1, 1), (-1, -1), (1, -1)]):
        ox, oy = cx + sx * (w / 2 - r), cy + sy * (h / 2 - r)
        for i in range(n + 1):
            a = math.pi / 2 * (k + i / n)
            pts.append((ox + r * math.cos(a), oy + r * math.sin(a)))
    return pts


def circle(r, cx=0.0, cy=0.0, n=SEG):
    return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]


def loft(layers, name="part"):
    """A solid through [(z, outline)], every outline with the same number of points."""
    bm = bmesh.new()
    rings = [[bm.verts.new((x, y, z)) for x, y in pts] for z, pts in layers]
    n = len(rings[0])
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def prism(pts, z0, z1):
    return loft([(z0, pts), (z1, pts)])


def box(x0, x1, y0, y1, z0, z1):
    return prism([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], z0, z1)


def cyl(r, x, y, z0, z1, r2=None):
    return loft([(z0, circle(r, x, y)), (z1, circle(r if r2 is None else r2, x, y))])


def _apply(ob, op, tool, keep):
    m = ob.modifiers.new("b", "BOOLEAN")
    m.operation, m.object, m.solver = op, tool, "MANIFOLD"
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    bpy.data.meshes.remove(old)
    if not keep:
        drop(tool)


def drop(ob):
    me = ob.data
    bpy.data.objects.remove(ob)
    if me.users == 0:
        bpy.data.meshes.remove(me)


def add(ob, *tools):
    for t in tools:
        _apply(ob, "UNION", t, False)
    return ob


def cut(ob, *tools):
    for t in tools:
        _apply(ob, "DIFFERENCE", t, False)
    return ob


def common(ob, tool):
    _apply(ob, "INTERSECT", tool, False)
    return ob


def copy(ob, name=None, offset=(0, 0, 0)):
    c = bpy.data.objects.new(name or ob.name, ob.data.copy())
    bpy.context.scene.collection.objects.link(c)
    c.data.transform(Matrix.Translation(offset))
    return c


def volume(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    v = bm.calc_volume() if bm.faces else 0.0
    bm.free()
    return abs(v)


def bounds(ob):
    vs = [v.co for v in ob.data.vertices]
    return [min(v[i] for v in vs) for i in range(3)], [max(v[i] for v in vs) for i in range(3)]


def digit(text, size, x, y, z0, z1):
    cu = bpy.data.curves.new("digit", "FONT")
    cu.body, cu.size, cu.align_x, cu.align_y = text, size, "CENTER", "CENTER"
    cu.extrude = (z1 - z0) / 2
    tmp = bpy.data.objects.new("digit", cu)
    bpy.context.scene.collection.objects.link(tmp)
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(tmp)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("digit", me)
    bpy.context.scene.collection.objects.link(ob)
    lo, hi = bounds(ob)
    me.transform(Matrix.Translation((x - (lo[0] + hi[0]) / 2, y - (lo[1] + hi[1]) / 2, (z0 + z1) / 2)))
    return ob


def symbol(k, x, y, z0, z1, grow=0.0):
    """The answer tiles' shapes: ▲ ◆ ● ■."""
    r = 5.5 + grow
    if k == 0:
        pts = [(x + 1.15 * r * math.cos(a), y - 0.8 + 1.15 * r * math.sin(a)) for a in (math.radians(d) for d in (90, 210, 330))]
    elif k == 1:
        pts = [(x + 1.1 * r, y), (x, y + 1.1 * r), (x - 1.1 * r, y), (x, y - 1.1 * r)]
    elif k == 2:
        pts = circle(0.95 * r, x, y)
    else:
        s = 0.88 * r
        pts = [(x + s, y + s), (x - s, y + s), (x - s, y - s), (x + s, y - s)]
    return prism(pts, z0, z1)


# ------------------------------------------------------------------ the parts


def make_case(number=None):
    """Face and walls in one piece. Prints face down."""
    cx, cy = 0, L / 2
    outer = lambda d: rrect(W - 2 * d, L - 2 * d, CORNER - d, cx, cy)
    case = loft([(BACK, outer(0)), (TOP - 2, outer(0)), (TOP, outer(2))], "case")
    cavity = loft([(BACK - 1, outer(WALL)), (DECK_TOP, outer(WALL)), (DECK_TOP + 0.001, outer(WALL + LEDGE)), (FACE_IN, outer(WALL + LEDGE))])
    cut(case, cavity)
    # Ribs between the buttons: they stiffen the face and hold the deck down.
    ribs = [box(-1.2, 1.2, 14, 71, DECK_TOP, FACE_IN + 0.5), box(-36.5, 36.5, 41.5, 43.5, DECK_TOP, FACE_IN + 0.5), box(-36.5, 36.5, 75, 77, DECK_TOP, FACE_IN + 0.5)]
    add(case, *ribs)
    for x, y in BOSS:
        add(case, cyl(BOSS_R, x, y, BACK, FACE_IN + 0.5))
    for x, y in BOSS:
        cut(case, cyl(SCREW_PILOT / 2, x, y, BACK - 1, BACK + 14))
    # A cap's hole: straight, with a 45° seat underneath for the cap's flange.
    g = CAP_GAP
    cut(case, loft([(FACE_IN - 1, circle(BIG_R + g + 1.2, *BIG)), (FACE_IN, circle(BIG_R + g + 0.2, *BIG)), (FACE_IN + 0.2, circle(BIG_R + g, *BIG)), (TOP + 1, circle(BIG_R + g, *BIG))]))
    for c in CELLS:
        hole = lambda d: rrect(SMALL[0] + 2 * d, SMALL[1] + 2 * d, SMALL_R + d, *c)
        cut(case, loft([(FACE_IN - 1, hole(g + 1.2)), (FACE_IN, hole(g + 0.2)), (FACE_IN + 0.2, hole(g)), (TOP + 1, hole(g))]))
    # The LED stands on the deck and looks out; a funnel guides it in.
    q = (LED_D + LED_GAP) / 2
    cut(case, loft([(FACE_IN - 1, circle(q + 2.2, *LED)), (FACE_IN + 1.2, circle(q, *LED)), (TOP + 1, circle(q, *LED))]))
    rx, rz = ROCKER_AT
    cut(case, box(rx - ROCKER_HOLE[0] / 2, rx + ROCKER_HOLE[0] / 2, L - 8, L + 5, rz - ROCKER_HOLE[1] / 2, rz + ROCKER_HOLE[1] / 2))
    if number:
        cut(case, digit(str(number), 7.5, 0, 7.4, TOP - 0.6, TOP + 1))
    return case


def tongue(deck, sx, sy, along, length, width):
    """A springy tongue under a switch: it gives when a cap is pressed past the click."""
    tip, h = 5.0, width / 2

    def rect(a0, a1, b0, b1, z0, z1):
        return box(sx + a0, sx + a1, sy + b0, sy + b1, z0, z1) if along == "x" else box(sx + b0, sx + b1, sy + a0, sy + a1, z0, z1)

    cut(deck, rect(-tip - SLIT, length, -h - SLIT, h + SLIT, DECK_Z - 1, DECK_TOP - TONGUE))
    for side in (-1, 1):
        b = sorted((side * h, side * (h + SLIT)))
        cut(deck, rect(-tip - SLIT, length, b[0], b[1], DECK_Z - 1, DECK_TOP + 1))
    cut(deck, rect(-tip - SLIT, -tip, -h - SLIT, h + SLIT, DECK_Z - 1, DECK_TOP + 1))
    for a in (-1, 1):
        for b in (-1, 1):
            p = (a * SW_LEG_LONG / 2, b * SW_LEG_SHORT / 2)
            x, y = p if along == "x" else (p[1], p[0])
            cut(deck, cyl(SW_LEG_HOLE / 2, sx + x, sy + y, DECK_Z - 1, DECK_TOP + 1))


def make_deck():
    """Holds every switch, the LED, the board and the battery holder. Prints top down."""
    d = WALL + FIT
    deck = prism(rrect(W - 2 * d, L - 2 * d, CORNER - d, 0, L / 2), DECK_Z, DECK_TOP)
    deck.name = "deck"
    for x, y in BOSS:
        sx, sy = math.copysign(1, x), math.copysign(1, y - L / 2)
        cut(deck, cyl(BOSS_R + 0.5, x, y, DECK_Z - 1, DECK_TOP + 1))
        xs, ys = sorted((x, x + sx * 12)), sorted((y, y + sy * 12))
        cut(deck, box(xs[0], xs[1], ys[0] if sy > 0 else y - 12, ys[1] if sy > 0 else y, DECK_Z - 1, DECK_TOP + 1))
    # Feet down to the back plate: a slammed button pushes on the table, not on the glue.
    for x, y in BIG_LEGS:
        add(deck, cyl(3.5, x, y, BACK + 0.1, DECK_Z + 0.5))
    for x, y in SMALL_LEGS:
        add(deck, cyl(3.0, x, y, BACK + 0.1, DECK_Z + 0.5))
    # Battery holder: glued to the pads, between the ribs.
    top = HOLDER_Z + HOLDER[2]
    for y0, y1 in ((20, 32), (52, 64)):
        add(deck, box(-7, 7, y0, y1, top, DECK_Z + 0.5))
    hx = HOLDER[0] / 2 + 0.4
    y1 = HOLDER_Y + HOLDER[1] + 0.4
    for x0, x1, a, b in (
        (-hx - 1.6, -hx, 46, 52.5),
        (hx, hx + 1.6, 46, 52.5),
        (-8, 8, y1, y1 + 1.6),
        (-8, 8, HOLDER_Y - 2.0, HOLDER_Y - 0.4),
    ):
        add(deck, box(x0, x1, a, b, top - 5, DECK_Z + 0.5))
    # The board: stuck on a pad, its aerial against the far wall.
    add(deck, box(-5, 5, C3_AT[1] - 8, C3_AT[1] + 8, DECK_Z - C3_PAD, DECK_Z + 0.5))
    y = C3_AT[1] + C3[1] / 2 + 0.3
    add(deck, box(-5, 5, y, y + 1.4, DECK_Z - C3_PAD - 2.5, DECK_Z + 0.5))
    tongue(deck, *BIG, "x", 22, 10)
    for c in CELLS:
        tongue(deck, *c, "y", 18, 8)
    # A slot for the LED's legs; its rim rests on both sides.
    cut(deck, box(LED[0] - 0.7, LED[0] + 0.7, LED[1] - 2.5, LED[1] + 2.5, DECK_Z - 1, DECK_TOP + 1))
    return deck


def make_back():
    """Back plate. Prints outside down."""
    plate = lambda d: rrect(W - 2 * d, L - 2 * d, CORNER - d, 0, L / 2)
    back = loft([(0, plate(1)), (1, plate(0)), (BACK, plate(0))], "back")
    ring = loft([(BACK - 0.5, plate(WALL + 0.25)), (BACK + 2.5, plate(WALL + 0.25))])
    cut(ring, prism(plate(WALL + 1.65), BACK - 1, BACK + 3))
    for x, y in BOSS:
        cut(ring, cyl(BOSS_R + 6, x, y, BACK - 1, BACK + 3))
    cut(ring, box(-30, 30, -1, 10, BACK - 1, BACK + 3))
    rx = ROCKER_AT[0]
    cut(ring, box(rx - 7, rx + 7, L - 10, L, BACK - 1, BACK + 3))
    add(back, ring)
    cut(back, door_solid(0.0, -5.0, DOOR_Y, -1))
    for x, y in BOSS:
        cut(back, cyl(SCREW_CLEAR / 2, x, y, -1, BACK + 1))
        cut(back, loft([(-0.5, circle(SCREW_HEAD / 2 + 0.5, x, y)), (0.3, circle(SCREW_HEAD / 2, x, y)), (0.3 + (SCREW_HEAD - SCREW_CLEAR) / 2, circle(SCREW_CLEAR / 2, x, y))]))
    return back


def door_solid(gap, y0, y1, z0):
    """The battery door's shape: wider inside than outside, so it can only slide out."""
    half, over = 25.0, 1.4
    out = lambda h: [(-h, y0), (h, y0), (h, y1 - gap + h - half - over), (-h, y1 - gap + h - half - over)]
    a, b = half - gap, half + over - gap
    z3 = BACK - 0.15 if gap else BACK + 1
    lift = 0.15 if gap else 0.0
    return loft([(z0, out(a)), (0.8 + lift, out(a)), (2.2 + lift, out(b)), (z3, out(b))])


def make_door():
    """Battery door. Prints outside down."""
    door = door_solid(FIT, -1.0, DOOR_Y, 0)
    door.name = "door"
    common(door, loft([(0, rrect(W - 2, L - 2, CORNER - 1, 0, L / 2)), (1, rrect(W, L, CORNER, 0, L / 2)), (BACK, rrect(W, L, CORNER, 0, L / 2))]))
    # A bump that clicks behind the case's wall, and grooves for the thumb.
    z = BACK - 0.15
    ys = (WALL + 0.3, WALL + 0.9, WALL + 1.7, WALL + 3.2)
    bump = loft([(z - 0.5, [(-9, ys[0]), (9, ys[0]), (9, ys[3]), (-9, ys[3])]), (z, [(-9, ys[0]), (9, ys[0]), (9, ys[3]), (-9, ys[3])]), (z + 0.5, [(-9, ys[1]), (9, ys[1]), (9, ys[2]), (-9, ys[2])])])
    add(door, bump)
    for k in range(5):
        cut(door, box(-10, 10, 8 + 3 * k, 9.4 + 3 * k, -1, 0.6))
    return door


def make_big():
    """The big button. Prints top down."""
    top, r, w = TOP + BIG_PROUD, BIG_R, CAP_WALL
    c = lambda q: circle(q, *BIG)
    ch = 4.0
    cap = loft([(RIM_Z, c(r + FLANGE)), (RIM_Z + 0.6, c(r + FLANGE)), (RIM_Z + 0.6 + FLANGE, c(r)), (top - ch, c(r)), (top, c(r - ch))], "big")
    cut(cap, loft([(RIM_Z - 1, c(r - w)), (top - ch - 0.4, c(r - w)), (top - BIG_TOP, c(r - w - ch + BIG_TOP - 0.4))]))
    ribs = []
    for k in range(3):
        a = math.radians(60 * k + 30)
        ux, uy = math.cos(a), math.sin(a)
        q, t = r - w + 0.5, 0.8
        pts = [(BIG[0] + s * q * ux - e * t * uy, BIG[1] + s * q * uy + e * t * ux) for s, e in ((-1, 1), (-1, -1), (1, -1), (1, 1))]
        ribs.append(prism(pts, top - BIG_TOP - 5, top - 1))
    env = loft([(RIM_Z, c(r)), (top - ch, c(r)), (top, c(r - ch))])
    for rib in ribs:
        add(cap, common(rib, copy(env)))
    drop(env)
    tip = DECK_TOP + SW_H + PLAY
    add(cap, loft([(tip, circle(3.0, *BIG)), (top - BIG_TOP - 5, circle(4.0, *BIG)), (top - 1, circle(5.0, *BIG))]))
    return cap


def make_small(k):
    """A small button, with its answer shape sunk in. Prints top down."""
    cx, cy = CELLS[k]
    top, w = TOP + SMALL_PROUD, CAP_WALL
    c = lambda d: rrect(SMALL[0] + 2 * d, SMALL[1] + 2 * d, SMALL_R + d, cx, cy)
    cap = loft([(RIM_Z, c(FLANGE)), (RIM_Z + 0.6, c(FLANGE)), (RIM_Z + 0.6 + FLANGE, c(0)), (top - 1.2, c(0)), (top, c(-1.2))], f"small{k + 1}")
    cut(cap, loft([(RIM_Z - 1, c(-w)), (top - SMALL_TOP - 0.5, c(-w)), (top - SMALL_TOP, c(-w - 0.5))]))
    tip = DECK_TOP + SW_H + PLAY
    add(cap, loft([(tip, circle(2.5, cx, cy)), (top - 1, circle(3.0, cx, cy))]))
    cut(cap, symbol(k, cx, cy, top - 0.6, top + 1))
    return cap


def make_inlay(k):
    """The answer shape on its own: fills the hollow in a second colour."""
    top = TOP + SMALL_PROUD
    ob = symbol(k, *CELLS[k], top - 0.6, top)
    ob.name = f"inlay{k + 1}"
    return ob


# ------------------------------------------------------------------ stand-ins for the bought parts


def mocks():
    """(name, object) for everything that isn't printed. Not exported."""
    out = []
    h = HOLDER
    out.append(("batteries", box(-h[0] / 2, h[0] / 2, HOLDER_Y, HOLDER_Y + h[1], HOLDER_Z, HOLDER_Z + h[2])))
    z = DECK_Z - C3_PAD
    out.append(("esp32", box(-C3[0] / 2, C3[0] / 2, C3_AT[1] - C3[1] / 2, C3_AT[1] + C3[1] / 2, z - C3[2], z)))
    hx, hy = HELPER_AT
    out.append(("helper", box(hx - HELPER[0] / 2, hx + HELPER[0] / 2, hy - HELPER[1] / 2, hy + HELPER[1] / 2, DECK_Z - HELPER[2] - 1, DECK_Z - 0.05)))
    led = cyl(LED_RIM / 2, *LED, DECK_TOP, DECK_TOP + 1.0)
    add(led, cyl(LED_D / 2, *LED, DECK_TOP + 0.9, DECK_TOP + LED_H))
    out.append(("led", led))
    rx, rz = ROCKER_AT
    out.append(("rocker", box(rx - ROCKER_BODY[0] / 2, rx + ROCKER_BODY[0] / 2, L - ROCKER_BODY[1], L + 0.5, rz - ROCKER_BODY[2] / 2, rz + ROCKER_BODY[2] / 2)))
    out.append(("rocker_key", box(rx - 5.25, rx + 5.25, L + 0.02, L + 2.5, rz - 7.5, rz + 7.5)))
    for i, (x, y) in enumerate([BIG] + CELLS):
        sw = box(x - 3, x + 3, y - 3, y + 3, DECK_TOP, DECK_TOP + SW_BODY_H)
        add(sw, cyl(1.75, x, y, DECK_TOP + SW_BODY_H - 0.2, DECK_TOP + SW_H))
        out.append((f"switch{i}", sw))
    for n, ob in out:
        ob.name = n
    return out


# ------------------------------------------------------------------ checks


def check_closed(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bad = [e for e in bm.edges if len(e.link_faces) != 2]
    # Separate shells = a piece that isn't joined to the rest.
    seen, shells = set(), 0
    for f in bm.faces:
        if f.index in seen:
            continue
        shells += 1
        stack = [f]
        seen.add(f.index)
        while stack:
            for e in stack.pop().edges:
                for g in e.link_faces:
                    if g.index not in seen:
                        seen.add(g.index)
                        stack.append(g)
    bm.free()
    if bad:
        PROBLEMS.append(f"{ob.name}: {len(bad)} open or shared edges")
    if shells != 1:
        PROBLEMS.append(f"{ob.name}: {shells} separate pieces")


def overhangs(ob):
    """Area (mm²) facing down at more than 45°, off the bed, as printed: (total, {z: area})."""
    lo = bounds(ob)[0][2]
    at = {}
    for p in ob.data.polygons:
        if p.normal.z < -0.72 and p.center.z > lo + 0.05:
            z = round(p.center.z - lo, 1)
            at[z] = at.get(z, 0) + p.area
    return sum(at.values()), {z: round(a, 1) for z, a in sorted(at.items()) if a > 0.5}


def check_clear(a, b, allow=0.05):
    t = copy(a)
    _apply(t, "INTERSECT", b, True)
    v = volume(t)
    drop(t)
    if v > allow:
        PROBLEMS.append(f"{a.name} and {b.name} overlap by {v:.2f} mm³")


def check_press():
    """Pressing a cap anywhere must click its switch before the rim lands.

    Off centre, the cap tips: the far side rises until its flange meets the face,
    and then the cap turns around that point.
    """
    worst = 0
    rise = 0.1
    cases = [("big", (0, 0), [(BIG_R * 0.95 * math.cos(a), BIG_R * 0.95 * math.sin(a)) for a in (math.radians(10 * i) for i in range(36))], lambda u: BIG_R + FLANGE)]
    hx, hy = SMALL[0] / 2, SMALL[1] / 2
    edge = [(sx * hx * 0.95, t * hy * 0.8) for sx in (-1, 1) for t in (-1, -0.5, 0, 0.5, 1)] + [(t * hx * 0.8, sy * hy * 0.95) for sy in (-1, 1) for t in (-1, -0.5, 0, 0.5, 1)]
    r = SMALL_R + FLANGE
    cases.append(("small", (0, 0), edge, lambda u: abs(u[0]) * (hx + FLANGE - r) + abs(u[1]) * (hy + FLANGE - r) + r))
    for name, sw, points, reach in cases:
        for p in points:
            n = math.hypot(*p)
            u = (p[0] / n, p[1] / n)
            pivot = reach(u)
            press, switch = n + pivot, sw[0] * u[0] + sw[1] * u[1] + pivot
            need = (PLAY + SW_CLICK + rise) * press / switch - rise
            worst = max(worst, need)
            if need > TRAVEL:
                PROBLEMS.append(f"{name}: pressed at {p[0]:.0f},{p[1]:.0f} it needs {need:.2f} mm of {TRAVEL}")
    print(f"press: worst point needs {worst:.2f} mm of {TRAVEL} mm travel")
    for name, length, width in (("big", 22, 10), ("small", 18, 8)):
        d = TRAVEL - PLAY - SW_CLICK
        k = 2800 * width * TONGUE ** 3 / (4 * length ** 3)
        print(f"{name} tongue: {k:.1f} N/mm, gives {d:.2f} mm = {k * d:.1f} N on the switch, strain {150 * TONGUE * d / length ** 2:.2f} %")


# ------------------------------------------------------------------ export

FLIP = Matrix.Rotation(math.pi, 4, "X")


def printable(ob, flip, name):
    p = copy(ob, name)
    if flip:
        p.data.transform(FLIP)
    lo, hi = bounds(p)
    p.data.transform(Matrix.Translation((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])))
    return p


def export(ob, path):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.wm.stl_export(filepath=path, export_selected_objects=True, global_scale=1.0, use_scene_unit=False, apply_modifiers=True)


def test_piece(case, deck):
    """One small button's corner of the case, to try the fit before printing a whole one."""
    x0, x1, y0, y1 = -W / 2 - 1, -1.2, -1, 47.6
    c = copy(case, "test_case")
    common(c, box(x0, x1, y0, 45.2, DECK_Z - 4, TOP + 1))
    d = copy(deck, "test_deck")
    common(d, box(x0, x1 - 0.4, y0, y1 - 0.4, DECK_Z, DECK_TOP + 1))
    # Feet, so the tongue and the wires hang free on the table.
    for x, y in ((-36.5, 24), (-5, 8), (-5, 43), (-34, 43)):
        add(d, cyl(2.4, x, y, DECK_Z - 9, DECK_Z + 0.5))
    rx, rz = ROCKER_AT
    r = copy(case, "test_rocker")
    common(r, box(rx - 10, rx + 5.9, L - WALL, L + 1, BACK + 0.01, DECK_Z - 1))
    r.data.transform(Matrix.Rotation(-math.pi / 2, 4, "X"))
    return c, d, r


# ------------------------------------------------------------------ renders


def render(parts, things, inlays):
    """Pictures for the README and for checking by eye."""
    out = os.path.join(HERE, "render")
    os.makedirs(out, exist_ok=True)
    scene = bpy.context.scene

    def mat(name, rgb, emit=0.0):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        b.inputs["Base Color"].default_value = (*rgb, 1)
        b.inputs["Roughness"].default_value = 0.55
        if emit:
            b.inputs["Emission Color"].default_value = (*rgb, 1)
            b.inputs["Emission Strength"].default_value = emit
        return m

    blue, white, dark = mat("case", (0.04, 0.2, 0.8)), mat("white", (0.8, 0.8, 0.78)), mat("dark", (0.03, 0.03, 0.035))
    grey, green, red = mat("grey", (0.35, 0.37, 0.4)), mat("led", (0.1, 0.8, 0.25), 0.4), mat("red", (0.7, 0.04, 0.03))
    for p in parts:
        p.data.materials.clear()
        p.data.materials.append({"case": blue, "back": blue, "door": dark, "deck": grey}.get(p.name, white))
    for i in inlays:
        i.data.materials.clear()
        i.data.materials.append(dark)
    for t in things:
        t.data.materials.clear()
        t.data.materials.append(red if t.name == "batteries" else green if t.name == "led" else dark)

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = 1400, 1050
    scene.render.image_settings.file_format = "JPEG"
    world = bpy.data.worlds.new("w")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (0.9, 0.92, 0.95, 1)
    bg.inputs[1].default_value = 0.65
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy, sun.data.angle = 2.5, 0.3
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type, cam.data.clip_end = "ORTHO", 5000
    scene.collection.objects.link(cam)
    scene.camera = cam

    everything = [*parts, *inlays, *things]
    by = {o.name: o for o in everything}

    def shot(name, show, look, at, width, moves=None, light=(-0.4, -0.5, 1)):
        moves = moves or {}
        for o in everything:
            o.hide_render = o.name not in show
            o.location = moves.get(o.name, (0, 0, 0))
        d = Vector(look).normalized()
        cam.location = Vector(at) + d * 1000
        cam.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
        cam.data.ortho_scale = width
        sun.rotation_euler = Vector(light).to_track_quat("Z", "Y").to_euler()
        scene.render.filepath = os.path.join(out, name + ".jpg")
        bpy.ops.render.render(write_still=True)
        for o in everything:
            o.location = (0, 0, 0)

    caps = ["big", "small1", "small2", "small3", "small4", "inlay1", "inlay2", "inlay3", "inlay4"]
    shot("front", ["case", "back", "door", "rocker", "rocker_key", "led", *caps], (0.55, -0.9, 1.15), (0, 75, 12), 215)
    shot("back", ["case", "back", "door", "rocker", "rocker_key"], (-0.5, -0.8, -1.1), (0, 75, 15), 215, light=(0.3, -0.5, -1))
    shot("inside_case", ["case"], (0.3, -0.5, -1), (0, 75, 15), 205, light=(0.3, -0.5, -1))
    shot("caps_under", ["big", "small1", "small2", "small3", "small4"], (0.3, -0.5, -1), (0, 78, 35), 170, light=(0.3, -0.5, -1))
    # Cut in half along the length, through the big switch, and through a small one.
    for name, x in (("section_big", 0.0), ("section_small", CELLS[0][0])):
        halves = []
        for o in everything:
            h = copy(o, "cut")
            h.data.materials.append(o.data.materials[0]) if not h.data.materials else None
            common(h, box(x - 200, x, -50, 250, -50, 200))
            halves.append(h)
        for o in everything:
            o.hide_render = True
        d = Vector((1, 0, 0))
        cam.location = Vector((x, 75, 21)) + d * 1000
        cam.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
        cam.rotation_euler = Matrix(((0, 0, 1), (1, 0, 0), (0, 1, 0))).to_euler()
        cam.data.ortho_scale = 160
        scene.render.resolution_y = 520
        sun.rotation_euler = Vector((1, -0.3, 0.6)).to_track_quat("Z", "Y").to_euler()
        scene.render.filepath = os.path.join(out, name + ".jpg")
        bpy.ops.render.render(write_still=True)
        for h in halves:
            drop(h)


# ------------------------------------------------------------------ main


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    out = os.path.join(HERE, "print", "stl")
    os.makedirs(out, exist_ok=True)

    case, deck, back, door, big = make_case(), make_deck(), make_back(), make_door(), make_big()
    smalls = [make_small(k) for k in range(4)]
    inlays = [make_inlay(k) for k in range(4)]
    parts = [case, deck, back, door, big, *smalls]
    things = [o for _, o in mocks()]

    for p in parts + inlays:
        check_closed(p)
    for i, a in enumerate(parts):
        for b in parts[i + 1:]:
            check_clear(a, b)
        for b in things:
            check_clear(a, b)
    for i, a in enumerate(things):
        for b in things[i + 1:]:
            if {a.name, b.name} != {"rocker", "rocker_key"}:
                check_clear(a, b)
    switches = [o for o in things if o.name.startswith("switch")]
    for cap in [big, *smalls]:
        down = copy(cap, cap.name + " pressed", (0, 0, -TRAVEL + 0.01))
        for b in [case, deck, *(o for o in things if o not in switches)]:
            check_clear(down, b)
        # The switch's body may never be touched: only its plunger.
        for (x, y) in [BIG] + CELLS:
            body = box(x - 3, x + 3, y - 3, y + 3, DECK_TOP - 1.2, DECK_TOP + SW_BODY_H - 1.2)
            body.name = "switch body"
            check_clear(down, body)
            drop(body)
        drop(down)
    check_press()

    plan = [(case, True, "case"), (deck, True, "deck"), (back, False, "back"), (door, False, "door"), (big, True, "button_big")]
    plan += [(s, True, f"button_{n}") for s, n in zip(smalls, ("1_triangle", "2_diamond", "3_circle", "4_square"))]
    tc, td, tr = test_piece(case, deck)
    plan += [(tc, True, "test_case"), (td, True, "test_deck"), (tr, False, "test_power_switch")]
    for f in os.listdir(out):
        if f.endswith(".stl"):
            os.remove(os.path.join(out, f))
    for ob, flip, name in plan:
        p = printable(ob, flip, name)
        check_closed(p)
        lo, hi = bounds(p)
        size = [hi[i] - lo[i] for i in range(3)]
        area, where = overhangs(p)
        print(f"{name:18s} {size[0]:6.1f} x {size[1]:6.1f} x {size[2]:5.1f} mm  {volume(p) / 1000:6.1f} cm3  overhang {area:6.1f} mm2 {where if area else ''}")
        if max(size) > 250:
            PROBLEMS.append(f"{name} doesn't fit the A1's bed")
        export(p, os.path.join(out, name + ".stl"))
        drop(p)
    for k, (s, i) in enumerate(zip(smalls, inlays)):
        # In the same place as its button, so the two load as one object.
        p = copy(i)
        p.data.transform(FLIP)
        q = copy(s)
        q.data.transform(FLIP)
        lo, hi = bounds(q)
        p.data.transform(Matrix.Translation((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])))
        export(p, os.path.join(out, f"inlay_{k + 1}.stl"))
        drop(p)
        drop(q)
    for n in range(1, 7):
        c = make_case(n)
        check_closed(c)
        p = printable(c, True, f"case_seat_{n}")
        export(p, os.path.join(out, f"case_seat_{n}.stl"))
        drop(p)
        drop(c)
    for t in (tc, td, tr):
        drop(t)

    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = 0.001
    bpy.context.scene.unit_settings.length_unit = "MILLIMETERS"
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "controller.blend"), compress=True)

    if "--render" in ARGS:
        cut(case, digit("3", 7.5, 0, 7.4, TOP - 0.6, TOP + 1))
        render(parts, things, inlays)

    if PROBLEMS:
        print("\nPROBLEMS:")
        for p in PROBLEMS:
            print(" -", p)
        sys.exit(1)
    print("\nAll checks passed.")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        import traceback
        traceback.print_exc()
        sys.exit(2)
