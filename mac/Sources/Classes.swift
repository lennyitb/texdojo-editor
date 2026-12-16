// Document classes: their calls (classApi in src/renderer/classes.ts), and the workshop shown
// while a class document is open: specimens and variants in the preview, problems that go to
// the .cls line, Compare, Use in Document, the GitHub link and release requests.

import SwiftUI

/// ClassInfo in src/shared/types.ts.
struct ClassInfo: Decodable, Equatable, Sendable, Identifiable {
    struct GitHub: Decodable, Equatable, Sendable {
        var repo: String
        /// in_sync, ahead, behind, conflict, error, syncing or read_only.
        var state: String
        var detail: String?
        var label: String { state.replacing("_", with: " ") }
    }
    struct Use: Decodable, Equatable, Sendable {
        var slug: String
        var ref: String
        var commit: String?
    }
    struct Variant: Decodable, Equatable, Sendable, Identifiable {
        var name: String
        /// base, options or patch.
        var kind: String
        var options: String?
        var path: String?
        var id: String { name }
    }
    struct Release: Decodable, Equatable, Sendable, Identifiable {
        var id: String
        var version: String
        var commit: String
        var requested_by: String
        var note: String
    }
    var name: String
    var document_id: String
    var title: String
    var head: String?
    var updated_at: String
    var releases: [String]
    var github: GitHub?
    var used_by: [Use]
    var specimens: [String]
    var variants: [Variant]
    var release_requests: [Release]?
    var id: String { name }
}

struct SpecimenInfo: Decodable, Equatable, Sendable, Identifiable {
    var name: String
    var title: String
    var description: String
    var id: String { name }
}

struct SpecimenResult: Decodable, Equatable, Sendable {
    struct Problem: Decodable, Equatable, Sendable {
        /// file:line in the class or the specimen.
        var at: String?
        var message: String
    }
    var specimen: String
    var variant: String
    var ok: Bool
    var pages: Int
    var seconds: Double
    var errors: [Problem]
    var warnings: [Problem]
    var boxes: [Problem]
    /// Parts left out because they failed in this class.
    var skipped: [Problem]?
    var built_at: String

    /// "2 errors · 1 bad box", or "3 pages, clean".
    var summary: String {
        func some(_ n: Int, _ one: String, _ many: String) -> String? { n == 0 ? nil : "\(n) \(n == 1 ? one : many)" }
        let parts = [ok ? nil : "failed", some(errors.count, "error", "errors"), some(warnings.count, "warning", "warnings"), some(boxes.count, "bad box", "bad boxes"), some(skipped?.count ?? 0, "part skipped", "parts skipped")].compactMap(\.self)
        return parts.isEmpty ? "\(pages) page\(pages == 1 ? "" : "s"), clean" : parts.joined(separator: " · ")
    }
    /// The first one with a line to go to.
    var firstPlaced: (file: String, line: Int, message: String)? {
        for p in errors + (skipped ?? []) + warnings + boxes {
            if let m = p.at?.wholeMatch(of: /(.*):(\d+)/), let line = Int(m.2) { return (String(m.1), line, p.message) }
        }
        return nil
    }
}

/// A class a document uses: DocClass in src/shared/types.ts.
struct DocClass: Decodable, Equatable, Sendable, Identifiable {
    var name: String
    var ref: String
    var commit: String?
    var latest: String?
    var found: Bool
    var id: String { name }
    var isLive: Bool { ref == "live" }
    var isStale: Bool { !isLive && commit != nil && latest != nil && commit != latest }

    /// What `:Class` says.
    static func line(_ list: [DocClass]) -> String {
        if list.isEmpty { return "No classes from class documents: :Class name uses one" }
        return list.map { c in "\(c.name) = \(c.ref)" + (c.commit.map { " @ \($0.prefix(7))" } ?? "") + (c.isStale ? " (newer exists)" : "") + (c.found ? "" : " (missing)") }.joined(separator: " · ")
    }
}

extension Server {
    private static func path(_ name: String, _ rest: String = "") -> String { "/classes/\(API.escape(name))\(rest)" }

    func classes() async throws -> [ClassInfo] { try await get("/classes") }
    func classInfo(_ n: String) async throws -> ClassInfo { try await get(Self.path(n)) }
    func createClass(_ name: String, from: String, github: Bool) async throws -> ClassInfo { try await post("/classes", ["name": name, "from": from, "github": github]) }
    func linkClass(_ url: String, name: String) async throws -> ClassInfo { try await post("/classes/link", name.isEmpty ? ["url": url] : ["url": url, "name": name]) }
    func linkGitHub(_ n: String, repo: String) async throws -> ClassInfo.GitHub? { try await post(Self.path(n, "/github"), repo.isEmpty ? [:] : ["repo": repo]) }
    func unlinkGitHub(_ n: String) async throws { _ = try await send(Self.path(n, "/github"), method: "DELETE") }
    func syncGitHub(_ n: String) async throws -> ClassInfo.GitHub? { try await post(Self.path(n, "/github/sync")) }
    func resolveGitHub(_ n: String, take: String) async throws { _ = try await send(Self.path(n, "/github/resolve"), ["take": take]) }
    func release(_ n: String, _ version: String, commit: String?) async throws {
        var body: [String: any Sendable] = ["version": version]
        if let commit { body["commit"] = commit }
        _ = try await send(Self.path(n, "/release"), body)
    }
    func dismissRelease(_ n: String, _ request: String) async throws { _ = try await send(Self.path(n, "/release-requests/\(API.escape(request))"), method: "DELETE") }
    func specimens(_ n: String) async throws -> [SpecimenInfo] { try await get(Self.path(n, "/specimens")) }
    func specimenResults(_ n: String) async throws -> [SpecimenResult] { try await get(Self.path(n, "/specimens/results")) }
    func buildSpecimens(_ n: String, _ specimens: [String], variants: [String]) async throws -> [SpecimenResult] {
        let body = try JSONSerialization.data(withJSONObject: ["specimens": specimens, "variants": variants])
        // every specimen in every variant takes longer than a plain call may
        let data = try await need().request(Self.path(n, "/specimens/build"), method: "POST", type: "application/json", body: body, timeout: 900).0
        return try JSONDecoder().decode([SpecimenResult].self, from: data)
    }
    func specimenPDF(_ n: String, variant: String, _ specimen: String) async throws -> Data? {
        try await found(Self.path(n, "/specimens/\(API.escape(variant))/\(API.escape(specimen))/pdf"))
    }
    func docClasses(_ id: String) async throws -> [DocClass] { try await get("/documents/\(API.escape(id))/classes") }
    func useClass(_ id: String, _ name: String, ref: String) async throws -> [DocClass] {
        try await post("/documents/\(API.escape(id))/classes", ["name": name, "ref": ref, "documentclass": true])
    }
    func updateClasses(_ id: String, _ name: String) async throws -> [DocClass] {
        try await post("/documents/\(API.escape(id))/classes/update", name.isEmpty ? [:] : ["name": name])
    }
}

@MainActor protocol WorkshopHost: AnyObject {
    func say(_ text: String, _ isError: Bool)
    /// Saves; false when something is still unsaved.
    func save() async -> Bool
    func go(to file: String, line: Int)
    func askClaude(_ prompt: String)
    func sheet(_ view: some View, resizable: Bool)
    func endSheet()
}

@MainActor @Observable final class Workshop {
    let model: WindowModel
    private(set) var info: ClassInfo?
    private(set) var shelf: [SpecimenInfo] = []
    private(set) var results: [SpecimenResult] = []
    private(set) var specimen = ""
    private(set) var variant = "base"
    private(set) var isBuilding = false
    @ObservationIgnored weak var host: WorkshopHost?
    /// The preview shows another specimen now, or (true) the same one built again.
    @ObservationIgnored var show: (Bool) -> Void = { _ in }
    @ObservationIgnored private var name: String?
    /// When the newest result already followed was built.
    @ObservationIgnored private var seen = ""

    init(model: WindowModel) { self.model = model }

    private func say(_ text: String, error: Bool = false) { host?.say(text, error) }
    private func attempt(_ what: String, _ work: () async throws -> Void) async {
        do { try await work() } catch { say("\(what): \(error.localizedDescription)", error: true) }
    }

    func open(_ doc: PageState.Doc?) {
        let next = doc?.kind == "class" ? doc?.slug : nil
        guard next != name else { return }
        (name, info, shelf, results, specimen, variant, seen) = (next, nil, [], [], "", "base", "")
        if next != nil { Task { await load() } }
    }

    func load() async {
        guard let n = name else { return }
        await attempt("Could not load the class") {
            async let info = Server.shared.classInfo(n)
            async let shelf = Server.shared.specimens(n)
            async let results = Server.shared.specimenResults(n)
            let found = try await (info, shelf, results)
            guard name == n else { return }
            (self.info, self.shelf, self.results) = found
            if !found.0.variants.contains(where: { $0.name == variant }) { variant = "base" }
            // the preview follows the newest build, whoever ran it (you or Claude)
            let was = specimen
            if let newest = found.2.filter({ $0.variant == variant }).max(by: { $0.built_at < $1.built_at }), newest.built_at > seen {
                seen = newest.built_at
                if !isBuilding { specimen = newest.specimen }
            }
            if specimen.isEmpty { specimen = found.0.specimens.first ?? found.1.first?.name ?? "two-column-paper" }
            if specimen != was { show(false) }
        }
    }

    func result(_ s: String? = nil, _ v: String? = nil) -> SpecimenResult? { results.first { $0.specimen == s ?? specimen && $0.variant == v ?? variant } }

    /// The class itself was built: its info is stale, and so is the specimen on show.
    func documentBuilt() async {
        await load()
        if model.tab == .specimen { await build() }
    }
    func buildMissing() { if result() == nil, !isBuilding { Task { await build() } } }

    func build(_ specimens: [String]? = nil, variants: [String]? = nil) async {
        guard let n = name, !isBuilding, !specimen.isEmpty else { return }
        let specimens = specimens ?? [specimen], variants = variants ?? [variant]
        isBuilding = true
        defer { isBuilding = false }
        say("Building \(specimens.count == 1 ? specimens[0] : "\(specimens.count) specimens")" + (variants.count > 1 ? " in \(variants.count) variants" : variants[0] == "base" ? "" : " [\(variants[0])]") + "…")
        await attempt("Specimen build") {
            let built = try await Server.shared.buildSpecimens(n, specimens, variants: variants)
            guard name == n else { return }
            results.removeAll { old in built.contains { $0.specimen == old.specimen && $0.variant == old.variant } }
            results += built
            seen = max(seen, built.map(\.built_at).max() ?? "")
            let bad = built.count { !$0.ok }, seconds = built.reduce(0) { $0 + $1.seconds }.formatted(.number.precision(.fractionLength(1)))
            say(built.count == 1 ? "\(built[0].specimen): \(built[0].summary) (\(seconds) s)" : "Built \(built.count) in \(seconds) s" + (bad > 0 ? ", \(bad) failed" : ""), error: bad > 0)
        }
        if model.tab == .specimen { show(true) }
    }

    func pick(_ s: String? = nil, variant v: String? = nil) {
        if let s { specimen = s }
        if let v { variant = v }
        model.tab = .specimen
        show(false)
    }

    // ------------------------------------------------------------------ commands

    /// The class commands (app.ts has the same table). False for one that is not about a class.
    func run(_ id: String, _ args: String) -> Bool {
        let args = args.trimmingCharacters(in: .whitespaces)
        guard ["specimen", "build-specimens", "class-variant", "compare", "class-problem", "class-github", "class-release", "class-usage", "promote", "variants"].contains(id) else { return false }
        guard name != nil else { say("Open a class document first (:Classes)", error: true); return true }
        guard let info else {
            if id == "specimen" { model.tab = .specimen } // it shows once the class is here
            say("Loading the class…")
            return true
        }
        switch id {
        case "specimen":
            if !args.isEmpty, !shelf.contains(where: { $0.name == args }), !info.specimens.contains(args) { say("\(args) isn't on the shelf: trying it as a document") }
            pick(args.isEmpty ? nil : args)
        case "build-specimens":
            model.tab = .specimen
            Task { await build(info.specimens.isEmpty ? shelf.map(\.name) : info.specimens, variants: args == "all" ? ["all"] : [variant]) }
        case "class-variant":
            let v = args.isEmpty ? "base" : args
            guard info.variants.contains(where: { $0.name == v }) else { say("No variant \(v): \(info.variants.map(\.name).joined(separator: ", "))", error: true); break }
            pick(variant: v)
        case "compare": Task { await compare() }
        case "class-problem": goToProblem()
        case "class-github": Task { await github(args) }
        case "class-release": Task { await release(args) }
        case "class-usage":
            say(info.used_by.isEmpty ? "No document uses \(info.name) yet (Use in Document…)" : "\(info.name) is used by " + info.used_by.map { u in "\(u.slug) (\(u.ref)\(u.commit.map { " @ \($0.prefix(7))" } ?? ""))" }.joined(separator: ", "))
        case "variants":
            say("Variants: " + info.variants.map { v in v.kind == "options" ? "\(v.name) (\(v.options ?? ""))" : v.name }.joined(separator: ", ") + " · :Variant name shows one")
        default: promote(args.isEmpty ? variant : args, info)
        }
        return true
    }

    private func goToProblem() {
        guard let r = result() else { return say("Not built yet") }
        guard let p = r.firstPlaced else { return say("No problem with a line in this class") }
        let text = "\(p.file):\(p.line): \(p.message)"
        // specimen files are not in the class document; only the class's own files open
        guard !p.file.hasPrefix("specimen"), p.file.contains(/\.(cls|sty|clo|tex|bbx|cbx|def|cfg|lua)$/) else { return say(text) }
        host?.go(to: p.file, line: p.line)
        say(text, error: true)
    }

    /// Claude folds a variant into the class's defaults.
    private func promote(_ v: String, _ info: ClassInfo) {
        guard let def = info.variants.first(where: { $0.name == v }), def.kind != "base" else { return say("Pick a variant to promote (:Variant name, then :Promote)", error: true) }
        let what = def.kind == "options" ? "the option set \"\(def.options ?? "")\" (from [class] options in texdojo.toml)" : "the patch \(def.path ?? "")"
        Task {
            guard await host?.save() == true else { return }
            host?.askClaude("In class document \(info.name), make variant \"\(v)\" the class's default: fold \(what) into \(info.name).cls so the base variant looks like \"\(v)\" does now, then remove that variant (from [class] options, or delete the patch file). Keep every other option working. Build the specimens with `texdojo class specimens \(info.name)` before and after (or the compile_specimens tool) and say what changed.")
        }
    }

    func github(_ arg: String) async {
        guard let info else { return }
        let n = info.name
        await attempt("GitHub") {
            switch (info.github, arg) {
            case (nil, "sync"): say("Not linked to GitHub: :GitHub makes a repo, :GitHub owner/name links one", error: true)
            case (nil, _):
                say(arg.isEmpty ? "Making a private GitHub repo…" : "Linking \(arg)…")
                let g = try await Server.shared.linkGitHub(n, repo: arg)
                say(g.map { "Linked to \($0.repo) (\($0.label))" } ?? "Linked")
            case (let g?, "") where g.state == "conflict": say("\(g.detail ?? "Both sides changed"): :GitHub ours | theirs | markers", error: true)
            case (_, "ours"), (_, "theirs"), (_, "markers"):
                try await Server.shared.resolveGitHub(n, take: arg)
                say(arg == "markers" ? "Merged with conflict markers: fix them and save" : "Kept \(arg == "ours" ? "TeX dojo's" : "GitHub's") side")
            case (_, "unlink"):
                try await Server.shared.unlinkGitHub(n)
                say("Unlinked from GitHub (the repo stays)")
            default:
                let g = try await Server.shared.syncGitHub(n)
                say(g.map { "GitHub \($0.repo): \($0.label)" + ($0.detail.map { " (\($0))" } ?? "") } ?? "Synced", error: ["conflict", "error"].contains(g?.state))
            }
        }
        await load()
    }

    func release(_ version: String, commit: String? = nil) async {
        guard let info else { return }
        let v = version.replacing(/^v/, with: "")
        guard v.wholeMatch(of: /\d+(\.\d+)*([-.][\w.]+)?/) != nil else { return say("Usage: :ClassRelease 1.2", error: true) }
        await attempt("Release") {
            try await Server.shared.release(info.name, v, commit: commit)
            say("Released \(info.name) v\(v)" + (info.github == nil ? "" : " (pushed to GitHub)"))
        }
        await load()
    }

    func dismiss(_ request: ClassInfo.Release) async {
        guard let name else { return }
        await attempt("Release request") { try await Server.shared.dismissRelease(name, request.id) }
        await load()
    }

    /// Every variant's first page of this specimen, side by side.
    private func compare() async {
        guard let info, let name else { return }
        let missing = info.variants.map(\.name).filter { result(nil, $0) == nil }
        if !missing.isEmpty { await build([specimen], variants: missing) }
        host?.sheet(CompareSheet(workshop: self, name: name) { [weak self] picked in
            self?.host?.endSheet()
            if let picked { self?.pick(variant: picked) }
        }, resizable: true)
    }

    /// Picks a document and makes it use this class.
    func useInDocument() {
        guard let name else { return }
        host?.sheet(UseClassSheet(name: name) { [weak self] doc, isLive in
            self?.host?.endSheet()
            guard let self, let doc else { return }
            Task {
                await self.attempt("Could not set the class") {
                    let c = try await Server.shared.useClass(doc.id, name, ref: isLive ? "live" : "main").first { $0.name == name }
                    self.say("\(doc.title) now uses \(name)" + (c?.commit.map { " pinned at \($0.prefix(7))" } ?? " live"))
                }
                await self.load()
            }
        }, resizable: false)
    }
}

// ------------------------------------------------------------------ views

/// Over a specimen: which one, its variant and its problems, and what to do with the class.
struct SpecimenBar: View {
    let workshop: Workshop

    var body: some View {
        if let info = workshop.info {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Menu {
                        ForEach(workshop.shelf) { s in Button(s.title) { workshop.pick(s.name) }.help(s.description) }
                        Divider()
                        Button("Build All Specimens") { _ = workshop.run("build-specimens", "") }
                        Button("Build All in Every Variant") { _ = workshop.run("build-specimens", "all") }
                    } label: { Text(workshop.shelf.first { $0.name == workshop.specimen }?.title ?? workshop.specimen) }
                        .fixedSize()
                    if info.variants.count > 1 {
                        Picker("Variant", selection: Binding(get: { workshop.variant }, set: { workshop.pick(variant: $0) })) {
                            ForEach(info.variants) { v in Text(v.kind == "base" ? "base" : "\(v.name) (\(v.kind))").tag(v.name) }
                        }
                        .labelsHidden().fixedSize()
                    }
                    if workshop.isBuilding { ProgressView().controlSize(.small) } else { Button("Build") { Task { await workshop.build() } } }
                    Button { _ = workshop.run("class-problem", "") } label: { Text(workshop.result()?.summary ?? "not built").foregroundStyle(tint).lineLimit(1) }
                        .buttonStyle(.plain).help("Go to the first problem's line in the class")
                    Spacer(minLength: 0)
                    Menu("Class") {
                        Button("Compare Variants") { _ = workshop.run("compare", "") }.disabled(info.variants.count < 2)
                        Button("Use in Document…") { workshop.useInDocument() }
                        Button("Who Uses It") { _ = workshop.run("class-usage", "") }
                        Divider()
                        Button(info.github.map { "GitHub: \($0.repo) · \($0.label)" } ?? "Make a Private GitHub Repo…") { Task { await workshop.github(info.github == nil || info.github?.state == "conflict" ? "" : "sync") } }
                    }
                    .fixedSize()
                }
                .padding(.horizontal, 10).frame(height: 36)
                ForEach(info.release_requests ?? []) { q in
                    HStack {
                        Text("\(q.requested_by) asks to release v\(q.version) at \(q.commit.prefix(7))" + (q.note.isEmpty ? "" : ": \(q.note)")).lineLimit(2)
                        Spacer()
                        Button("Dismiss") { Task { await workshop.dismiss(q) } }
                        Button("Release") { Task { await workshop.release(q.version, commit: q.commit) } }.buttonStyle(.borderedProminent)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6).background(.yellow.opacity(0.12))
                }
                Divider()
            }
            .controlSize(.small).font(.callout)
            .background(.background)
        }
    }

    private var tint: Color {
        guard let r = workshop.result() else { return .secondary }
        return !r.ok || !r.errors.isEmpty ? .red : r.warnings.isEmpty && r.boxes.isEmpty ? .secondary : .orange
    }
}

private struct CompareSheet: View {
    let workshop: Workshop
    let name: String
    let pick: (String?) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 20)], spacing: 20) {
                    ForEach(workshop.info?.variants ?? []) { v in
                        Button { pick(v.name) } label: {
                            VStack(spacing: 6) {
                                Thumbnail(id: "class/\(name)/\(v.name)/\(workshop.specimen)/\(workshop.result(nil, v.name)?.built_at ?? "")", width: 220) { try await Server.shared.specimenPDF(name, variant: v.name, workshop.specimen) }
                                Text(v.name).fontWeight(v.name == workshop.variant ? .semibold : .regular)
                                Text(workshop.result(nil, v.name)?.summary ?? "not built").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(20)
            }
            Divider()
            HStack {
                Text("\(workshop.specimen) in every variant. Click one to show it.").foregroundStyle(.secondary)
                Spacer()
                Button("Done") { pick(nil) }.keyboardShortcut(.cancelAction)
            }
            .padding(16)
        }
        .frame(minWidth: 520, idealWidth: 820, minHeight: 360, idealHeight: 560)
    }
}

private struct UseClassSheet: View {
    let name: String
    let pick: (DocumentInfo?, Bool) -> Void
    @State private var docs: [DocumentInfo] = []
    @State private var query = ""
    @State private var selection: String?
    @State private var isLive = false
    private var shown: [DocumentInfo] { query.isEmpty ? docs : docs.filter { "\($0.title) \($0.slug)".localizedStandardContains(query) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Use \(name) in…").font(.headline)
            TextField("Find a document", text: $query).textFieldStyle(.roundedBorder).onSubmit(choose)
            List(shown, selection: $selection) { d in HStack { Text(d.title); Spacer(); Text(d.slug).foregroundStyle(.secondary) } }
            Toggle("Follow every change to the class instead of pinning today's commit", isOn: $isLive)
            Text("This writes the class into the document's texdojo.toml and points \\documentclass at it.").font(.caption).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { pick(nil, false) }.keyboardShortcut(.cancelAction)
                Button("Use Class", action: choose).keyboardShortcut(.defaultAction).disabled(selection == nil)
            }
        }
        .padding(16).frame(width: 520, height: 440)
        .onChange(of: query) { selection = shown.first?.id }
        .task {
            docs = ((try? await Server.shared.documents()) ?? []).filter { $0.kind != "class" && !$0.archived }
            selection = docs.first?.id
        }
    }
    private func choose() { if let d = shown.first(where: { $0.id == selection }) { pick(d, isLive) } }
}
