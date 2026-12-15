// Document classes in the editor: the class API, and the workshop shown while a class
// document is open (specimen and variant pickers over the preview, problems that jump to
// the .cls line, Compare, Use in document…, the GitHub link and agents' release requests).

import type { Bridge, ClassInfo, DocClass, DocumentInfo, SpecimenInfo, SpecimenResult } from "../shared/types.js";
import { renderThumb } from "./pdf.js";

const enc = encodeURIComponent;

/** The class routes, typed. */
export function classApi(td: Bridge) {
  const get = <T>(path: string) => td.classApi<T>({ method: "GET", path });
  const post = <T>(path: string, body?: unknown) => td.classApi<T>({ method: "POST", path, body });
  return {
    list: () => get<ClassInfo[]>("/classes"),
    info: (n: string) => get<ClassInfo>(`/classes/${enc(n)}`),
    create: (name: string, from?: string, github = false) => post<ClassInfo>("/classes", { name, from, github }),
    link: (url: string, name?: string) => post<ClassInfo>("/classes/link", { url, name: name || undefined }),
    github: (n: string, repo?: string) => post<ClassInfo["github"]>(`/classes/${enc(n)}/github`, { repo: repo || undefined }),
    unlink: (n: string) => td.classApi<null>({ method: "DELETE", path: `/classes/${enc(n)}/github` }),
    sync: (n: string) => post<ClassInfo["github"]>(`/classes/${enc(n)}/github/sync`),
    resolve: (n: string, take: "ours" | "theirs" | "markers") => post<ClassInfo["github"]>(`/classes/${enc(n)}/github/resolve`, { take }),
    release: (n: string, version: string, commit?: string) => post<ClassInfo>(`/classes/${enc(n)}/release`, { version, commit }),
    dismiss: (n: string, rid: string) => td.classApi<null>({ method: "DELETE", path: `/classes/${enc(n)}/release-requests/${enc(rid)}` }),
    specimens: (n: string) => get<SpecimenInfo[]>(`/classes/${enc(n)}/specimens`),
    build: (n: string, specimens: string[], variants: string[]) => post<SpecimenResult[]>(`/classes/${enc(n)}/specimens/build`, { specimens, variants }),
    results: (n: string) => get<SpecimenResult[]>(`/classes/${enc(n)}/specimens/results`),
    docClasses: (id: string) => get<DocClass[]>(`/documents/${enc(id)}/classes`),
    use: (id: string, name: string, ref?: string, documentclass = true) => post<DocClass[]>(`/documents/${enc(id)}/classes`, { name, ref, documentclass }),
    update: (id: string, name?: string) => post<DocClass[]>(`/documents/${enc(id)}/classes/update`, { name }),
  };
}

export type ClassClient = ReturnType<typeof classApi>;

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | undefined | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
};

/** A traffic cone, for the CLASS badge and the explorer. */
export function cone(size = 14): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("width", String(size));
  s.setAttribute("height", String(size));
  s.setAttribute("aria-hidden", "true");
  s.classList.add("cone");
  s.innerHTML =
    '<path d="M6.6 1.5h2.8l3.6 11H3z" fill="#f59e0b"/><path d="M5.6 5.5h4.8l.8 2.5H4.8zM4.3 9.6h7.4l.7 2.1H3.6z" fill="#fff"/><rect x="1.5" y="12.5" width="13" height="2" rx=".6" fill="#b45309"/>';
  return s;
}

/** Problems as one short line. */
export function problemSummary(r: SpecimenResult | undefined): string {
  if (!r) return "not built";
  const p: string[] = [];
  if (!r.ok) p.push("failed");
  if (r.errors.length) p.push(`${r.errors.length} error${r.errors.length > 1 ? "s" : ""}`);
  if (r.warnings.length) p.push(`${r.warnings.length} warning${r.warnings.length > 1 ? "s" : ""}`);
  if (r.boxes.length) p.push(`${r.boxes.length} bad box${r.boxes.length > 1 ? "es" : ""}`);
  const sk = r.skipped?.length ?? 0;
  if (sk) p.push(`${sk} part${sk > 1 ? "s" : ""} skipped`);
  return p.length ? p.join(" · ") : `${r.pages} page${r.pages === 1 ? "" : "s"}, clean`;
}

export interface WorkshopHost {
  td: Bridge;
  doc(): DocumentInfo | null;
  message(text: string, kind?: "info" | "error"): void;
  /** Shows a specimen's PDF in the preview (null clears it). */
  showPdf(bytes: Uint8Array | null): Promise<void>;
  /** The preview is on the specimen tab. */
  onSpecimenTab(): boolean;
  pickSpecimenTab(): void;
  openFile(path: string, line: number): void;
  save(): Promise<boolean>;
  askClaude(prompt: string): Promise<void>;
  rerender(): void;
}

/** What a class document shows while it is open. */
export class Workshop {
  info: ClassInfo | null = null;
  shelf: SpecimenInfo[] = [];
  results: SpecimenResult[] = [];
  specimen = "";
  variant = "base";
  building = false;
  readonly bar: HTMLElement;
  readonly api: ClassClient;
  private loadedFor = "";
  /** built_at of the newest result already followed. */
  private seen = "";

  constructor(private host: WorkshopHost) {
    this.api = classApi(host.td);
    this.bar = h("div", { id: "specimen-bar", class: "specimen-bar", hidden: true });
  }

  get name(): string | null {
    const d = this.host.doc();
    return d && d.kind === "class" ? d.slug : null;
  }

  /** Loads the class's info, shelf and last results; called on open and after each save. */
  async load(force = false) {
    const n = this.name;
    if (!n) {
      this.info = null;
      this.loadedFor = "";
      this.render();
      return;
    }
    if (this.loadedFor !== n) {
      this.seen = "";
      this.specimen = "";
      this.variant = "base";
    }
    try {
      const [info, shelf, results] = await Promise.all([this.api.info(n), force || this.loadedFor !== n || !this.shelf.length ? this.api.specimens(n) : Promise.resolve(this.shelf), this.api.results(n)]);
      this.info = info;
      this.shelf = shelf;
      this.results = results;
      this.loadedFor = n;
      // No picker: the preview follows the newest build, whoever ran it (you or Claude).
      const newest = this.newest();
      if (newest && newest.built_at > this.seen) {
        this.seen = newest.built_at;
        if (!this.building) this.specimen = newest.specimen;
      }
      if (!this.specimen) this.specimen = info.specimens[0] ?? shelf[0]?.name ?? "two-column-paper";
      if (!info.variants.some((v) => v.name === this.variant)) this.variant = "base";
    } catch (e) {
      this.host.message(`Could not load the class: ${(e as Error).message}`, "error");
    }
    this.render();
  }

  /** The most recently built specimen in the current variant. */
  newest(): SpecimenResult | undefined {
    return this.results.filter((r) => r.variant === this.variant).sort((a, b) => b.built_at.localeCompare(a.built_at))[0];
  }

  result(specimen = this.specimen, variant = this.variant): SpecimenResult | undefined {
    return this.results.find((r) => r.specimen === specimen && r.variant === variant);
  }

  /** Puts the current specimen in the preview, building it first when it never was. */
  async show(buildIfMissing = true) {
    const n = this.name;
    if (!n || !this.specimen) return;
    const bytes = await this.host.td.specimenPdf(n, this.variant, this.specimen).catch(() => null);
    if (!bytes && buildIfMissing && !this.building) return void this.build();
    await this.host.showPdf(bytes);
    this.render();
  }

  /** Builds specimens (the current one by default) and shows the current one. */
  async build(specimens = [this.specimen], variants = [this.variant]) {
    const n = this.name;
    if (!n || this.building) return;
    this.building = true;
    document.body.classList.add("specimen-building");
    this.render();
    const what = specimens.length === 1 ? specimens[0] : `${specimens.length} specimens`;
    this.host.message(`Building ${what}${variants.length === 1 && variants[0] !== "base" ? ` [${variants[0]}]` : variants.length > 1 ? ` in ${variants.length} variants` : ""}…`);
    try {
      const rs = await this.api.build(n, specimens, variants);
      for (const r of rs) {
        this.results = this.results.filter((x) => !(x.specimen === r.specimen && x.variant === r.variant));
        this.results.push(r);
        if (r.built_at > this.seen) this.seen = r.built_at;
      }
      const bad = rs.filter((r) => !r.ok).length;
      const secs = rs.reduce((a, r) => a + r.seconds, 0);
      const cur = rs.find((r) => r.specimen === this.specimen && r.variant === this.variant);
      this.host.message(rs.length === 1 && cur ? `${cur.specimen}: ${problemSummary(cur)} (${cur.seconds.toFixed(1)} s)` : `Built ${rs.length} in ${secs.toFixed(1)} s${bad ? `, ${bad} failed` : ""}`, bad ? "error" : "info");
    } catch (e) {
      this.host.message(`Specimen build: ${(e as Error).message}`, "error");
    } finally {
      this.building = false;
      document.body.classList.remove("specimen-building");
    }
    if (this.host.onSpecimenTab()) await this.show(false);
    this.render();
  }

  pick(specimen?: string, variant?: string) {
    if (specimen) this.specimen = specimen;
    if (variant) this.variant = variant;
    this.host.pickSpecimenTab();
  }

  /** The first problem in the class (or the specimen), opened at its line. */
  jumpToProblem() {
    const r = this.result();
    const p = [...(r?.errors ?? []), ...(r?.skipped ?? []), ...(r?.warnings ?? []), ...(r?.boxes ?? [])].find((x) => x.at && /:\d+$/.test(x.at));
    if (!p) return this.host.message(r ? "No problem with a line in this class" : "Not built yet");
    const [, file, line] = p.at!.match(/^(.*):(\d+)$/)!;
    const n = this.name ?? "";
    // specimen files aren't in the class document; only the class's own files open
    if (!/\.(cls|sty|clo|tex|bbx|cbx|def|cfg|lua)$/.test(file) || file.startsWith("specimen")) return this.host.message(`${p.at}: ${p.message}`);
    this.host.openFile(file.includes("/") || file.startsWith(n) ? file : file, Number(line));
    this.host.message(`${p.at}: ${p.message}`, "error");
  }

  // ------------------------------------------------------------------ the bar

  render() {
    const info = this.info;
    const on = !!info && !!this.name;
    this.bar.hidden = !on;
    document.body.classList.toggle("class-doc", on);
    if (!on || !info) return void this.bar.replaceChildren();
    // Which specimen shows is up to whoever builds (you with :Specimen, or Claude), so
    // it is a label, not a picker.
    const sh = this.shelf.find((x) => x.name === this.specimen);
    const specName = h("span", { class: "spec-name", title: sh ? `${sh.description}${sh.source === "class" ? " (written for this class)" : ""}\n:Specimen name shows another` : ":Specimen name shows another", text: sh?.title ?? this.specimen });
    const varSel = h("select", { title: "Variant (:Variant name)", onchange: (e: Event) => this.pick(undefined, (e.target as HTMLSelectElement).value) }) as HTMLSelectElement;
    for (const v of info.variants) varSel.append(h("option", { value: v.name, text: v.kind === "options" ? `${v.name} (options)` : v.kind === "patch" ? `${v.name} (patch)` : "base" }));
    varSel.value = this.variant;
    const r = this.result();
    const nProblems = r ? r.errors.length + r.warnings.length + r.boxes.length : 0;
    const badge = h(
      "button",
      { class: "btn small spec-problems" + (r && (!r.ok || r.errors.length) ? " bad" : nProblems ? " warn" : r ? " ok" : ""), title: "Jump to the first problem's line in the class", onclick: () => this.jumpToProblem() },
      problemSummary(r),
    );
    const gh = info.github;
    const ghChip = gh
      ? h("button", { class: `chip gh-chip ${gh.state}`, title: gh.detail ?? `GitHub ${gh.repo}: ${gh.state} (:GitHub sync)`, onclick: () => void this.github(gh.state === "conflict" ? "" : "sync") }, `GitHub · ${gh.state.replace("_", " ")}`)
      : h("button", { class: "chip gh-chip none", title: "Make a private GitHub repo for this class (:GitHub)", onclick: () => void this.github("") }, "GitHub…");
    const kids: (HTMLElement | null)[] = [
      h("span", { class: "spec-label", text: "SPECIMEN" }),
      specName,
      varSel,
      h("button", { class: "btn small", title: "Build this specimen (:Specimens builds them all)", onclick: () => void this.build() }, this.building ? "Building…" : "Build"),
      badge,
      h("div", { class: "grow" }),
      h("button", { class: "btn small", title: "This specimen's first page in every variant (:Compare)", onclick: () => void this.compare() }, "Compare"),
      h("button", { class: "btn small", title: "Make a document use this class (:Class in that document)", onclick: () => void this.useIn() }, "Use in document…"),
      ghChip,
    ];
    const reqs = info.release_requests ?? [];
    const banner = reqs.length
      ? h(
          "div",
          { class: "release-req" },
          ...reqs.map((q) =>
            h(
              "div",
              { class: "req" },
              h("span", { text: `${q.requested_by} asks to release v${q.version} at ${q.commit.slice(0, 7)}${q.note ? `: ${q.note}` : ""}` }),
              h("button", { class: "btn small primary", text: "Release", onclick: () => void this.release(q.version, q.commit) }),
              h("button", { class: "btn small", text: "Dismiss", onclick: () => void this.api.dismiss(info.name, q.id).then(() => this.load()) }),
            ),
          ),
        )
      : null;
    this.bar.replaceChildren(h("div", { class: "spec-row" }, ...kids), ...(banner ? [banner] : []));
  }

  // ------------------------------------------------------------------ commands

  async github(arg: string) {
    const n = this.name;
    if (!n || !this.info) return this.host.message("Open a class document first", "error");
    const a = arg.trim();
    try {
      if (!this.info.github) {
        if (a === "sync") return this.host.message("Not linked to GitHub: :GitHub makes a repo, :GitHub owner/name links one", "error");
        this.host.message(a ? `Linking ${a}…` : "Making a private GitHub repo…");
        const g = await this.api.github(n, a || undefined);
        this.host.message(g ? `Linked to ${g.repo} (${g.state})` : "Linked");
      } else if (a === "" && this.info.github.state === "conflict") {
        this.host.message(`${this.info.github.detail ?? "Both sides changed"}: :GitHub ours | theirs | markers`, "error");
        return;
      } else if (a === "ours" || a === "theirs" || a === "markers") {
        await this.api.resolve(n, a);
        this.host.message(a === "markers" ? "Merged with conflict markers: fix them and save" : `Kept ${a === "ours" ? "TeX dojo's" : "GitHub's"} side`);
      } else if (a === "unlink") {
        await this.api.unlink(n);
        this.host.message("Unlinked from GitHub (the repo stays)");
      } else {
        const g = await this.api.sync(n);
        this.host.message(g ? `GitHub ${g.repo}: ${g.state.replace("_", " ")}${g.detail ? ` (${g.detail})` : ""}` : "Synced", g?.state === "conflict" || g?.state === "error" ? "error" : "info");
      }
    } catch (e) {
      this.host.message(`GitHub: ${(e as Error).message}`, "error");
    }
    await this.load();
  }

  async release(version: string, commit?: string) {
    const n = this.name;
    if (!n) return this.host.message("Open a class document first", "error");
    const v = version.trim().replace(/^v/, "");
    if (!/^\d+(\.\d+)*([-.][\w.]+)?$/.test(v)) return this.host.message("Usage: :ClassRelease 1.2", "error");
    try {
      await this.api.release(n, v, commit);
      this.host.message(`Released ${n} v${v}${this.info?.github ? " (pushed to GitHub)" : ""}`);
    } catch (e) {
      this.host.message(`Release: ${(e as Error).message}`, "error");
    }
    await this.load();
  }

  usage(): string {
    const i = this.info;
    if (!i) return "Open a class document first";
    if (!i.used_by.length) return `No document uses ${i.name} yet (Use in document…)`;
    return `${i.name} is used by ` + i.used_by.map((u) => `${u.slug} (${u.ref}${u.commit ? ` @ ${u.commit.slice(0, 7)}` : ""})`).join(", ");
  }

  /** :Promote in a class document: Claude folds a variant into the class's defaults. */
  async promote(variant: string) {
    const i = this.info;
    if (!i) return;
    const v = variant.trim() || this.variant;
    const def = i.variants.find((x) => x.name === v);
    if (!def || def.kind === "base") return this.host.message("Pick a variant to promote (:Variant name, then :Promote)", "error");
    if (!(await this.host.save())) return;
    const how = def.kind === "options" ? `the option set "${def.options}" (from [class] options in texdojo.toml)` : `the patch ${def.path}`;
    await this.host.askClaude(
      `In class document ${i.name}, make variant "${v}" the class's default: fold ${how} into ${i.name}.cls so the base variant looks like "${v}" does now, then remove that variant (from [class] options, or delete the patch file). Keep every other option working. Build the specimens with \`texdojo class specimens ${i.name}\` before and after (or the compile_specimens tool) and say what changed.`,
    );
    this.host.message(`Asked Claude to promote ${v} into ${i.name}.cls`);
  }

  /** Every variant's first page of the current specimen, side by side. */
  async compare() {
    const i = this.info;
    const n = this.name;
    if (!i || !n) return;
    const vars = i.variants.map((v) => v.name);
    const missing = vars.filter((v) => !this.result(this.specimen, v));
    if (missing.length) await this.build([this.specimen], missing);
    const grid = h("div", { class: "compare-grid" });
    const close = () => ov.remove();
    const ov = h(
      "div",
      { class: "compare-overlay", tabindex: "-1", onkeydown: (e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), close()) },
      h("div", { class: "compare-head" }, h("span", { class: "spec-label", text: "COMPARE" }), h("strong", { text: this.specimen }), h("span", { class: "muted", text: `${vars.length} variant${vars.length === 1 ? "" : "s"} · click one to open it · ⎋ closes` }), h("div", { class: "grow" }), h("button", { class: "btn small", text: "Close", onclick: close })),
      grid,
    );
    document.body.appendChild(ov);
    ov.focus();
    for (const v of vars) {
      const r = this.result(this.specimen, v);
      const box = h("div", { class: "thumb-page" });
      grid.append(
        h(
          "button",
          {
            class: "compare-card" + (v === this.variant ? " sel" : ""),
            onclick: () => {
              close();
              this.pick(undefined, v);
            },
          },
          box,
          h("div", { class: "card-title", text: v }),
          h("div", { class: "muted small", text: problemSummary(r) }),
        ),
      );
      this.host.td
        .specimenPdf(n, v, this.specimen)
        .then((b) => (b ? renderThumb(b, 420) : null))
        .then((c) => {
          if (c) {
            c.style.width = "100%";
            box.classList.add("loaded");
            box.append(c);
          } else box.append(h("span", { class: "muted small", text: "No pages" }));
        })
        .catch(() => box.append(h("span", { class: "muted small", text: "No pages" })));
    }
  }

  /** Picks a document and makes it use this class (pinned to today's commit). */
  async useIn() {
    const n = this.name;
    if (!n) return;
    const docs = (await this.host.td.listDocuments().catch(() => [] as DocumentInfo[])).filter((d) => d.kind !== "class" && !d.archived);
    const close = () => ov.remove();
    const input = h("input", { placeholder: "Search documents", spellcheck: "false" }) as HTMLInputElement;
    const live = h("input", { type: "checkbox" }) as HTMLInputElement;
    const list = h("div", { class: "use-list" });
    let sel = 0;
    const shown = () => docs.filter((d) => !input.value || (d.title + " " + d.slug).toLowerCase().includes(input.value.toLowerCase()));
    const draw = () => {
      const s = shown();
      sel = Math.max(0, Math.min(sel, s.length - 1));
      list.replaceChildren(...s.slice(0, 50).map((d, i) => h("button", { class: "use-row" + (i === sel ? " sel" : ""), onclick: () => void go(d) }, h("span", { text: d.title }), h("span", { class: "mono muted", text: d.slug }))));
    };
    const go = async (d: DocumentInfo) => {
      close();
      try {
        const cs = await this.api.use(d.id, n, live.checked ? "live" : "main", true);
        const c = cs.find((x) => x.name === n);
        this.host.message(`${d.title} now uses ${n}${c?.commit ? ` pinned at ${c.commit.slice(0, 7)}` : " live"}`);
      } catch (e) {
        this.host.message(`Could not set the class: ${(e as Error).message}`, "error");
      }
      await this.load();
    };
    input.addEventListener("input", () => ((sel = 0), draw()));
    const ov = h(
      "div",
      { class: "modal" },
      h(
        "div",
        { class: "new-doc use-in" },
        h("h2", { text: `Use ${n} in…` }),
        input,
        list,
        h("label", { class: "check" }, live, h("span", { text: "Live: follow every change to the class instead of pinning today's commit" })),
        h("div", { class: "muted small", text: "Writes [classes] in the document's texdojo.toml, pins the commit in texdojo.lock and points \\documentclass at it." }),
      ),
    );
    ov.addEventListener("keydown", (e) => {
      e.stopPropagation();
      const s = shown();
      if (e.key === "Escape") close();
      else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) (sel++, draw());
      else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) (sel--, draw());
      else if (e.key === "Enter" && s[sel]) void go(s[sel]);
      else return;
      e.preventDefault();
    });
    ov.addEventListener("mousedown", (e) => e.target === ov && close());
    document.body.appendChild(ov);
    draw();
    input.focus();
  }
}
