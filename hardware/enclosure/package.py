"""Turns print/stl/*.stl into ready-to-print Bambu Studio projects for the A1.

    python package.py            (after build.py; needs Bambu Studio installed)

One .3mf per plate in print/, with the parts laid out, the A1 and filament
presets chosen, and already sliced once (so a part that can't be printed fails
here, not at the printer).
"""

import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
STL = os.path.join(HERE, "print", "stl")
OUT = os.path.join(HERE, "print")
BAMBU = os.environ.get("BAMBU_STUDIO", r"C:\Program Files\Bambu Studio")
PRESETS = os.path.join(BAMBU, "resources", "profiles", "BBL")

MACHINE = "Bambu Lab A1 0.4 nozzle"
PROCESS = "0.20mm Standard @BBL A1"
BASIC = "Bambu PLA Basic @BBL A1"

SEATS = {1: ("blue", "#3E8EF7"), 2: ("orange", "#F76B15"), 3: ("purple", "#8E4EC6"), 4: ("cyan", "#12B5CB"), 5: ("pink", "#E93D82"), 6: ("yellow", "#E2A400")}
SMALL = [(f"button_{n}_{s}", f"inlay_{n}") for n, s in ((1, "triangle"), (2, "diamond"), (3, "circle"), (4, "square"))]


def plates():
    """name -> (filaments [(preset, colour)], [(x, y, [(stl, filament number)])])"""
    out = {
        "0_test_fit": (
            [(BASIC, "#8A8F98")],
            [(100, 128, [("test_case", 1)]), (150, 128, [("test_deck", 1)]), (100, 85, [("button_3_circle", 1)]), (145, 88, [("test_power_switch", 1)])],
        ),
        "2_deck": ([(BASIC, "#FFFFFF")], [(128, 128, [("deck", 1)])]),
        "3_buttons": (
            [(BASIC, "#FFFFFF"), (BASIC, "#101010")],
            [(88, 128, [("button_big", 1)])] + [(143 + 41 * (i % 2), 145 - 35 * (i // 2), [(b, 1), (s, 2)]) for i, (b, s) in enumerate(SMALL)],
        ),
    }
    for n, (name, colour) in SEATS.items():
        out[f"1_case_seat{n}_{name}"] = ([(BASIC, colour)], [(54, 128, [(f"case_seat_{n}", 1)]), (144, 128, [("back", 1)]), (218, 128, [("door", 1)])])
    return out


def read_stl(name):
    with open(os.path.join(STL, name + ".stl"), "rb") as f:
        data = f.read()
    count = struct.unpack_from("<I", data, 80)[0]
    index, verts, tris = {}, [], []
    for i in range(count):
        v = struct.unpack_from("<12f", data, 84 + 50 * i)[3:]
        t = []
        for k in range(3):
            p = tuple(round(c, 5) for c in v[3 * k:3 * k + 3])
            if p not in index:
                index[p] = len(verts)
                verts.append(p)
            t.append(index[p])
        if len(set(t)) == 3:
            tris.append(t)
    return verts, tris


def write_3mf(path, items, settings):
    """A 3MF where the pieces of one item load as one object with several parts."""
    objects, build, config, placed, oid = [], [], [], [], 1
    for x, y, pieces in items:
        ids = []
        for name, _ in pieces:
            verts, tris = read_stl(name)
            vs = "".join(f'<vertex x="{a}" y="{b}" z="{c}"/>' for a, b, c in verts)
            ts = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris)
            objects.append(f'<object id="{oid}" type="model"><mesh><vertices>{vs}</vertices><triangles>{ts}</triangles></mesh></object>')
            ids.append(oid)
            oid += 1
        objects.append(f'<object id="{oid}" type="model"><components>' + "".join(f'<component objectid="{i}"/>' for i in ids) + "</components></object>")
        build.append(f'<item objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {x} {y} 0" printable="1"/>')
        parts = "".join(
            f'<part id="{i}" subtype="normal_part"><metadata key="name" value="{n}"/><metadata key="extruder" value="{e}"/></part>' for i, (n, e) in zip(ids, pieces)
        )
        config.append(f'<object id="{oid}"><metadata key="name" value="{pieces[0][0]}"/><metadata key="extruder" value="{pieces[0][1]}"/>{parts}</object>')
        placed.append(f'<model_instance><metadata key="object_id" value="{oid}"/><metadata key="instance_id" value="0"/><metadata key="identify_id" value="{100 + oid}"/></model_instance>')
        oid += 1
    config.append(f'<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/><metadata key="locked" value="false"/>{"".join(placed)}</plate>')
    head = '<?xml version="1.0" encoding="UTF-8"?>\n'
    model = (
        head
        + '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">'
        + '<metadata name="Application">BambuStudio-02.00.00.00</metadata><metadata name="BambuStudio:3mfVersion">1</metadata>'
        + f'<resources>{"".join(objects)}</resources><build>{"".join(build)}</build></model>'
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        z.writestr("_rels/.rels", head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        z.writestr("3D/3dmodel.model", model)
        z.writestr("Metadata/project_settings.config", settings)
        z.writestr("Metadata/model_settings.config", head + f'<config>{"".join(config)}</config>')


def preset(kind, name, **changes):
    """A Bambu preset with everything it inherits written out."""
    with open(os.path.join(PRESETS, kind, name + ".json"), encoding="utf8") as f:
        own = json.load(f)
    flat = preset(kind, own["inherits"]) if own.get("inherits") else {}
    for inc in own.get("include", []):
        flat.update({k: v for k, v in preset(kind, inc).items() if k not in ("name", "type", "from", "instantiation")})
    flat.update(own)
    flat.pop("inherits", None)
    flat.pop("include", None)
    flat.update(changes)
    return flat


def main():
    exe = os.path.join(BAMBU, "bambu-studio.exe")
    only = sys.argv[1:]
    tmp = tempfile.mkdtemp(prefix="dq3mf")

    def save(name, data):
        path = os.path.join(tmp, name)
        with open(path, "w", encoding="utf8") as f:
            json.dump(data, f)
        return path

    failed = False
    try:
        machine = save("machine.json", preset("machine", MACHINE))
        # Three walls: the case takes slams, and the switch tongues are all wall.
        process = save("process.json", preset("process", PROCESS, wall_loops="3"))
        for name, (filaments, items) in plates().items():
            if only and not any(name.startswith(o) for o in only):
                continue
            src, dst = os.path.join(tmp, name + "_src.3mf"), os.path.join(OUT, name + ".3mf")
            fs = [save(f"{name}_f{i}.json", preset("filament", p, default_filament_colour=[c])) for i, (p, c) in enumerate(filaments)]
            if os.path.exists(dst):
                os.remove(dst)

            def bambu(target, source, *more):
                cmd = [exe, "--curr-bed-type", "Textured PEI Plate", *more, "--slice", "0", "--export-3mf", target, source]
                return subprocess.run(cmd, capture_output=True, text=True, cwd=tmp, timeout=600)

            # A project needs its settings file (Bambu Studio crashes without one), and only Bambu
            # Studio can write it: take it from a throwaway project with the same presets.
            first = os.path.join(tmp, name + "_settings.3mf")
            colours = ";".join(c for _, c in filaments)
            r = bambu(first, os.path.join(STL, "test_power_switch.stl"), "--load-settings", f"{machine};{process}", "--load-filaments", ";".join(fs), "--filament-colour", colours)
            if r.returncode == 0:
                with zipfile.ZipFile(first) as z:
                    settings = z.read("Metadata/project_settings.config")
                write_3mf(src, items, settings)
                r = bambu(dst, src)
            ok = r.returncode == 0 and os.path.exists(dst)
            print(f"{name:24s} {'ok' if ok else 'FAILED ' + str(r.returncode)} {summary(dst) if ok else (r.stdout + r.stderr)[-1500:]}")
            failed |= not ok
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(1 if failed else 0)


def summary(path):
    """Time, weight and the slicer's own warnings, read back from the sliced file."""
    import re

    with zipfile.ZipFile(path) as z:
        text = z.read("Metadata/slice_info.config").decode("utf8")
    meta = dict(re.findall(r'<metadata key="(\w+)" value="([^"]*)"', text))
    minutes = round(float(meta.get("prediction", 0)) / 60)
    used = ", ".join(f"{g} g" for g in re.findall(r'used_g="([\d.]+)"', text))
    warn = [w for w in re.findall(r'<warning msg="([^"]*)"', text) if "timelapse" not in w]
    return f"{minutes // 60} h {minutes % 60:02d} min, {used}, supports: {meta.get('support_used')}, warnings: {warn or 'none'}"


if __name__ == "__main__":
    main()
