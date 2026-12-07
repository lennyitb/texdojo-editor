"""Compare reverse-sync methods against text-matched ground truth.
A: synctex CLI (reference parser, what Skim/Zathura use)
B: LaTeX Workshop's synctex.js backward algorithm (emulated from its source)
C: innermost hbox + nearest leaf record to the left of the click (geometry only)
"""
import json, re, subprocess, sys, collections, statistics

syn_path, pdf, truth_path, main_tex = sys.argv[1:5]
samples = json.load(open(truth_path))
lines = open(syn_path, encoding="utf-8", errors="replace").read().split("\n")
UNIT = 65781.76

files = {}
pages = collections.defaultdict(list)       # page -> list of leaf elements (LW style)
hboxes = collections.defaultdict(list)      # page -> list of hboxes with their leaf children
stack = []
page = None
pat_box = re.compile(r"^([\[\(])(\d+),(\d+):(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)")
pat_el = re.compile(r"^(.)(\d+),(\d+):(-?\d+),(-?\d+)(?::(-?\d+))?")
for ln in lines:
    if ln.startswith("Input:"):
        _, n, p = ln.split(":", 2); files[int(n)] = p; continue
    m = re.match(r"^\{(\d+)$", ln)
    if m:
        page = int(m.group(1)); stack = []; continue
    if re.match(r"^\}\d+$", ln):
        page = None; continue
    if page is None:
        continue
    m = pat_box.match(ln)
    if m:
        kind, tag, line, x, y, w, h, d = m.groups()
        box = dict(kind=kind, tag=int(tag), line=int(line), x=int(x) / UNIT, y=int(y) / UNIT,
                   w=int(w) / UNIT, h=int(h) / UNIT, d=int(d) / UNIT, kids=[], page=page)
        stack.append(box)
        if kind == "(":
            hboxes[page].append(box)
        continue
    if ln in ("]", ")"):
        if stack: stack.pop()
        continue
    m = pat_el.match(ln)
    if m and stack:
        t, tag, line, x, y, w = m.groups()
        parent = stack[-1]
        el = dict(type=t, tag=int(tag), line=int(line), x=int(x) / UNIT, y=int(y) / UNIT,
                  w=(int(w) / UNIT) if w else None, ph=parent["h"])
        pages[page].append(el)
        parent["kids"].append(el)

main_tag = [k for k, v in files.items() if v.endswith(main_tex)][0]

def method_lw(pg, x, y):
    # iteration order: files in insertion order, then line ascending, then elements in order
    els = [e for e in pages[pg] if e["type"] not in ("k", "r")]
    order = {t: i for i, t in enumerate(files)}
    els.sort(key=lambda e: (order[e["tag"]], e["line"]))  # stable: keeps document order within a line
    best = None; rect_b = (0, 2e16, 0, 2e16); dist_b = 2e16  # top,bottom,left,right
    for e in els:
        top = e["y"] - e["ph"]; bottom = e["y"]; left = e["x"]
        right = left + e["w"] if e["w"] else left
        r = (top, bottom, left, right)
        cx, cy = (left + right) / 2, (bottom + top) / 2
        dist = ((cx - x) ** 2 + (cy - y) ** 2) ** 0.5
        inc = lambda a, b: a[2] <= b[2] and a[3] >= b[3] and a[1] >= b[1] and a[0] <= b[0]
        if inc(rect_b, r) or (dist < dist_b and not inc(r, rect_b)):
            best = e; rect_b = r; dist_b = dist
    return (best["tag"], best["line"]) if best else (None, None)

def method_cli(pg, x, y):
    out = subprocess.run(["synctex", "edit", "-o", f"{pg}:{x}:{y}:{pdf}"], capture_output=True, text=True).stdout
    mi = re.search(r"^Input:(.*)$", out, re.M); ml = re.search(r"^Line:(\d+)", out, re.M)
    if not mi: return (None, None)
    tag = [k for k, v in files.items() if v == mi.group(1).strip()]
    return (tag[0] if tag else -1, int(ml.group(1)))

def method_inner(pg, x, y):
    cands = [b for b in hboxes[pg] if b["x"] <= x <= b["x"] + b["w"] and b["y"] - b["h"] - 1 <= y <= b["y"] + b["d"] + 1]
    if not cands: return (None, None)
    box = min(cands, key=lambda b: b["w"] * (b["h"] + b["d"]))
    leaves = [e for e in box["kids"] if e["type"] in ("x", "g", "$", "k")]
    left = [e for e in leaves if e["x"] <= x]
    pick = max(left, key=lambda e: e["x"]) if left else (min(leaves, key=lambda e: e["x"]) if leaves else None)
    if pick is None: return (box["tag"], box["line"])
    return (pick["tag"], pick["line"])

results = collections.defaultdict(list)
for s in samples:
    for name, fn in (("cli", method_cli), ("lw", method_lw), ("inner", method_inner)):
        tag, line = fn(s["page"], s["x"], s["y"])
        if tag == main_tag:
            err = abs(line - s["true_line"])
        else:
            err = None  # wrong file or nothing
        results[name].append(dict(s, pred=line, tag=tag, err=err))

json.dump(results, open("/tmp/st/results.json", "w"))
for name, rs in results.items():
    errs = [r["err"] for r in rs]
    ok = [e for e in errs if e is not None]
    wrongfile = sum(1 for e in errs if e is None)
    n = len(errs)
    def pct(c): return f"{100 * c / n:.0f}%"
    print(f"{name:6s} n={n} exact={pct(sum(e == 0 for e in ok))} <=2={pct(sum(e <= 2 for e in ok))} "
          f">10={pct(sum(e > 10 for e in ok))} >30={pct(sum(e > 30 for e in ok))} wrongfile/none={pct(wrongfile)} "
          f"median={statistics.median(ok) if ok else '-'} max={max(ok) if ok else '-'}")

def method_glue(pg, x, y):
    cands = [b for b in hboxes[pg] if b["x"] <= x <= b["x"] + b["w"] and b["y"] - b["h"] - 1 <= y <= b["y"] + b["d"] + 1]
    if not cands: return (None, None)
    box = min(cands, key=lambda b: b["w"] * (b["h"] + b["d"]))
    # line boxes can be nested (inline math, \qty): climb to the enclosing paragraph line if this box has no glue
    g = [e for e in box["kids"] if e["type"] == "g"]
    if not g:
        bigger = [b for b in cands if b is not box and any(e["type"] == "g" for e in b["kids"])]
        if bigger:
            box = min(bigger, key=lambda b: b["w"] * (b["h"] + b["d"]))
            g = [e for e in box["kids"] if e["type"] == "g"]
    if not g: return (box["tag"], box["line"])
    left = [e for e in g if e["x"] <= x]
    pick = max(left, key=lambda e: e["x"]) if left else min(g, key=lambda e: e["x"])
    return (pick["tag"], pick["line"])

rs = []
for s in samples:
    tag, line = method_glue(s["page"], s["x"], s["y"])
    rs.append(abs(line - s["true_line"]) if tag == main_tag else None)
ok = [e for e in rs if e is not None]; n = len(rs)
print(f"glue   n={n} exact={100*sum(e==0 for e in ok)/n:.0f}% <=2={100*sum(e<=2 for e in ok)/n:.0f}% >10={100*sum(e>10 for e in ok)/n:.0f}% >30={100*sum(e>30 for e in ok)/n:.0f}% none={100*(n-len(ok))/n:.0f}% max={max(ok)}")
