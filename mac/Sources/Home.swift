// The home screen: what to go on with, every document with its state, and the document
// classes (src/renderer/home.ts). The window's sidebar holds its places.

import PDFKit
import SwiftUI

@MainActor protocol HomeHost: AnyObject {
    func openDocument(_ id: String)
    func run(_ id: String, _ args: String)
    func sheet(_ view: some View, resizable: Bool)
    func endSheet()
    func say(_ text: String, _ isError: Bool)
    func export(_ doc: DocumentInfo, _ what: ExportKind)
    func renamed(_ doc: DocumentInfo)
    /// Puts the keys on the list on screen.
    func focusHome()
    /// Back to the open document, if there is one.
    func leaveHome()
}

enum ExportKind: String { case pdf, zip, folder }

@MainActor @Observable final class Home {
    enum Place: Hashable {
        case welcome, all, recent, agents, archived, classes, tag(String)
        var title: String {
            switch self {
            case .welcome: "Home"
            case .all: "All Documents"
            case .recent: "Recent"
            case .agents: "Agent Activity"
            case .archived: "Archived"
            case .classes: "Classes"
            case .tag(let t): t
            }
        }
    }
    var isShown = true
    var place = Place.welcome { didSet { if place != oldValue { (query, selection) = ("", nil) } } }
    private(set) var docs: [DocumentInfo] = []
    private(set) var archived: [DocumentInfo] = []
    private(set) var classes: [ClassInfo] = []
    private(set) var waiting: [WaitingSession] = []
    private(set) var problem: String?
    private(set) var isLoaded = false
    private(set) var server = ""
    var query = ""
    /// The id of the document or class picked in the list.
    var selection: String?
    var searchAsked = 0
    /// How many cards fit beside each other, for h j k l.
    @ObservationIgnored var columns = 3
    @ObservationIgnored weak var host: HomeHost?
    private(set) var all: [DocumentInfo] = []

    /// Documents that are not classes, which have their own place.
    func load() async {
        do {
            async let status = Server.shared.status()
            async let documents = Server.shared.documents()
            async let archived = Server.shared.documents(archived: true)
            async let review = Server.shared.waiting("review")
            async let active = Server.shared.waiting("active")
            async let classes = Server.shared.classes()
            all = try await documents
            docs = all.filter { $0.kind != "class" && !$0.archived }
            self.archived = ((try? await archived) ?? []).filter(\.archived)
            waiting = WaitingSession.current((try? await review) ?? []) + WaitingSession.current((try? await active) ?? [])
            self.classes = (try? await classes) ?? [] // an older server has none
            server = URL(string: await status.url)?.host() ?? ""
            problem = nil
        } catch { problem = error.localizedDescription }
        isLoaded = true
    }

    var recent: [DocumentInfo] { Array(docs.prefix(6)) }
    var last: DocumentInfo? { Prefs.lastDocument.flatMap { id in all.first { $0.id == id } } }
    var tags: [String] { Set(docs.flatMap(\.tags)).sorted() }
    func sessions(_ d: DocumentInfo) -> [WaitingSession] { waiting.filter { $0.document == d.id || $0.slug == d.slug } }

    func documents(in place: Place) -> [DocumentInfo] {
        switch place {
        case .welcome: recent
        case .recent: Array(docs.prefix(8))
        case .agents: docs.filter { !sessions($0).isEmpty || $0.last_editor?.contains(/(?i)claude|agent/) == true }
        case .archived: archived
        case .tag(let t): docs.filter { $0.tags.contains(t) }
        case .all, .classes: docs
        }
    }
    var shown: [DocumentInfo] {
        let list = documents(in: place), q = query.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? list : list.filter { d in ([d.title, d.slug] + d.tags).contains { $0.localizedStandardContains(q) } }
    }
    var shownClasses: [ClassInfo] {
        query.isEmpty ? classes : classes.filter { [$0.name, $0.title, $0.github?.repo ?? ""].contains { $0.localizedStandardContains(query) } }
    }
    /// The document a command acts on: the one picked here.
    var selected: DocumentInfo? { isShown && place != .classes ? shown.first { $0.id == selection } : nil }

    // ------------------------------------------------------------------ actions

    func open(_ id: String?) {
        guard let id else { return }
        if place == .classes, let c = classes.first(where: { $0.name == id }) { host?.openDocument(c.document_id) } else { host?.openDocument(id) }
    }

    func archive(_ d: DocumentInfo) {
        Task {
            do {
                try await Server.shared.update(d.id, ["archived": !d.archived])
                host?.say(d.archived ? "Restored \(d.title)" : "Archived \(d.title)", false)
                await load()
            } catch { host?.say("Could not change \(d.title): \(error.localizedDescription)", true) }
        }
    }

    func newDocument(from: DocumentInfo? = nil, template: String = "article", folder: Bool = false) {
        host?.sheet(NewDocumentForm(docs: docs, copyOf: from, template: template, startsWithFolder: folder, done: created), resizable: false)
    }
    private func created(_ d: DocumentInfo?) {
        host?.endSheet()
        guard let d else { return }
        host?.say("Created \(d.title) (\(d.slug))", false)
        host?.openDocument(d.id)
        Task { await load() }
    }

    func rename(_ d: DocumentInfo) {
        host?.sheet(RenameForm(doc: d) { [weak self] renamed in
            self?.host?.endSheet()
            guard let self, let renamed else { return }
            host?.say("Renamed to \(renamed.title) (\(renamed.slug))", false)
            host?.renamed(renamed)
            Task { await self.load() }
        }, resizable: false)
    }

    func newClass(_ name: String = "") {
        host?.sheet(NewClassForm(classes: classes, name: name) { [weak self] in self?.made($0, "Created class") }, resizable: false)
    }
    func linkClass(_ url: String = "") {
        host?.sheet(LinkClassForm(url: url) { [weak self] in self?.made($0, "Imported") }, resizable: false)
    }
    private func made(_ c: ClassInfo?, _ what: String) {
        host?.endSheet()
        guard let c else { return }
        let failed = c.github?.state == "error"
        host?.say("\(what) \(c.name)" + (c.github.map { failed ? "; GitHub: \($0.detail ?? "failed")" : " with \($0.repo)" } ?? ""), failed)
        host?.openDocument(c.document_id)
        Task { await load() }
    }

    // ------------------------------------------------------------------ keys

    func key(_ k: String) -> Bool {
        let ids = place == .classes ? shownClasses.map(\.name) : shown.map(\.id)
        let at = ids.firstIndex { $0 == selection }
        func move(_ by: Int) { if !ids.isEmpty { selection = ids[min(max((at ?? (by > 0 ? -1 : ids.count)) + (at == nil ? by.signum() : by), 0), ids.count - 1)] } }
        let cards = place == .welcome || place == .classes
        switch k {
        case "j", "down": move(cards ? columns : 1)
        case "k", "up": move(cards ? -columns : -1)
        case "l" where cards, "right" where cards: move(1)
        case "h" where cards, "left" where cards: move(-1)
        case "g": selection = ids.first
        case "G": selection = ids.last
        case "enter": open(selection)
        case "escape": if place == .welcome { host?.leaveHome() } else { place = .welcome }
        case "/": searchAsked += 1
        case "n": if place == .classes { newClass() } else { newDocument() }
        case "L" where place == .classes: linkClass()
        case "F",
             "f" where place == .welcome: newDocument(folder: true)
        case "a" where place == .welcome: place = .all
        case "c" where place == .welcome: place = .classes
        case "r" where place == .welcome: open(last?.id)
        case "1", "2", "3", "4", "5", "6":
            guard place == .welcome, let n = Int(k), ids.indices.contains(n - 1) else { return false }
            open(ids[n - 1])
        case "d", "A", "R":
            guard let d = selected else { return false }
            if k == "d" { newDocument(from: d) } else if k == "A" { archive(d) } else { rename(d) }
        default: return false
        }
        return true
    }
}

struct HomeSidebar: View {
    let home: Home

    var body: some View {
        List(selection: Binding(get: { home.place }, set: { if let p = $0 { home.place = p; home.host?.run("home", "stay"); home.host?.focusHome() } })) {
            item(.welcome, "house", nil)
            item(.all, "doc.on.doc", home.docs.count)
            item(.recent, "clock", min(8, home.docs.count))
            item(.agents, "sparkles", home.documents(in: .agents).count)
            item(.classes, "cone", home.classes.count)
            if !home.tags.isEmpty { Section("Tags") { ForEach(home.tags, id: \.self) { t in item(.tag(t), "tag", home.documents(in: .tag(t)).count) } } }
            Section { item(.archived, "archivebox", home.archived.count) }
        }
        .listStyle(.sidebar)
    }
    private func item(_ p: Home.Place, _ symbol: String, _ count: Int?) -> some View {
        Label(p.title, systemImage: symbol).badge(count ?? 0).tag(p)
    }
}

struct HomeView: View {
    let home: Home
    let model: WindowModel

    var body: some View {
        VStack(spacing: 0) {
            if let problem = home.problem, home.docs.isEmpty {
                ContentUnavailableView {
                    Label("Can't reach the server", systemImage: "wifi.exclamationmark")
                } description: { Text(problem) } actions: {
                    Button("Try Again") { Task { await home.load() } }
                    Button("Sign In…") { home.host?.run("sign-in", "") }
                }
            } else if !home.isLoaded { ProgressView() } else {
                switch home.place {
                case .welcome: Welcome(home: home)
                case .classes: ClassGrid(home: home)
                default: DocumentTable(home: home)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !model.message.isEmpty {
                Text(model.message).font(.callout).foregroundStyle(model.messageIsError ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)).lineLimit(2)
                    .padding(.horizontal, 20).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(.background)
        .task { await home.load() }
    }
}

/// The search field over a list, which / goes to and Esc leaves.
private struct SearchField: View {
    let home: Home
    let prompt: String
    @FocusState private var searching: Bool

    var body: some View {
        @Bindable var home = home
        TextField(prompt, text: $home.query).textFieldStyle(.roundedBorder).frame(width: 220)
            .focused($searching)
            .onSubmit { home.open(home.selection ?? (home.place == .classes ? home.shownClasses.first?.name : home.shown.first?.id)) }
            .onKeyPress(.escape) { home.query = ""; home.host?.focusHome(); return .handled }
            .onKeyPress(.downArrow) { home.host?.focusHome(); _ = home.key("down"); return .handled }
            .onChange(of: home.searchAsked) { searching = true }
    }
}

private struct Welcome: View {
    let home: Home

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("TeX dojo").font(.custom("Rosarivo", size: 40)) // the web app's welcome title
                    Text("\(home.docs.count) document\(home.docs.count == 1 ? "" : "s")" + (home.server.isEmpty ? "" : " on \(home.server)")).foregroundStyle(.secondary)
                }
                HStack(spacing: 10) {
                    if let last = home.last { action("Resume \(last.title)", "r") { home.open(last.id) }.buttonStyle(.borderedProminent) }
                    action("New Document", "n") { home.newDocument() }
                    action("From a Folder…", "f") { home.newDocument(folder: true) }
                    action("All Documents", "a") { home.place = .all }
                    action("Classes", "c") { home.place = .classes }
                }
                .controlSize(.large)
                if !waiting.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Waiting on you").font(.headline)
                        ForEach(waiting) { w in
                            Button { home.open(w.doc) } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: w.symbol).foregroundStyle(w.tint).frame(width: 18)
                                    VStack(alignment: .leading) { Text(w.title); Text(w.detail).font(.caption).foregroundStyle(.secondary) }
                                    Spacer(minLength: 0)
                                }
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain).disabled(w.doc == nil)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: 12) {
                    Text("Recent").font(.headline)
                    if home.recent.isEmpty { Text("No documents yet. Press n to make one.").foregroundStyle(.secondary) }
                    CardGrid(home: home, width: 170) {
                        ForEach(Array(home.recent.enumerated()), id: \.element.id) { i, d in
                            Card(isSelected: home.selection == d.id) { home.open(d.id) } picture: {
                                Thumbnail(id: "\(d.id)/\(d.last_good_build?.commit ?? "")", width: 150) { try await Server.shared.pdf(d) }
                            } text: {
                                Text(d.title).fontWeight(.medium).lineLimit(1)
                                Text(age(d.updated_at) + (d.last_editor.map { " by \($0)" } ?? "") + " · \(i + 1)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            }
                            .contextMenu { DocumentActions(home: home, doc: d) }
                        }
                    }
                }
            }
            .padding(32).frame(maxWidth: 980, alignment: .leading).frame(maxWidth: .infinity)
        }
    }

    private func action(_ title: String, _ key: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { HStack(spacing: 8) { Text(title).lineLimit(1); Text(key).font(.callout.monospaced()).opacity(0.6) } }
    }

    private struct Waiting: Identifiable {
        var id: String
        var title: String
        var detail: String
        var symbol: String
        var tint: Color
        var doc: String?
    }
    private var waiting: [Waiting] {
        let sessions = home.waiting.map { s in
            let d = home.all.first { $0.id == s.document || $0.slug == s.slug }, isReady = s.status == "review"
            return Waiting(id: s.id, title: "\(s.identity) \(isReady ? "finished work on" : "is working on") \(d?.title ?? s.slug)", detail: (isReady ? "Ready for review · " : "") + "\(s.branch) · \(age(s.last_active_at))", symbol: isReady ? "checkmark.circle.fill" : "ellipsis.circle", tint: isReady ? .accentColor : .secondary, doc: d?.id)
        }
        let failed = home.docs.filter { d in d.last_build.map { !["ok", "running"].contains($0.status) } ?? false }.prefix(3).map { d in
            Waiting(id: "build \(d.id)", title: "\(d.title) failed to build", detail: "\(d.last_build!.status) · \(age(d.last_build!.started_at))", symbol: "xmark.octagon.fill", tint: .red, doc: d.id)
        }
        return sessions + failed
    }
}

/// Cards as wide as asked, and how many fit beside each other.
private struct CardGrid<Content: View>: View {
    let home: Home
    let width: CGFloat
    @ViewBuilder let content: Content
    private let gap: CGFloat = 14

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: width), spacing: gap)], alignment: .leading, spacing: gap) { content }
            .onGeometryChange(for: Int.self) { max(1, Int(($0.size.width + gap) / (width + gap))) } action: { home.columns = $0 }
    }
}

private struct Card<Picture: View, Words: View>: View {
    let isSelected: Bool
    let open: () -> Void
    @ViewBuilder let picture: Picture
    @ViewBuilder let text: Words

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 4) {
                picture.frame(maxWidth: .infinity)
                text
            }
            .padding(10)
            .background(isSelected ? AnyShapeStyle(.tint.opacity(0.16)) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 14))
            .overlay { if isSelected { RoundedRectangle(cornerRadius: 14).strokeBorder(.tint, lineWidth: 2) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// What can be done with a document, in its menus.
private struct DocumentActions: View {
    let home: Home
    let doc: DocumentInfo

    var body: some View {
        Button("Open") { home.open(doc.id) }
        Button("Rename…") { home.rename(doc) }
        Button("Duplicate…") { home.newDocument(from: doc) }
        Button(doc.archived ? "Restore" : "Archive") { home.archive(doc) }
        Divider()
        Button("Export PDF…") { home.host?.export(doc, .pdf) }
        Button("Export Source as Zip…") { home.host?.export(doc, .zip) }
        Button("Export Source to Folder…") { home.host?.export(doc, .folder) }
    }
}

private struct DocumentTable: View {
    let home: Home

    var body: some View {
        @Bindable var home = home
        let list = home.shown
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(home.place.title).font(.title2.bold())
                Text("\(list.count)").foregroundStyle(.secondary)
                Spacer()
                SearchField(home: home, prompt: "Titles, short names, tags")
                Button("From a Folder…") { home.newDocument(folder: true) }
                Button("New Document") { home.newDocument() }.buttonStyle(.borderedProminent)
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            HStack(spacing: 0) {
                Table(list, selection: $home.selection) {
                    TableColumn("Title") { d in
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 6) { Text(d.title).lineLimit(1); if d.kind == "snippets" { Text("snippets").font(.caption).foregroundStyle(.secondary) } }
                            Text(d.slug).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                    }
                    .width(min: 160, ideal: 260)
                    TableColumn("Tags") { d in Text(d.tags.joined(separator: ", ")).foregroundStyle(.secondary) }.width(min: 50, ideal: 90)
                    TableColumn("Last edit") { d in Text(age(d.updated_at)) }.width(min: 60, ideal: 80)
                    TableColumn("By") { d in Text(d.last_editor ?? "").foregroundStyle(.secondary) }.width(min: 50, ideal: 80)
                    TableColumn("Build") { d in BuildLabel(build: d.last_build) }.width(min: 60, ideal: 80)
                    TableColumn("Agent") { d in Text(home.sessions(d).map { $0.status == "review" ? "Review ready" : "Working" }.joined(separator: ", ")).foregroundStyle(.secondary) }.width(min: 50, ideal: 90)
                }
                .contextMenu(forSelectionType: String.self) { ids in
                    if let d = list.first(where: { $0.id == ids.first }) { DocumentActions(home: home, doc: d) }
                } primaryAction: { home.open($0.first) }
                .overlay { if list.isEmpty { if home.query.isEmpty { ContentUnavailableView("Nothing here yet", systemImage: "doc") } else { ContentUnavailableView.search(text: home.query) } } }
                if let d = home.selected {
                    Divider()
                    DocumentDetail(home: home, doc: d).frame(width: 250)
                }
            }
            .task(id: home.place) { if home.selection == nil { home.selection = home.shown.first?.id } }
        }
    }
}

private struct BuildLabel: View {
    let build: DocumentInfo.Build?
    var body: some View {
        if let build {
            let isOK = build.status == "ok", isRunning = build.status == "running"
            Label(isOK ? "Built" : isRunning ? "Building" : "Failed", systemImage: isOK ? "checkmark.circle.fill" : isRunning ? "clock" : "xmark.octagon.fill")
                .foregroundStyle(isOK ? .green : isRunning ? .orange : .red)
        } else { Text("Never").foregroundStyle(.secondary) }
    }
}

private struct DocumentDetail: View {
    let home: Home
    let doc: DocumentInfo

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Thumbnail(id: "\(doc.id)/\(doc.last_good_build?.commit ?? "")", width: 190) { try await Server.shared.pdf(doc) }.frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: 2) {
                    Text(doc.title).font(.headline)
                    Text(age(doc.updated_at) + (doc.last_editor.map { " by \($0)" } ?? "")).foregroundStyle(.secondary)
                }
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 5) {
                    row("Engine", "\(doc.engineName) · \(doc.main)")
                    row("Version", doc.head.map { String($0.prefix(7)) } ?? "none")
                    row("Last build", doc.last_build.map { "\($0.status) · \(age($0.started_at))" } ?? "never")
                    row("Packages", doc.packages.isEmpty ? "none extra" : doc.packages.map { $0.replacing(/^\w+:/, with: "") }.joined(separator: ", "))
                    if let shell = doc.shell_escape, let text = Self.shell(shell) { row("Shell escape", text) }
                    let sessions = home.sessions(doc)
                    if !sessions.isEmpty { row("Agents", sessions.map { "\($0.identity): \($0.status)" }.joined(separator: ", ")) }
                }
                .font(.callout)
                if let ssh = doc.ssh { Text(ssh).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled) }
                HStack {
                    Button("Open") { home.open(doc.id) }.buttonStyle(.borderedProminent)
                    Menu("More") { DocumentActions(home: home, doc: doc) }.fixedSize()
                }
            }
            .padding(16)
        }
    }
    private func row(_ name: String, _ value: String) -> some View { GridRow { Text(name).foregroundStyle(.secondary); Text(value).textSelection(.enabled) } }
    private static func shell(_ v: JSON) -> String? {
        switch v {
        case .bool(let on): on ? "on" : "off"
        case .string(let s): s
        case .array: v.strings.joined(separator: ", ")
        default: nil
        }
    }
}

private struct ClassGrid: View {
    let home: Home
    @AppStorage("classList") private var asList = false
    /// Which specimen each card shows.
    @State private var flipped: [String: Int] = [:]

    var body: some View {
        @Bindable var home = home
        let list = home.shownClasses
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("Document Classes").font(.title2.bold())
                Text("\(list.count)").foregroundStyle(.secondary)
                Picker("View", selection: $asList) { Image(systemName: "square.grid.2x2").tag(false).accessibilityLabel("Thumbnails"); Image(systemName: "list.bullet").tag(true).accessibilityLabel("List") }
                    .pickerStyle(.segmented).buttonBorderShape(.capsule).labelsHidden().fixedSize()
                Spacer()
                SearchField(home: home, prompt: "Classes")
                Button("Link a Repo…") { home.linkClass() }
                Button("New Class") { home.newClass() }.buttonStyle(.borderedProminent)
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            if list.isEmpty {
                if home.query.isEmpty { ContentUnavailableView("No classes yet", systemImage: "cone", description: Text("A class is a .cls file with its own document. Press n to make one.")) } else { ContentUnavailableView.search(text: home.query) }
            } else if asList { table(list, $home.selection) } else {
                ScrollView {
                    CardGrid(home: home, width: 210) { ForEach(list) { card($0) } }.padding(20)
                }
            }
        }
    }

    private func card(_ c: ClassInfo) -> some View {
        let specimens = c.specimens.isEmpty ? ["two-column-paper"] : c.specimens, i = (flipped[c.name] ?? 0) % specimens.count
        return Card(isSelected: home.selection == c.name) { home.open(c.name) } picture: {
            Thumbnail(id: "class/\(c.name)/\(specimens[i])/\(c.head ?? "")", width: 190) { try await Server.shared.specimenPDF(c.name, variant: "base", specimens[i]) }
                .overlay(alignment: .bottom) {
                    if specimens.count > 1 {
                        HStack {
                            Button { flipped[c.name] = i + specimens.count - 1 } label: { Image(systemName: "chevron.left") }.accessibilityLabel("Previous specimen")
                            Text(specimens[i]).font(.caption).lineLimit(1)
                            Button { flipped[c.name] = i + 1 } label: { Image(systemName: "chevron.right") }.accessibilityLabel("Next specimen")
                        }
                        .buttonStyle(.borderless).padding(.horizontal, 8).padding(.vertical, 4).glassEffect().padding(6)
                    }
                }
        } text: {
            HStack { Text(c.name).font(.body.monospaced().weight(.medium)); if let n = c.release_requests?.count, n > 0 { Text("\(n) release request\(n == 1 ? "" : "s")").font(.caption).foregroundStyle(.orange) } }
            Text([c.releases.first, c.github.map { "GitHub \($0.label)" }, "used by \(c.used_by.count)", age(c.updated_at)].compactMap(\.self).joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    private func table(_ list: [ClassInfo], _ selection: Binding<String?>) -> some View {
        Table(list, selection: selection) {
            TableColumn("Class") { Text($0.name).font(.body.monospaced()) }
            TableColumn("Version") { Text($0.head.map { String($0.prefix(7)) } ?? "").font(.callout.monospaced()).foregroundStyle(.secondary) }.width(70)
            TableColumn("Release") { Text($0.releases.first ?? "") }.width(70)
            TableColumn("GitHub") { Text($0.github.map { "\($0.repo) · \($0.label)" } ?? "") }
            TableColumn("Used by") { Text($0.used_by.map(\.slug).joined(separator: ", ")) }
            TableColumn("Changed") { Text(age($0.updated_at)).foregroundStyle(.secondary) }.width(80)
        }
        .contextMenu(forSelectionType: String.self) { _ in } primaryAction: { home.open($0.first) }
    }
}

// ------------------------------------------------------------------ thumbnails

/// The first page of a PDF in a letter-shaped slot, fetched once for each id.
struct Thumbnail: View {
    let id: String
    let width: CGFloat
    let load: () async throws -> Data?
    @State private var image: NSImage?
    @State private var isMissing = false
    @MainActor private static var cache: [String: NSImage] = [:]

    var body: some View {
        ZStack {
            if let image { Image(nsImage: image).resizable().aspectRatio(contentMode: .fit).background(.white) } else {
                RoundedRectangle(cornerRadius: 4).fill(.quaternary.opacity(0.5))
                if isMissing { Text("No PDF yet").font(.caption).foregroundStyle(.secondary) } else { ProgressView().controlSize(.small) }
            }
        }
        .clipShape(.rect(cornerRadius: 4))
        .shadow(color: .black.opacity(image == nil ? 0 : 0.18), radius: 4, y: 1)
        .frame(width: width, height: width * 11 / 8.5)
        .accessibilityHidden(true)
        .task(id: id) {
            if let kept = Self.cache[id] { return image = kept }
            (image, isMissing) = (nil, false)
            guard let data = try? await load(), let pdf = PDFDocument(data: data), let page = pdf.page(at: 0) else { return isMissing = !Task.isCancelled }
            let made = withExtendedLifetime(pdf) { page.image(scale: 2 * width / max(page.bounds(for: .cropBox).width, 1)) } // a page does not keep its document
            Self.cache[id] = made
            if !Task.isCancelled { image = made }
        }
    }
}
