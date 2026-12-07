"""Ground truth: map PDF words to source lines via unique 4-gram text matching.
Output: JSON list of samples {page, x, y, word, true_line, env}."""
import json, re, sys
import pymupdf

pdf, tex, out = sys.argv[1:4]
src = open(tex, encoding="utf-8").read().split("\n")

def norm(w):
    w = w.lower()
    w = re.sub(r"[^a-z]", "", w)
    return w

# source tokens with line numbers (1-based)
toks = []
envstack = []
line_env = {}
for i, line in enumerate(src, 1):
    code = re.sub(r"(?<!\\)%.*", "", line)
    for m in re.finditer(r"\\(begin|end)\{([^}]*)\}", code):
        if m.group(1) == "begin":
            envstack.append(m.group(2))
        elif envstack:
            # pop to matching
            if m.group(2) in envstack:
                while envstack and envstack.pop() != m.group(2):
                    pass
    line_env[i] = "/".join(envstack) or "-"
    code = re.sub(r"\\[A-Za-z@]+\*?", " ", code)  # drop command names
    for w in re.findall(r"[A-Za-z]+(?:['’][A-Za-z]+)?", code):
        n = norm(w)
        if len(n) >= 2:
            toks.append((n, i))

N = 4
index = {}
for k in range(len(toks) - N + 1):
    key = tuple(t[0] for t in toks[k:k + N])
    index.setdefault(key, []).append(k)

doc = pymupdf.open(pdf)
samples = []
for pno, page in enumerate(doc, 1):
    words = page.get_text("words", flags=0)  # ligatures expanded
    seq = []
    for (x0, y0, x1, y1, w, b, l, wn) in words:
        n = norm(w)
        if len(n) >= 2:
            seq.append((n, (x0 + x1) / 2, (y0 + y1) / 2, w))
    for k in range(len(seq) - N + 1):
        key = tuple(s[0] for s in seq[k:k + N])
        hits = index.get(key)
        if hits and len(hits) == 1:
            ln = toks[hits[0]][1]
            n, x, y, w = seq[k]
            before = [s[3] for s in seq[max(0, k - 3):k]]
            after = [s[3] for s in seq[k + 1:k + 4]]
            samples.append(dict(page=pno, x=round(x, 2), y=round(y, 2), word=w,
                                true_line=ln, env=line_env.get(ln, "-"), before=before, after=after))
json.dump(samples, open(out, "w"))
print(len(samples), "samples")
