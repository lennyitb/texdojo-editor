// Full-window views: the welcome screen (recent documents, what is waiting on you) and the
// documents browser (nav, table, preview), plus the new-document form. Laid out after the
// Welcome and All documents mockups.

import { validSlug } from "../shared/names.js";
import type { Bridge, ClassInfo, DocumentInfo, FolderScan, Session } from "../shared/types.js";
import { classApi, cone } from "./classes.js";
import { renderThumb } from "./pdf.js";

export interface HomeHost {
  td: Bridge;
  open(id: string): Promise<void>;
  /** True when a document is open behind the home view. */
  hasDocument(): boolean;
  backToEditor(): void;
  message(text: string, kind?: "info" | "error"): void;
  serverLabel(): string;
  lastDocument(): string | null;
  /** Saves a document's PDF or source to the local disk. */
  exportDoc(d: DocumentInfo, what: "pdf" | "zip" | "folder"): void;
  /** A document's name or short name changed on the server. */
  renamed(d: DocumentInfo): void;
}

type View = "welcome" | "documents" | "classes";
type ClassLayout = "thumbs" | "list";
const LAYOUT_KEY = "texdojo.classesLayout";
type Filter = { kind: "all" | "recent" | "agent" | "archived" } | { kind: "tag"; tag: string };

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

export class Home {
  readonly el: HTMLElement;
  view: View = "welcome";
  visible = false;
  private docs: DocumentInfo[] = [];
  /** Every document, class documents too (they only show in the classes explorer). */
  private allDocs: DocumentInfo[] = [];
  private classes: ClassInfo[] = [];
  private classSel = 0;
  private classQuery = "";
  /** Which specimen each class's thumbnail shows (hover arrows flip it). */
  private classSpec = new Map<string, number>();
  layout: ClassLayout = localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "thumbs";
  private archived: DocumentInfo[] = [];
  private review: Session[] = [];
  private active: Session[] = [];
  private filter: Filter = { kind: "all" };
  private query = "";
  private sel = 0;
  private recentSel = 0;
  private thumbs = new Map<string, Promise<HTMLCanvasElement | null>>();
  private form: HTMLElement | null = null;

  constructor(
    parent: HTMLElement,
    private host: HomeHost,
  ) {
    this.el = h("section", { id: "home", hidden: true, tabindex: "-1" });
    parent.appendChild(this.el);
    this.el.addEventListener("keydown", (e) => this.onKey(e));
  }

  async show(view: View, layout?: ClassLayout) {
    this.view = view;
    if (layout) this.setLayout(layout);
    this.visible = true;
    this.el.hidden = false;
    document.body.classList.add("home");
    this.render();
    this.el.focus();
    await this.load();
    this.render();
  }

  /** The document selected in the documents view, if that view is showing. */
  selected(): DocumentInfo | null {
    return this.visible && this.view === "documents" ? (this.filtered()[this.sel] ?? null) : null;
  }

  hide() {
    this.closeMenu();
    this.visible = false;
    this.el.hidden = true;
    this.closeForm();
    document.body.classList.remove("home");
  }

  private async load() {
    const td = this.host.td;
    const [docs, archived, review, active, classes] = await Promise.all([
      td.listDocuments().catch((e) => {
        this.host.message(`Could not list documents: ${e.message}`, "error");
        return [] as DocumentInfo[];
      }),
      td.listDocuments(undefined, true).catch(() => [] as DocumentInfo[]),
      td.allSessions("review").catch(() => [] as Session[]),
      td.allSessions("active").catch(() => [] as Session[]),
      classApi(td)
        .list()
        .catch(() => [] as ClassInfo[]),
    ]);
    const byTime = (a: DocumentInfo, b: DocumentInfo) => (a.updated_at < b.updated_at ? 1 : -1);
    this.allDocs = docs.filter((d) => !d.archived).sort(byTime);
    this.docs = this.allDocs.filter((d) => d.kind !== "class");
    this.archived = archived.filter((d) => d.archived).sort(byTime);
    this.classes = classes.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    this.review = review;
    this.active = active;
  }

  // ------------------------------------------------------------------ rendering

  render() {
    if (!this.visible) return;
    const top = h(
      "header",
      { class: "home-bar" },
      h("div", { class: "traffic-space" }),
      h("button", { class: "home-brand", text: "TeX dojo", onclick: () => this.show("welcome") }),
      this.view === "documents" ? h("span", { class: "muted", text: "All documents" }) : this.view === "classes" ? h("span", { class: "muted", text: "Document classes" }) : null,
      h("div", { class: "grow drag" }),
      this.host.hasDocument() ? h("button", { class: "btn small", text: "Back to editor  ⎋", onclick: () => this.host.backToEditor() }) : null,
      h("span", { class: "conn" }, h("span", { class: "dot ok" }), this.host.serverLabel()),
    );
    const body = this.view === "welcome" ? this.welcome() : this.view === "classes" ? this.classView() : this.documents();
    this.el.replaceChildren(top, body);
    if (this.form) this.el.appendChild(this.form);
  }

  private welcome(): HTMLElement {
    const last = this.host.lastDocument();
    const lastDoc = last ? this.allDocs.find((d) => d.slug === last || d.id === last) : undefined;
    const actions: [string, string, string, () => void][] = [
      ["n", "New document", "", () => this.newDocument()],
      ["f", "New from a folder", "copy .tex files from this Mac", () => this.newDocument(undefined, true)],
      ["a", "All documents", `${this.docs.length}`, () => this.show("documents")],
      ["c", "Document classes", `${this.classes.length}`, () => this.show("classes")],
    ];
    if (lastDoc) actions.unshift(["r", `Resume ${lastDoc.title}`, ago(lastDoc.updated_at), () => this.host.open(lastDoc.id)]);
    const waiting: HTMLElement[] = [];
    for (const s of this.review) {
      const d = this.docs.find((x) => x.id === s.document || x.slug === s.slug);
      waiting.push(
        h(
          "button",
          { class: "wait accent", onclick: () => d && this.host.open(d.id) },
          h("div", { class: "wait-title", text: `${s.identity} finished work on ${d?.title ?? s.slug}` }),
          h("div", { class: "muted small", text: `Ready for review · ${s.branch} · ${ago(s.last_active_at)}` }),
        ),
      );
    }
    for (const s of this.active) {
      const d = this.docs.find((x) => x.id === s.document || x.slug === s.slug);
      waiting.push(h("button", { class: "wait", onclick: () => d && this.host.open(d.id) }, h("div", { class: "wait-title", text: `${s.identity} is working on ${d?.title ?? s.slug}` }), h("div", { class: "muted small", text: `${s.branch} · ${ago(s.last_active_at)}` })));
    }
    for (const d of this.docs.filter((x) => x.last_build && x.last_build.status !== "ok" && x.last_build.status !== "running").slice(0, 3)) {
      waiting.push(h("button", { class: "wait", onclick: () => this.host.open(d.id) }, h("div", { class: "wait-title bad", text: `${d.title} failed to build` }), h("div", { class: "muted small", text: `${d.last_build!.status} · ${ago(d.last_build!.started_at)}` })));
    }
    const recent = this.docs.slice(0, 6);
    this.recentSel = Math.min(this.recentSel, Math.max(0, recent.length - 1));
    return h(
      "div",
      { class: "welcome" },
      h(
        "div",
        { class: "welcome-left" },
        h("div", {}, h("h1", { class: "welcome-title", "aria-label": "TeX dojo" }, texLogo(), " dojo"), h("div", { class: "muted", text: `Connected to ${this.host.serverLabel()} · ${this.docs.length} document${this.docs.length === 1 ? "" : "s"}` })),
        h(
          "div",
          { class: "actions" },
          ...actions.map(([k, label, note, run]) => h("button", { class: "action", onclick: run }, h("span", { class: "key", text: k }), h("span", { class: "action-label", text: label, title: label }), h("span", { class: "muted small", text: note }))),
        ),
        h("div", { class: "waiting" }, h("div", { class: "section-title", text: "Waiting on you" }), ...(waiting.length ? waiting : [h("div", { class: "muted", text: "Nothing right now." })])),
      ),
      h(
        "div",
        { class: "welcome-right" },
        h(
          "div",
          { class: "recent-head" },
          h("h2", { text: "Recent" }),
          h("span", { class: "muted", text: "1–6 to open · h/j/k/l to move · . more" }),
          h("button", { class: "link", text: "All documents →", onclick: () => this.show("documents") }),
        ),
        recent.length
          ? h(
              "div",
              { class: "recent-grid" },
              ...recent.map((d, i) =>
                h(
                  "button",
                  { class: "recent-card" + (i === this.recentSel ? " sel" : ""), onclick: () => this.host.open(d.id) },
                  h(
                    "div",
                    { class: "thumb" },
                    this.thumb(d, 220),
                    h("span", { class: "card-key", text: String(i + 1) }),
                    h("span", {
                      class: "card-menu",
                      role: "button",
                      title: "More (.)",
                      "aria-label": `More for ${d.title}`,
                      text: "⋯",
                      onclick: (e: MouseEvent) => {
                        e.stopPropagation();
                        const at = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        this.recentSel = i;
                        this.render();
                        this.openMenu(d, at);
                      },
                    }),
                  ),
                  h(
                    "div",
                    { class: "card-body" },
                    h("div", { class: "card-title", text: d.title }, ...snippetBadge(d)),
                    h("div", { class: "muted small", text: `${ago(d.updated_at)}${d.last_editor ? " by " + d.last_editor : ""}` }),
                    buildBadge(d),
                  ),
                ),
              ),
            )
          : h("div", { class: "muted", text: "No documents yet. Press n to make one." }),
      ),
    );
  }

  private filtered(): DocumentInfo[] {
    const f = this.filter;
    let list = f.kind === "archived" ? this.archived : this.docs;
    if (f.kind === "recent") list = list.slice(0, 8);
    if (f.kind === "agent") list = list.filter((d) => this.sessionsOf(d).length || (d.last_editor && /claude|agent/i.test(d.last_editor)));
    if (f.kind === "tag") list = list.filter((d) => d.tags.includes(f.tag));
    const q = this.query.trim().toLowerCase();
    if (q) list = list.filter((d) => d.title.toLowerCase().includes(q) || d.slug.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)));
    return list;
  }

  private sessionsOf(d: DocumentInfo) {
    return [...this.review, ...this.active].filter((s) => s.document === d.id || s.slug === d.slug);
  }

  private documents(): HTMLElement {
    const tags = [...new Set(this.docs.flatMap((d) => d.tags))].sort();
    const navItem = (f: Filter, label: string, count: number) => {
      const on = f.kind === this.filter.kind && (f.kind !== "tag" || (this.filter.kind === "tag" && this.filter.tag === f.tag));
      return h(
        "button",
        {
          class: "nav-item" + (on ? " on" : ""),
          onclick: () => {
            this.filter = f;
            this.sel = 0;
            this.render();
          },
        },
        h("span", { text: label }),
        h("span", { class: "muted small", text: String(count) }),
      );
    };
    const list = this.filtered();
    this.sel = Math.min(this.sel, Math.max(0, list.length - 1));
    const cur = list[this.sel];
    const heading = { all: "All documents", recent: "Recent", agent: "Agent activity", archived: "Archived", tag: this.filter.kind === "tag" ? this.filter.tag : "" }[this.filter.kind];

    const search = h("input", { class: "doc-search", placeholder: "/ search titles, slugs and tags", value: this.query, spellcheck: "false" }) as HTMLInputElement;
    search.addEventListener("input", () => {
      this.query = search.value;
      this.sel = 0;
      const pos = search.selectionStart;
      this.render();
      const again = this.el.querySelector<HTMLInputElement>(".doc-search");
      again?.focus();
      again?.setSelectionRange(pos, pos);
    });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this.el.focus();
        if (e.key === "Enter" && cur) this.host.open(cur.id);
      }
    });

    const rows = list.map((d, i) =>
      h(
        "button",
        {
          class: "doc-row" + (i === this.sel ? " sel" : ""),
          onclick: () => {
            this.sel = i;
            this.render();
          },
          ondblclick: () => this.host.open(d.id),
        },
        h("span", { class: "doc-title" }, h("span", { class: "t", text: d.title }, ...snippetBadge(d)), h("span", { class: "s mono", text: d.slug })),
        h("span", { class: "tags" }, ...d.tags.map((t) => h("span", { class: "chip-tag", text: t }))),
        h("span", { class: "muted", text: ago(d.updated_at) }),
        h("span", { text: d.last_editor ?? "—" }),
        buildBadge(d),
        h("span", { class: "muted", text: this.sessionsOf(d).map((s) => (s.status === "review" ? "Review ready" : "Working")).join(", ") || "—" }),
        h("span", {
          class: "row-menu",
          role: "button",
          title: "More (.)",
          "aria-label": `More for ${d.title}`,
          text: "⋯",
          onclick: (e: MouseEvent) => {
            e.stopPropagation();
            // measure before render() replaces the row (a detached element measures 0,0)
            const at = (e.currentTarget as HTMLElement).getBoundingClientRect();
            this.sel = i;
            this.render();
            this.openMenu(d, at);
          },
          ondblclick: (e: MouseEvent) => e.stopPropagation(),
        }),
      ),
    );

    return h(
      "div",
      { class: "docs" },
      h(
        "nav",
        { class: "docs-nav" },
        navItem({ kind: "all" }, "All documents", this.docs.length),
        navItem({ kind: "recent" }, "Recent", Math.min(8, this.docs.length)),
        navItem({ kind: "agent" }, "Agent activity", this.docs.filter((d) => this.sessionsOf(d).length).length),
        tags.length ? h("div", { class: "nav-head", text: "Tags" }) : null,
        ...tags.map((t) => navItem({ kind: "tag", tag: t }, t, this.docs.filter((d) => d.tags.includes(t)).length)),
        h("div", { class: "nav-head", text: "Other" }),
        navItem({ kind: "archived" }, "Archived", this.archived.length),
      ),
      h(
        "div",
        { class: "docs-main" },
        h(
          "div",
          { class: "docs-head" },
          h("h1", { text: heading }),
          h("span", { class: "muted", text: `${list.length} document${list.length === 1 ? "" : "s"}` }),
          h("div", { class: "grow" }),
          search,
          h("button", { class: "btn big", onclick: () => this.newDocument(undefined, true) }, "From a folder…", h("span", { class: "mono kbd", text: "F" })),
          h("button", { class: "btn primary big", onclick: () => this.newDocument() }, "New document", h("span", { class: "mono kbd", text: "n" })),
        ),
        h("div", { class: "doc-row head" }, ...["Title", "Tags", "Last edit", "By", "Build", "Agent", ""].map((t) => h("span", { text: t }))),
        h("div", { class: "doc-rows" }, ...(rows.length ? rows : [h("div", { class: "muted empty-row", text: this.query ? "No document matches." : "Nothing here yet." })])),
        h("div", { class: "docs-foot mono", text: "j/k move · ⏎ open · / search · n new · d duplicate · A archive or restore · . more · ⎋ back" }),
      ),
      cur ? this.preview(cur) : h("aside", { class: "docs-preview" }),
    );
  }

  private preview(d: DocumentInfo): HTMLElement {
    const sess = this.sessionsOf(d);
    const row = (k: string, v: string) => [h("span", { class: "muted", text: k }), h("span", { text: v })];
    return h(
      "aside",
      { class: "docs-preview" },
      h("div", { class: "pv-thumb" }, this.thumb(d, 200)),
      h("div", {}, h("div", { class: "pv-title", text: d.title }), h("div", { class: "muted", text: `${ago(d.updated_at)}${d.last_editor ? " by " + d.last_editor : ""}` })),
      h(
        "div",
        { class: "pv-grid" },
        ...row("Engine", `${engineName(d.engine)} · ${d.main}`),
        ...row("Head", d.head ? d.head.slice(0, 7) : "—"),
        ...row("Last build", d.last_build ? `${d.last_build.status} · ${ago(d.last_build.started_at)}` : "never"),
        ...row("Packages", d.packages.length ? d.packages.map((p) => p.replace(/^\w+:/, "")).join(", ") : "none extra"),
        ...row("Shell escape", shellEscape(d.shell_escape)),
        ...row("Agents", sess.length ? sess.map((s) => `${s.identity}: ${s.status}`).join(", ") : "none working"),
      ),
      d.ssh ? h("div", { class: "pv-ssh mono", text: d.ssh }) : null,
      h(
        "div",
        { class: "pv-actions" },
        h("button", { class: "btn primary big grow", text: "Open  ⏎", onclick: () => this.host.open(d.id) }),
        h("button", { class: "btn big", text: "Duplicate", onclick: () => this.newDocument(d) }),
        h("button", { class: "btn big", text: d.archived ? "Restore" : "Archive", onclick: () => this.archive(d) }),
        h("button", { class: "btn big more", title: "More (.)", "aria-label": "More", text: "⋯", onclick: (e: MouseEvent) => this.openMenu(d, (e.currentTarget as HTMLElement).getBoundingClientRect()) }),
      ),
    );
  }

  private thumb(d: DocumentInfo, width: number): HTMLElement {
    const box = h("div", { class: "thumb-page", style: `width:${width}px` });
    if (!d.last_good_build && !d.last_build) {
      box.classList.add("blank");
      box.append(h("span", { class: "muted small", text: "Not built yet" }));
      return box;
    }
    let p = this.thumbs.get(d.id);
    if (!p) {
      p = this.host.td
        .thumbnail(d.id)
        .then((b) => (b ? renderThumb(b, 240) : null))
        .catch(() => null);
      this.thumbs.set(d.id, p);
    }
    p.then((c) => {
      if (!c) {
        box.classList.add("blank");
        box.append(h("span", { class: "muted small", text: "No PDF kept" }));
        return;
      }
      const copy = document.createElement("canvas");
      copy.width = c.width;
      copy.height = c.height;
      copy.getContext("2d")!.drawImage(c, 0, 0);
      // the slot keeps a letter shape so cards line up; any other page shape sits inside it
      const tall = c.height / c.width >= 11 / 8.5;
      copy.style.width = tall ? "auto" : "100%";
      copy.style.height = tall ? "100%" : "auto";
      box.classList.add("loaded");
      box.append(copy);
    });
    return box;
  }

  // ------------------------------------------------------------------ document classes

  setLayout(l: ClassLayout) {
    this.layout = l;
    localStorage.setItem(LAYOUT_KEY, l);
    if (this.visible && this.view === "classes") this.render();
  }

  private shownClasses(): ClassInfo[] {
    const q = this.classQuery.trim().toLowerCase();
    return q ? this.classes.filter((c) => c.name.includes(q) || c.title.toLowerCase().includes(q) || (c.github?.repo ?? "").toLowerCase().includes(q)) : this.classes;
  }

  private classView(): HTMLElement {
    const list = this.shownClasses();
    this.classSel = Math.min(this.classSel, list.length);
    const search = h("input", { class: "doc-search", placeholder: "/ search classes", value: this.classQuery, spellcheck: "false" }) as HTMLInputElement;
    search.addEventListener("input", () => {
      this.classQuery = search.value;
      this.classSel = 0;
      const pos = search.selectionStart;
      this.render();
      const again = this.el.querySelector<HTMLInputElement>(".doc-search");
      again?.focus();
      again?.setSelectionRange(pos, pos);
    });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this.el.focus();
        if (e.key === "Enter") this.openClassAt(this.classSel);
      }
    });
    const seg = (l: ClassLayout, label: string) => h("button", { class: "seg" + (this.layout === l ? " on" : ""), text: label, onclick: () => this.setLayout(l) });
    const head = h(
      "div",
      { class: "docs-head" },
      h("h1", {}, cone(22), " Document classes"),
      h("span", { class: "muted", text: `${this.classes.length} class${this.classes.length === 1 ? "" : "es"}` }),
      h("div", { class: "segs", title: "v switches" }, seg("thumbs", "Thumbnails"), seg("list", "List")),
      h("div", { class: "grow" }),
      search,
      h("button", { class: "btn big", onclick: () => this.linkClass() }, "Link a repo…", h("span", { class: "mono kbd", text: "l" })),
      h("button", { class: "btn primary big", onclick: () => this.newClass() }, "New class", h("span", { class: "mono kbd", text: "n" })),
    );
    const body =
      this.layout === "thumbs"
        ? h(
            "div",
            { class: "class-grid" },
            h("button", { class: "class-card new" + (this.classSel === 0 ? " sel" : ""), onclick: () => this.newClass() }, h("div", { class: "thumb-page blank new-class" }, h("span", { class: "plus", text: "+" })), h("div", { class: "card-body" }, h("div", { class: "card-title", text: "New class" }), h("div", { class: "muted small", text: "an article-based start with one/two columns" }))),
            ...list.map((c, i) => this.classCard(c, i + 1)),
          )
        : h(
            "div",
            { class: "class-list" },
            h("div", { class: "class-row head" }, ...["Class", "Head", "Release", "GitHub", "Used by", "Changed"].map((t) => h("span", { text: t }))),
            ...(list.length
              ? list.map((c, i) =>
                  h(
                    "button",
                    { class: "class-row" + (this.classSel === i + 1 ? " sel" : ""), onclick: () => ((this.classSel = i + 1), this.render()), ondblclick: () => this.host.open(c.document_id) },
                    h("span", { class: "doc-title" }, h("span", { class: "t mono", text: c.name }), c.title !== c.name ? h("span", { class: "s", text: c.title }) : null),
                    h("span", { class: "mono muted", text: c.head ? c.head.slice(0, 7) : "—" }),
                    h("span", { text: c.releases[0] ?? "—" }),
                    h("span", { class: "gh " + (c.github?.state ?? "none"), text: c.github ? `${c.github.repo} · ${c.github.state.replace("_", " ")}` : "—" }),
                    h("span", { text: c.used_by.length ? c.used_by.map((u) => u.slug).join(", ") : "—" }),
                    h("span", { class: "muted", text: ago(c.updated_at) }),
                  ),
                )
              : [h("div", { class: "muted empty-row", text: this.classQuery ? "No class matches." : "No classes yet. Press n to make one." })]),
          );
    return h(
      "div",
      { class: "classes-view" },
      head,
      body,
      h("div", { class: "docs-foot mono", text: (this.layout === "thumbs" ? "h/j/k/l move · ‹ › flip specimen" : "j/k move") + " · ⏎ open · / search · n new · l link a repo · v thumbnails/list · ⎋ back" }),
    );
  }

  private classCard(c: ClassInfo, i: number): HTMLElement {
    const specs = c.specimens.length ? c.specimens : ["two-column-paper"];
    const at = (this.classSpec.get(c.name) ?? 0) % specs.length;
    const flip = (d: number) => (e: MouseEvent) => {
      e.stopPropagation();
      this.classSpec.set(c.name, (at + d + specs.length) % specs.length);
      this.render();
    };
    const pending = c.release_requests?.length ?? 0;
    return h(
      "button",
      { class: "class-card" + (i === this.classSel ? " sel" : ""), onclick: () => this.host.open(c.document_id) },
      h(
        "div",
        { class: "thumb" },
        this.specimenThumb(c.name, specs[at]),
        specs.length > 1 ? h("span", { class: "flip left", role: "button", title: "Previous specimen", text: "‹", onclick: flip(-1) }) : null,
        specs.length > 1 ? h("span", { class: "flip right", role: "button", title: "Next specimen", text: "›", onclick: flip(1) }) : null,
        h("span", { class: "spec-name", text: specs[at] }),
      ),
      h(
        "div",
        { class: "card-body" },
        h("div", { class: "card-title mono", text: c.name }, pending ? h("span", { class: "kind-badge", text: `${pending} release request${pending > 1 ? "s" : ""}` }) : null),
        h("div", { class: "muted small", text: [c.releases[0], c.github ? `GitHub ${c.github.state.replace("_", " ")}` : null, `used by ${c.used_by.length}`, ago(c.updated_at)].filter(Boolean).join(" · ") }),
      ),
    );
  }

  private specimenThumb(name: string, specimen: string): HTMLElement {
    const box = h("div", { class: "thumb-page", style: "width:220px" });
    const key = `class:${name}:${specimen}`;
    let p = this.thumbs.get(key);
    if (!p) {
      p = this.host.td
        .specimenPdf(name, "base", specimen)
        .then((b) => (b ? renderThumb(b, 240) : null))
        .catch(() => null);
      this.thumbs.set(key, p);
    }
    p.then((cv) => {
      if (!cv) {
        box.classList.add("blank");
        box.append(h("span", { class: "muted small", text: "Not built yet" }));
        return;
      }
      const copy = document.createElement("canvas");
      copy.width = cv.width;
      copy.height = cv.height;
      copy.getContext("2d")!.drawImage(cv, 0, 0);
      const tall = cv.height / cv.width >= 11 / 8.5;
      copy.style.width = tall ? "auto" : "100%";
      copy.style.height = tall ? "100%" : "auto";
      box.classList.add("loaded");
      box.append(copy);
    });
    return box;
  }

  /** Drops cached specimen thumbnails (after a class build). */
  forgetThumbs(name?: string) {
    for (const k of [...this.thumbs.keys()]) if (k.startsWith(name ? `class:${name}:` : "class:")) this.thumbs.delete(k);
  }

  private openClassAt(i: number) {
    if (i === 0 && this.layout === "thumbs") return this.newClass();
    const c = this.shownClasses()[this.layout === "thumbs" ? i - 1 : i - 1];
    if (c) this.host.open(c.document_id);
  }

  private classKey(k: string): boolean {
    const n = this.shownClasses().length + 1; // the New class card is 0
    const cols = Math.max(1, Math.floor((this.el.querySelector(".class-grid")?.clientWidth ?? 800) / 244));
    const move = (d: number) => {
      const lo = this.layout === "list" ? 1 : 0;
      this.classSel = Math.max(lo, Math.min(n - 1, this.classSel + d));
      this.render();
      this.el.querySelector(".class-card.sel, .class-row.sel")?.scrollIntoView({ block: "nearest" });
    };
    if (this.layout === "list" && this.classSel === 0) this.classSel = 1;
    if (k === "n") this.newClass();
    else if (k === "l" && this.layout === "list") this.linkClass();
    else if (k === "L") this.linkClass();
    else if (k === "v") this.setLayout(this.layout === "thumbs" ? "list" : "thumbs");
    else if (k === "/") this.el.querySelector<HTMLInputElement>(".doc-search")?.focus();
    else if (k === "Enter") this.openClassAt(this.classSel);
    else if (k === "j" || k === "ArrowDown") move(this.layout === "thumbs" ? cols : 1);
    else if (k === "k" || k === "ArrowUp") move(this.layout === "thumbs" ? -cols : -1);
    else if ((k === "l" || k === "ArrowRight") && this.layout === "thumbs") move(1);
    else if ((k === "h" || k === "ArrowLeft") && this.layout === "thumbs") move(-1);
    else if (k === "G") move(1e6);
    else if (k === "g") move(-1e6);
    else if (k === ">" || k === "<") {
      const c = this.shownClasses()[this.classSel - 1];
      if (c) {
        this.classSpec.set(c.name, (this.classSpec.get(c.name) ?? 0) + (k === ">" ? 1 : Math.max(1, c.specimens.length) - 1));
        this.render();
      }
    } else return false;
    return true;
  }

  /** The new-class form: a name, what to start from, and whether to make a GitHub repo. */
  newClass(name = "") {
    if (!this.visible) void this.show("classes");
    this.closeForm();
    const nm = h("input", { value: name, placeholder: "twocol", spellcheck: "false", class: "mono" }) as HTMLInputElement;
    const from = h(
      "select",
      {},
      h("option", { value: "article", text: "Article-based start (one/two columns, title block, options)" }),
      h("option", { value: "blank", text: "Blank (\\LoadClass{article} and nothing else)" }),
      ...this.classes.map((c) => h("option", { value: c.name, text: `Copy of ${c.name}` })),
    ) as HTMLSelectElement;
    const gh = h("input", { type: "checkbox" }) as HTMLInputElement;
    const err = h("div", { class: "error" });
    const submit = h("button", { class: "btn primary big", type: "submit", text: "Create and open" }) as HTMLButtonElement;
    const form = h(
      "form",
      { class: "new-doc" },
      h("h2", {}, cone(18), " New document class"),
      h("label", {}, "Name", nm, h("span", { class: "muted small", text: "Becomes NAME.cls and \\documentclass{NAME}. Lower-case letters, digits and dashes." })),
      h("label", {}, "Start from", from),
      h("label", { class: "check" }, gh, h("span", { text: "Also make a private GitHub repo and keep it in sync" })),
      err,
      h("div", { class: "row-end" }, h("button", { class: "btn big", type: "button", text: "Cancel", onclick: () => this.closeForm() }), submit),
    ) as HTMLFormElement;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const n = nm.value.trim();
      if (!validSlug(n)) {
        err.textContent = "A class name takes up to 40 lower-case letters, digits and dashes.";
        return nm.focus();
      }
      submit.disabled = true;
      submit.textContent = "Creating…";
      err.textContent = "";
      try {
        const c = await classApi(this.host.td).create(n, from.value, gh.checked);
        this.closeForm();
        if (c.github?.state === "error") this.host.message(`Created ${c.name}; GitHub: ${c.github.detail ?? "failed"}`, "error");
        else this.host.message(`Created class ${c.name}${c.github ? ` and ${c.github.repo}` : ""}`);
        await this.host.open(c.document_id);
      } catch (x) {
        err.textContent = `The server said: ${(x as Error).message.replace(/^Error invoking remote method '\w+': (Error: )?/, "")}`;
        submit.disabled = false;
        submit.textContent = "Create and open";
      }
    });
    this.showForm(form);
    nm.focus();
  }

  /** Imports a class from a GitHub repo (or any https git URL) and keeps it linked. */
  linkClass(url = "") {
    if (!this.visible) void this.show("classes");
    this.closeForm();
    const repo = h("input", { value: url, placeholder: "owner/repo or https://github.com/owner/repo", spellcheck: "false", class: "mono" }) as HTMLInputElement;
    const nm = h("input", { placeholder: "the repo's name", spellcheck: "false", class: "mono" }) as HTMLInputElement;
    const err = h("div", { class: "error" });
    const submit = h("button", { class: "btn primary big", type: "submit", text: "Import and open" }) as HTMLButtonElement;
    const form = h(
      "form",
      { class: "new-doc" },
      h("h2", { text: "Link a class repo" }),
      h("label", {}, "Repository", repo),
      h("label", {}, "Class name", nm, h("span", { class: "muted small", text: "Optional: the .cls name, when it differs from the repo's." })),
      err,
      h("div", { class: "row-end" }, h("button", { class: "btn big", type: "button", text: "Cancel", onclick: () => this.closeForm() }), submit),
    ) as HTMLFormElement;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!repo.value.trim()) return repo.focus();
      submit.disabled = true;
      submit.textContent = "Importing…";
      try {
        const c = await classApi(this.host.td).link(repo.value.trim(), nm.value.trim() || undefined);
        this.closeForm();
        this.host.message(`Imported ${c.name} from ${c.github?.repo ?? repo.value.trim()}`);
        await this.host.open(c.document_id);
      } catch (x) {
        err.textContent = `The server said: ${(x as Error).message.replace(/^Error invoking remote method '\w+': (Error: )?/, "")}`;
        submit.disabled = false;
        submit.textContent = "Import and open";
      }
    });
    this.showForm(form);
    repo.focus();
  }

  private showForm(form: HTMLElement) {
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeForm();
      }
      e.stopPropagation();
    });
    this.form = h("div", { class: "modal" }, form);
    (this.el.parentElement ?? this.el).appendChild(this.form);
  }

  // ------------------------------------------------------------------ actions

  private menu: HTMLElement | null = null;

  /** The ⋯ menu of a document: open, duplicate, archive and export. Keys work in it too. */
  openMenu(d: DocumentInfo, r: DOMRect) {
    this.closeMenu();
    const items: ([string, string, () => void] | null)[] = [
      ["Open", "⏎", () => this.host.open(d.id)],
      ["Rename…", "R", () => this.rename(d)],
      ["Duplicate…", "d", () => this.newDocument(d)],
      [d.archived ? "Restore" : "Archive", "A", () => this.archive(d)],
      null,
      ["Export PDF…", "p", () => this.host.exportDoc(d, "pdf")],
      ["Export source as zip…", "z", () => this.host.exportDoc(d, "zip")],
      ["Export source to folder…", "f", () => this.host.exportDoc(d, "folder")],
    ];
    const run = (fn: () => void) => {
      this.closeMenu(true);
      fn();
    };
    let sel = 0;
    const buttons: HTMLButtonElement[] = [];
    const m = h(
      "div",
      { class: "pop-menu", role: "menu" },
      ...items.map((it) => {
        if (!it) return h("div", { class: "sep" });
        const b = h("button", { role: "menuitem", onclick: () => run(it[2]) }, h("span", { text: it[0] }), h("span", { class: "mono muted", text: it[1] })) as HTMLButtonElement;
        buttons.push(b);
        return b;
      }),
    );
    const focus = () => buttons[sel]?.focus();
    m.addEventListener("keydown", (e) => {
      e.stopPropagation();
      const hit = items.find((it) => it && it[1] === e.key);
      if (e.key === "Escape") this.closeMenu(true);
      else if (e.key === "j" || e.key === "ArrowDown") (sel = (sel + 1) % buttons.length), focus();
      else if (e.key === "k" || e.key === "ArrowUp") (sel = (sel + buttons.length - 1) % buttons.length), focus();
      else if (e.key === "Enter") buttons[sel]?.click();
      else if (hit) run(hit[2]);
      else return;
      e.preventDefault();
    });
    m.style.left = `${Math.max(8, Math.min(r.right - 230, window.innerWidth - 240))}px`;
    document.body.appendChild(m);
    // below the ⋯, or above it when it would run off the bottom
    const hgt = m.offsetHeight;
    m.style.top = `${r.bottom + 4 + hgt > window.innerHeight - 8 ? Math.max(8, r.top - 4 - hgt) : r.bottom + 4}px`;
    this.menu = m;
    focus();
    const away = (e: MouseEvent) => {
      if (!m.contains(e.target as Node)) this.closeMenu();
    };
    setTimeout(() => window.addEventListener("mousedown", away, { once: true }));
  }

  private closeMenu(refocus = false) {
    this.menu?.remove();
    this.menu = null;
    if (refocus) this.el.focus();
  }

  private async archive(d: DocumentInfo) {
    try {
      await this.host.td.updateDocument(d.id, { archived: !d.archived });
      this.host.message(d.archived ? `Restored ${d.title}` : `Archived ${d.title}`);
      await this.load();
      this.render();
    } catch (e) {
      this.host.message(`Could not change ${d.title}: ${(e as Error).message}`, "error");
    }
  }

  /** The new-document form, optionally duplicating a document. */
  newDocument(from?: DocumentInfo, fromFolder = false, start?: string) {
    if (!this.visible) this.show(this.view);
    this.closeForm();
    const title = h("input", { value: from ? `${from.title} (copy)` : "", placeholder: "Lab 10: Resonance", spellcheck: "false" }) as HTMLInputElement;
    const slug = h("input", { placeholder: "left empty, Claude picks one", spellcheck: "false", class: "mono" }) as HTMLInputElement;
    const template = h(
      "select",
      {},
      h("option", { value: "article", text: "Article (the server's starter)" }),
      h("option", { value: "snippets", text: "Snippets (equations and figures, no preamble)" }),
      h("option", { value: "empty", text: "Empty" }),
      h("option", { value: "folder", text: "A folder on this Mac…" }),
      ...this.docs.map((d) => h("option", { value: d.slug, text: `Copy of ${d.title}` })),
    ) as HTMLSelectElement;
    if (from) template.value = from.slug;
    else if (start) template.value = start;
    const engine = h("select", {}, ...["lualatex", "pdflatex", "xelatex"].map((e) => h("option", { value: e, text: engineName(e) }))) as HTMLSelectElement;
    const err = h("div", { class: "error" });
    // a local folder to copy, picked when "Files from a folder" is chosen
    let folder: FolderScan | null = null;
    const folderInfo = h("div", { class: "folder-info", hidden: true });
    const mainSel = h("select", {}) as HTMLSelectElement;
    const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    const showFolder = () => {
      if (!folder) {
        folderInfo.hidden = true;
        return;
      }
      const f = folder;
      mainSel.replaceChildren(...(f.mains.length ? f.mains : f.files.filter((x) => x.path.endsWith(".tex")).map((x) => x.path)).map((m) => h("option", { value: m, text: m })));
      const skipped = f.skipped.length ? ` · ${f.skipped.length} left out (${[...new Set(f.skipped.map((x) => x.why))].join(", ")})` : "";
      folderInfo.replaceChildren(
        h("div", { class: "folder-path mono", text: f.dir.replace(/^\/Users\/[^/]+/, "~") }),
        h("div", { class: "muted small", text: `${f.files.length} file${f.files.length === 1 ? "" : "s"}, ${kb(f.bytes)}. Build output and hidden files stay behind${skipped}.` }),
        mainSel.options.length ? h("label", {}, "Main file", mainSel) : h("div", { class: "error", text: "No .tex file in that folder." }),
        h("button", { class: "link small", type: "button", text: "Pick another folder", onclick: () => pick() }),
      );
      folderInfo.hidden = false;
    };
    const pick = async () => {
      const f = await this.host.td.pickFolder().catch((x) => {
        err.textContent = `Could not read the folder: ${(x as Error).message}`;
        return null;
      });
      if (f) {
        folder = f;
        if (!title.value.trim()) title.value = f.dir.split("/").pop() ?? "";
        if (f.engine) engine.value = f.engine;
      } else if (!folder) template.value = "article";
      showFolder();
    };
    template.addEventListener("change", () => {
      if (template.value === "folder") pick();
      else {
        folder = null;
        showFolder();
      }
    });
    const submit = h("button", { class: "btn primary big", type: "submit", text: "Create and open" }) as HTMLButtonElement;
    const form = h(
      "form",
      { class: "new-doc" },
      h("h2", { text: from ? "Duplicate document" : "New document" }),
      h("label", {}, "Name", title, h("span", { class: "muted small", text: "Shown in your documents and used for the exported PDF." })),
      h("label", {}, "Short name", slug, h("span", { class: "muted small", text: "The path name: links, the SSH user name. Lower-case letters, digits and dashes." })),
      h("div", { class: "row2" }, h("label", {}, "Start from", template), h("label", {}, "Engine", engine)),
      folderInfo,
      err,
      h("div", { class: "row-end" }, h("button", { class: "btn big", type: "button", text: "Cancel", onclick: () => this.closeForm() }), submit),
    ) as HTMLFormElement;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const t = title.value.trim();
      if (!t) {
        err.textContent = "A name is needed.";
        title.focus();
        return;
      }
      const s = slug.value.trim();
      if (s && !validSlug(s)) {
        err.textContent = "The short name takes up to 40 lower-case letters, digits and dashes.";
        slug.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = "Creating…";
      err.textContent = "";
      try {
        if (template.value === "folder" && !folder) throw new Error("Pick a folder first");
        const d =
          template.value === "folder" && folder
            ? await this.host.td.createFromFolder({ title: t, slug: s || undefined, engine: engine.value }, folder.dir, mainSel.value || null)
            : await this.host.td.createDocument({ title: t, slug: s || undefined, template: template.value, engine: engine.value });
        this.closeForm();
        this.host.message(`Created ${d.title} (${d.slug})`);
        await this.host.open(d.id);
      } catch (x) {
        const m = (x as Error).message.replace(/^Error invoking remote method '\w+': (Error: )?/, "");
        err.textContent = m === "Pick a folder first" ? m : `The server said: ${m}`;
        submit.disabled = false;
        submit.textContent = "Create and open";
      }
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeForm();
      }
      e.stopPropagation();
    });
    this.form = h("div", { class: "modal" }, form);
    this.el.appendChild(this.form);
    title.focus();
    title.select();
    if (fromFolder) {
      template.value = "folder";
      pick();
    }
  }

  /** The rename form: a document's friendly name and its short path name. */
  rename(d: DocumentInfo) {
    this.closeMenu();
    this.closeForm();
    const title = h("input", { value: d.title, spellcheck: "false" }) as HTMLInputElement;
    const slug = h("input", { value: d.slug, spellcheck: "false", class: "mono" }) as HTMLInputElement;
    const err = h("div", { class: "error" });
    const submit = h("button", { class: "btn primary big", type: "submit", text: "Rename" }) as HTMLButtonElement;
    const form = h(
      "form",
      { class: "new-doc" },
      h("h2", { text: "Rename document" }),
      h("label", {}, "Name", title, h("span", { class: "muted small", text: "Shown in your documents and used for the exported PDF." })),
      h("label", {}, "Short name", slug, h("span", { class: "muted small", text: "The path name: links, the SSH user name. Changing it frees the old one, so ssh lines and ~/.ssh/config entries need the new one." })),
      err,
      h("div", { class: "row-end" }, h("button", { class: "btn big", type: "button", text: "Cancel", onclick: () => this.closeForm() }), submit),
    ) as HTMLFormElement;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const t = title.value.trim();
      const s = slug.value.trim();
      if (!t) {
        err.textContent = "A name is needed.";
        return title.focus();
      }
      if (!validSlug(s)) {
        err.textContent = "The short name takes up to 40 lower-case letters, digits and dashes.";
        return slug.focus();
      }
      const patch: { title?: string; slug?: string } = {};
      if (t !== d.title) patch.title = t;
      if (s !== d.slug) patch.slug = s;
      if (!patch.title && !patch.slug) return this.closeForm();
      submit.disabled = true;
      err.textContent = "";
      try {
        const n = await this.host.td.updateDocument(d.id, patch);
        this.closeForm();
        this.host.message(`Renamed to ${n.title} (${n.slug})`);
        this.host.renamed(n);
        if (this.visible) {
          await this.load();
          this.render();
        }
      } catch (x) {
        err.textContent = `The server said: ${(x as Error).message.replace(/^Error invoking remote method '\w+': (Error: )?/, "")}`;
        submit.disabled = false;
      }
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeForm();
      }
      e.stopPropagation();
    });
    this.form = h("div", { class: "modal" }, form);
    // the home view may be hidden when renaming the open document
    (this.el.parentElement ?? this.el).appendChild(this.form);
    title.focus();
    title.select();
  }

  private closeForm() {
    this.form?.remove();
    this.form = null;
    if (this.visible) this.el.focus();
  }

  // ------------------------------------------------------------------ keys

  private onKey(e: KeyboardEvent) {
    if (this.form || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA") return;
    const k = e.key;
    let handled = true;
    if (k === "Escape") {
      if (this.view !== "welcome" && !this.host.hasDocument()) this.show("welcome");
      else if (this.host.hasDocument()) this.host.backToEditor();
      else handled = false;
    } else if (this.view === "classes") handled = this.classKey(k);
    else if (k === "n") this.newDocument();
    else if (k === "F" || (k === "f" && this.view === "welcome")) this.newDocument(undefined, true);
    else if (this.view === "welcome") {
      const recent = this.docs.slice(0, 6);
      if (/^[1-6]$/.test(k) && recent[Number(k) - 1]) this.host.open(recent[Number(k) - 1].id);
      else if (k === "a") this.show("documents");
      else if (k === "c") this.show("classes");
      else if (k === "r") {
        const last = this.host.lastDocument();
        const d = last ? this.allDocs.find((x) => x.slug === last || x.id === last) : undefined;
        if (d) this.host.open(d.id);
      } else if (k === "l" || k === "ArrowRight") this.moveRecent(1);
      else if (k === "h" || k === "ArrowLeft") this.moveRecent(-1);
      else if (k === "j" || k === "ArrowDown") this.moveRecent(3);
      else if (k === "k" || k === "ArrowUp") this.moveRecent(-3);
      else if (k === "Enter" && recent[this.recentSel]) this.host.open(recent[this.recentSel].id);
      else if (k === "." && recent[this.recentSel]) {
        const b = this.el.querySelector<HTMLElement>(".recent-card.sel .card-menu");
        if (b) this.openMenu(recent[this.recentSel], b.getBoundingClientRect());
      }
      else handled = false;
    } else {
      const list = this.filtered();
      const cur = list[this.sel];
      if (k === "j" || k === "ArrowDown") this.moveSel(1);
      else if (k === "k" || k === "ArrowUp") this.moveSel(-1);
      else if (k === "G") this.moveSel(1e6);
      else if (k === "g") this.moveSel(-1e6);
      else if (k === "Enter" && cur) this.host.open(cur.id);
      else if (k === "/") this.el.querySelector<HTMLInputElement>(".doc-search")?.focus();
      else if (k === "d" && cur) this.newDocument(cur);
      else if (k === "R" && cur) this.rename(cur);
      else if (k === "A" && cur) this.archive(cur);
      else if (k === "." && cur) {
        const row = this.el.querySelector<HTMLElement>(".doc-row.sel .row-menu");
        if (row) this.openMenu(cur, row.getBoundingClientRect());
      }
      else handled = false;
    }
    if (handled) e.preventDefault();
  }

  private moveSel(d: number) {
    const n = this.filtered().length;
    this.sel = Math.max(0, Math.min(n - 1, this.sel + d));
    this.render();
    this.el.querySelector(".doc-row.sel")?.scrollIntoView({ block: "nearest" });
  }

  private moveRecent(d: number) {
    const n = Math.min(6, this.docs.length);
    this.recentSel = Math.max(0, Math.min(n - 1, this.recentSel + d));
    this.render();
  }
}

function buildBadge(d: DocumentInfo): HTMLElement {
  const st = d.last_build?.status;
  const label = !st ? "Not built" : st === "ok" ? "Ok" : st === "running" ? "Building" : st === "timeout" ? "Timed out" : "Failed";
  const cls = !st ? "none" : st === "ok" ? "ok" : st === "running" ? "run" : "bad";
  return h("span", { class: `build ${cls}` }, h("span", { class: "bdot" }), label);
}

function engineName(e: string) {
  return ({ lualatex: "LuaLaTeX", pdflatex: "pdfLaTeX", xelatex: "XeLaTeX" } as Record<string, string>)[e] ?? e;
}

export function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 2) return "yesterday";
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function shellEscape(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const o = v as { requested?: boolean; approved?: boolean };
    return o.approved ? "on" : o.requested ? "requested, not approved" : "off";
  }
  return v ? "on" : "off";
}

/** The TeX logo as \TeX sets it: T, then E lowered half an ex and kerned in on both sides, then X. */
function texLogo(): HTMLElement {
  return h("span", { class: "tex-logo", "aria-hidden": "true" }, "T", h("span", { class: "tex-e", text: "E" }), "X");
}

/** A small "snippets" tag after a snippet document's name. */
function snippetBadge(d: DocumentInfo): HTMLElement[] {
  return d.kind === "snippets" ? [h("span", { class: "kind-badge", text: "snippets", title: "Snippet document: each \\snippet is its own small page" })] : [];
}
