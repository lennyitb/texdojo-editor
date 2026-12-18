// The right half of a window: builds, the PDF pages, the log and its problems, and the
// document's change feed.

import PDFKit
import SwiftUI
import UniformTypeIdentifiers

enum BuildState: Equatable { case none, running, ok, failed }
enum PreviewTab: String, CaseIterable, Identifiable {
    /// `figure` while one is edited in place, `specimen` in a class.
    case pdf = "PDF", figure = "Figure", specimen = "Specimen", problems = "Problems", log = "Log", history = "History"
    var id: Self { self }
    /// It shows in the PDF page, not in a native list.
    var isPages: Bool { [.pdf, .figure, .specimen].contains(self) }
    /// Its icon in the preview's bar.
    func symbol(warnings: Bool) -> String {
        switch self {
        case .pdf: "doc.richtext"
        case .figure: "chart.xyaxis.line"
        case .specimen: "testtube.2"
        case .problems: warnings ? "exclamationmark.triangle.fill" : "exclamationmark.triangle"
        case .log: "text.alignleft"
        case .history: "clock.arrow.circlepath"
        }
    }
}

/// What the PDF page can show for a document. Each keeps its own reading position there.
enum PageView: Hashable {
    case doc, board(String), figure(String), specimen(String, variant: String)
    var key: String {
        switch self {
        case .doc: "doc"
        case .board(let name): "board:\(name)"
        case .figure(let board): "figure:\(board)"
        case .specimen(let name, let variant): "specimen:\(name):\(variant)"
        }
    }
}

/// What Claude does with this document's builds, for the line over the preview.
struct ClaudeActivity: Equatable {
    enum Kind: Equatable { case building(Date), failed(String?), built, looking(Int) }
    var kind: Kind
    var who: String
    var session: String?
    var commit = ""
    var isDraft = false
}

/// A version's PDF shown in place of the document's: a turn's, or a draft Claude just built.
struct ShownVersion: Equatable {
    var commit: String
    var label: String
    /// It came on its own while following Claude, and goes when the turn lands.
    var isDraft = false
}

@MainActor final class Preview {
    let model: WindowModel
    let pane = WebPane(page: "pdf.html")
    /// Sends an event to the editor page.
    var toEditor: (String, Any) -> Void = { _, _ in }

    private var doc: PageState.Doc?
    private var feed: Task<Void, Never>?
    private var refreshing: Task<Void, Never>?
    /// What was fetched for each view, the event that shows it, and its files.
    private var shown: [PageView: (outputs: BuildOutputs, event: [String: Any], files: [String: Data])] = [:]
    /// The view the page has, or waits for.
    private var onPage = PageView.doc
    /// The board on screen in the editor, as the page described it.
    private var board: (name: String, view: [String: Any])?
    private var live: LiveFigure?
    private var triedBoard: String?
    private var liveBuilding = false, liveAgain = false
    private var builds = 0
    private var buildAgain = false
    /// A failed build opened Problems, so the next good one goes back to the pages.
    private var openedProblems = false
    private var claudePage: (page: Int, label: String)?
    /// The version shown instead of the document's build.
    private var versionFiles: [String: Data] = [:]
    private var versionEvent: [String: Any]?
    private var activityEnds: Task<Void, Never>?
    /// The class workshop, for a document that is one.
    let workshop: Workshop
    /// The title of the chat a build came from.
    var chatTitle: (String?) -> String? = { _ in nil }
    /// A turn's draft isn't news: its chat accepts edits and nothing was edited since it began
    /// (src/shared/drafts.ts has the same rule).
    var skipDraft: (String?) -> Bool = { _ in false }

    init(model: WindowModel) {
        self.model = model
        workshop = Workshop(model: model)
        workshop.show = { [weak self] in self?.viewChanged(again: $0) }
    }

    private func say(_ text: String, error: Bool = false) {
        model.message = text
        model.messageIsError = error
    }

    // ------------------------------------------------------------------ the document

    func show(_ next: PageState.Doc?) {
        guard next?.id != doc?.id else { return doc = next }
        feed?.cancel()
        doc = next
        (shown, onPage, board, live) = ([:], .doc, nil, nil)
        claudePage = nil
        (buildAgain, liveAgain) = (false, false)
        model.serverBuilding = false
        (versionFiles, versionEvent) = ([:], nil)
        pane.files.build = [:]
        pane.send("clear")
        model.version = nil
        model.claude = nil
        model.pdf = PdfState()
        model.log = ""
        model.problems = []
        model.build = .none
        model.tab = .pdf
        model.hasPDF = false
        model.live = nil
        model.board = nil
        workshop.open(next)
        guard let next else { return }
        refresh()
        let heard: @Sendable (DocEvent) async -> Void = { [weak self] in await self?.changed($0, in: next.id) }
        feed = Task { await Server.shared.follow(next.id, heard) }
    }

    func close() {
        feed?.cancel()
        doc = nil
    }

    /// The page loaded, at first or again after WebKit restarted it.
    func pageReady() {
        pane.send("latch", ["on": model.latch])
        pane.send("latch-file", ["path": model.page.current as Any? ?? NSNull()])
        if let event = versionEvent ?? shown[onPage]?.event { pane.send("show-build", event) }
    }

    // ------------------------------------------------------------------ views

    private var view: PageView {
        if model.tab == .figure, let live { return .figure(live.board) }
        if model.tab == .specimen, doc?.kind == "class", !workshop.specimen.isEmpty { return .specimen(workshop.specimen, variant: workshop.variant) }
        if model.tab.isPages { return board.map { .board($0.name) } ?? .doc }
        return onPage // a list covers the page, which stays as it is
    }

    /// Another view may be due: shows what is here of it at once, and fetches the newest.
    func viewChanged(again: Bool = false) {
        let next = view
        guard doc != nil, next != onPage || again else { return }
        onPage = next
        if model.version?.isDraft == true || next != .doc { closeVersion() }
        if versionEvent == nil {
            if let s = shown[next] { offer(s.event, s.files) } else { model.hasPDF = false }
            tellSnippets()
        }
        refresh()
    }

    /// The editor opened, changed or left a snippet board.
    func show(board name: String?, _ view: [String: Any]) {
        let was = board
        board = name.map { ($0, view) }
        model.board = name
        if was?.name != name {
            triedBoard = nil
            return viewChanged()
        }
        guard let name, let s = shown[.board(name)], !NSDictionary(dictionary: was?.view ?? [:]).isEqual(to: view) else { return }
        var event = s.event
        event["board"] = view
        shown[.board(name)]?.event = event
        if onPage == .board(name) { offer(event, s.files) }
    }

    /// Snippet commands in the editor need to know what the PDF's pages are.
    private func tellSnippets() {
        let data = versionEvent == nil ? shown[onPage]?.outputs.snippets : nil
        toEditor("snippets", ["build": data.flatMap { try? JSONSerialization.jsonObject(with: $0) } ?? NSNull()])
    }

    // ------------------------------------------------------------------ builds

    /// Builds what the editor has open: the snippet board, or the document.
    func build() {
        guard let doc else { return }
        if model.build == .running { return buildAgain = true }
        let board = board?.name
        model.build = .running
        model.log = ""
        Task {
            let began = ContinuousClock.now
            let sources = await Server.shared.sources(doc.id)
            var exit: Int?, problem: String?
            do {
                for try await event in Self.events(doc.id, board: board) {
                    switch event {
                    case .log(let text): if self.doc?.id == doc.id { model.log += text }
                    case .done(let code): exit = code
                    case .error(let text): problem = text
                    case .other: break
                    }
                }
            } catch { problem = error.localizedDescription }
            guard self.doc?.id == doc.id else { return }
            let what = board.map { "Built board \($0)" } ?? "Built"
            let done = "\(what) in \(seconds(since: began))"
            if exit == 0, problem == nil {
                model.build = .ok
                say(done)
                if openedProblems, model.tab == .problems { model.tab = .pdf }
                openedProblems = false
            } else {
                model.build = .failed
                let name = board == nil ? "Build" : "Board build"
                say(problem.map { "\(name) error: \($0)" } ?? exit.map { "\(name) failed (exit \($0))" } ?? "\(name) stopped at the time limit", error: true)
                // a board's problems show on its own pages
                if board == nil, model.tab == .pdf { openedProblems = true; model.tab = .problems }
            }
            let view: PageView = board.map { .board($0) } ?? .doc
            await refresh(sources).value
            if model.build == .ok, onPage == view, let trouble = SnippetReport(shown[view]?.outputs.snippets)?.trouble(board == nil ? "snippet" : "variant") { say("\(done); \(trouble)", error: true) }
            if doc.kind == "class", board == nil { await workshop.documentBuilt() }
            if buildAgain {
                buildAgain = false
                build()
            }
        }
    }

    private func seconds(since began: ContinuousClock.Instant) -> String {
        (ContinuousClock.now - began).formatted(.units(allowed: [.seconds], width: .narrow, fractionalPart: .show(length: 1)))
    }

    private static func events(_ id: String, board: String?) -> AsyncThrowingStream<BuildEvent, Error> {
        AsyncThrowingStream { out in
            let task = Task {
                do {
                    try await Server.shared.build(id, board: board) { out.yield($0) }
                    out.finish()
                } catch { out.finish(throwing: error) }
            }
            out.onTermination = { _ in task.cancel() }
        }
    }

    // Edit in place: the figure stays in the document, and a board with no variants builds just
    // it, in about a second, on every save.

    func show(live next: LiveFigure?) {
        live = next
        model.live = next.map { .init(what: $0.what) }
        liveAgain = false
        if next == nil { if model.tab == .figure { model.tab = .pdf } } else {
            model.tab = .figure
            buildLive()
        }
        viewChanged()
    }

    func saved() { if live != nil { buildLive() } }

    private func buildLive() {
        guard let doc, let live else { return }
        if liveBuilding { return liveAgain = true }
        liveBuilding = true
        model.live?.state = "building…"
        Task {
            let began = ContinuousClock.now
            var exit: Int?, problem: String?, log = ""
            do {
                for try await event in Self.events(doc.id, board: live.board) {
                    switch event {
                    case .log(let text): log += text
                    case .done(let code): exit = code
                    case .error(let text): problem = text
                    case .other: break
                    }
                }
            } catch { problem = error.localizedDescription }
            liveBuilding = false
            guard self.doc?.id == doc.id, self.live == live else { return }
            if exit == 0, problem == nil { model.live?.state = seconds(since: began) } else {
                model.live?.state = "failed"
                if problem == nil { model.log = log }
                say(problem.map { "Figure build: \($0)" } ?? "The figure didn't build (\(exit.map { "exit \($0)" } ?? "time limit")): the Log has why", error: true)
            }
            if model.tab == .figure { refresh() }
            if liveAgain {
                liveAgain = false
                buildLive()
            }
        }
    }

    // ------------------------------------------------------------------ fetching

    /// Fetches the newest build of the view on the page, one fetch at a time, and shows it if
    /// it is not there yet.
    @discardableResult func refresh(_ sources: Data? = nil) -> Task<Void, Never> {
        let task = Task { [before = refreshing] in
            await before?.value
            guard let doc else { return }
            let view = onPage
            do {
                let text = if let sources { sources } else { await Server.shared.sources(doc.id) }
                var o: BuildOutputs?
                switch view {
                case .doc: o = try await Server.shared.outputs(doc.id, main: doc.main)
                case .board(let name): o = try await Server.shared.boardOutputs(doc.id, name)
                case .figure(let name): o = try await Server.shared.boardOutputs(doc.id, name)
                case .specimen(let name, let variant): o = try await Server.shared.specimenPDF(doc.slug, variant: variant, name).map { BuildOutputs(pdf: $0) }
                }
                guard self.doc?.id == doc.id else { return }
                if view == .doc, let log = o?.log {
                    if model.build != .running { model.log = log }
                    toEditor("build-log", ["log": log])
                }
                if case .figure = view {
                    if let first = SnippetReport(o?.snippets)?.snippets.flatMap(\.errors).first { say("The figure has errors: \(first.file):\(first.line): \(first.message)", error: true) }
                    o?.synctex = nil
                    o?.snippets = nil // the pages are the figure, not the document
                }
                guard let o, let pdf = o.pdf else { return missing(view) }
                display(o, pdf, text, view, main: doc.main)
            } catch { say("Could not fetch the build: \(error.localizedDescription)", error: true) }
        }
        refreshing = task
        return task
    }

    private func missing(_ view: PageView) {
        guard view == onPage else { return }
        switch view {
        case .doc: if model.build == .none { say("No build yet: ⌘S builds") }
        case .board(let name):
            // once: a board that does not build would go round and round
            guard model.build != .running, triedBoard != name else { return }
            triedBoard = name
            say("This board has no build yet: building it")
            build()
        case .figure: break
        case .specimen: workshop.buildMissing()
        }
    }

    private func display(_ o: BuildOutputs, _ pdf: Data, _ sources: Data, _ view: PageView, main: String) {
        if model.build == .none { model.build = .ok }
        if let was = shown[view]?.outputs, was.pdf == pdf, was.synctex == o.synctex, was.snippets == o.snippets {
            if view == onPage, versionEvent == nil { model.hasPDF = true }
            return
        }
        builds += 1
        let base = "build/\(builds)"
        var files = ["\(base)/pdf": pdf, "\(base)/sources": sources]
        files["\(base)/synctex"] = o.synctex
        files["\(base)/snippets"] = o.snippets
        var event: [String: Any] = ["base": base, "synctex": o.synctex != nil, "snippets": o.snippets != nil, "main": main, "view": view.key]
        if case .board(let name) = view, let board, board.name == name {
            event["main"] = ".snippets/\(name).tex"
            event["board"] = board.view
        }
        shown[view] = (o, event, files)
        guard view == onPage, versionEvent == nil else { return }
        offer(event, files)
        tellSnippets()
    }

    private func offer(_ event: [String: Any], _ files: [String: Data]) {
        pane.files.build = files
        model.hasPDF = true
        pane.send("show-build", event)
    }

    // ------------------------------------------------------------------ other versions

    /// Shows a version's PDF until it is closed. It has no SyncTeX.
    func show(version commit: String, label: String, isDraft: Bool = false) async {
        guard let doc else { return }
        do {
            guard let pdf = try await Server.shared.pdf(doc.id, rev: commit) else {
                if !isDraft { say("That turn has no PDF: its build failed, or it was cleaned up", error: true) }
                return
            }
            let sources = await Server.shared.sources(doc.id)
            guard self.doc?.id == doc.id else { return }
            builds += 1
            let base = "build/\(builds)"
            versionFiles = ["\(base)/pdf": pdf, "\(base)/sources": sources]
            versionEvent = ["base": base, "synctex": false, "snippets": false, "main": doc.main, "view": "version"]
            model.version = ShownVersion(commit: commit, label: label, isDraft: isDraft)
            if !isDraft { model.tab = .pdf }
            offer(versionEvent!, versionFiles)
            tellSnippets()
        } catch { say("Could not show that version: \(error.localizedDescription)", error: true) }
    }

    /// Back to the document's own PDF.
    func closeVersion() {
        guard model.version != nil else { return }
        (model.version, versionEvent, versionFiles) = (nil, nil, [:])
        tellSnippets()
        if let s = shown[onPage] { offer(s.event, s.files) } else {
            pane.files.build = [:]
            model.hasPDF = false
        }
    }

    /// The PDF on screen, with the file name it gets.
    var onScreen: (pdf: Data, name: String)? {
        guard let doc else { return nil }
        func named(_ title: String) -> String { Names.pdf(title: title, slug: doc.slug) }
        if let version = model.version { return versionFiles.first { $0.key.hasSuffix("/pdf") }.map { ($0.value, named("\(doc.title) (\(version.label))")) } }
        guard let pdf = shown[onPage]?.outputs.pdf else { return nil }
        switch onPage {
        case .doc: return (pdf, named(doc.title))
        case .board(let name), .figure(let name): return (pdf, named("\(doc.title) (\(name))"))
        case .specimen(let name, let variant): return (pdf, named("\(doc.slug) \(name)" + (variant == "base" ? "" : " \(variant)")))
        }
    }

    /// Puts a page on the clipboard as an image, three pixels to the point.
    func copy(page: Int) {
        guard let pdf = shown[onPage]?.outputs.pdf, let p = PDFDocument(data: pdf)?.page(at: page - 1) else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects([p.image(scale: 3)])
    }

    // ------------------------------------------------------------------ the change feed

    private func changed(_ event: DocEvent, in id: String) {
        guard doc?.id == id else { return }
        switch event {
        case .head(let commit, let editor):
            if let commit { toEditor("remote-head", ["commit": commit, "who": editor as Any? ?? NSNull()]) }
        case .build(let b):
            if b.by?.agent == true { claudeBuilt(b) }
            if b.on_main != false { model.serverBuilding = b.status == "running" }
            // this window's own build loads its PDF itself; after a pull the page asks for one
            guard b.status != "running", model.build != .running, b.commit == model.page.commit else { return }
            model.build = b.status == "ok" ? .ok : .failed
            refresh()
        case .view(let page, let board, let by):
            guard let page, board == nil else { return }
            let label = chatTitle(by.session) == nil ? name(of: by) : "Claude"
            claudePage = (page, label)
            show(ClaudeActivity(kind: .looking(page), who: name(of: by), session: by.session), for: 120)
            pane.send("claude-page", ["page": page, "label": label, "go": model.followClaude])
        case .board(let name): if model.build != .running, onPage == .board(name) || onPage == .figure(name), !liveBuilding { refresh() }
        case .other: break
        }
    }

    private func name(of by: DocEvent.By?) -> String {
        chatTitle(by?.session) ?? by?.name.map { $0 == "claude-code" ? "Claude Code" : $0 == "claude-ai" ? "Claude" : $0 } ?? "Claude"
    }

    private func claudeBuilt(_ b: DocEvent.Build) {
        let isDraft = b.on_main == false
        func activity(_ kind: ClaudeActivity.Kind) -> ClaudeActivity { .init(kind: kind, who: name(of: b.by), session: b.by?.session, commit: b.commit, isDraft: isDraft) }
        switch b.status {
        case "running":
            show(activity(.building(.now)), for: 900)
            pane.send("claude-build")
        case "ok":
            show(activity(.built), for: 3)
            // a turn still going built its branch: that draft shows until the turn lands on main
            if isDraft, model.followClaude, model.build != .running, !skipDraft(b.by?.session) { Task { await show(version: b.commit, label: "Claude's draft", isDraft: true) } }
            else if !isDraft, model.version?.isDraft == true { closeVersion() }
        default: show(activity(.failed(b.status == "timeout" ? "timed out" : b.error)), for: 900)
        }
    }

    private func show(_ activity: ClaudeActivity, for seconds: Double) {
        model.claude = activity
        activityEnds?.cancel()
        activityEnds = Task {
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { model.claude = nil }
        }
    }

    func goToClaudePage() {
        guard let claudePage else { return say("Claude has not looked at a page yet") }
        model.tab = .pdf
        // a new mark there counts as following again, whatever was scrolled since
        pane.send("claude-build")
        pane.send("claude-page", ["page": claudePage.page, "label": claudePage.label, "go": true])
    }

    // ------------------------------------------------------------------ the pages

    /// The page a source line is on in the document's PDF.
    func page(of file: String, line: Int) async -> Int? {
        try? await pane.webView.callAsyncJavaScript("return texdojo._pageOf(file, line)", arguments: ["file": file, "line": line], in: nil, contentWorld: .page) as? Int
    }

    func toggleLatch() {
        model.latch.toggle()
        UserDefaults.standard.set(model.latch, forKey: "latch")
        pane.send("latch", ["on": model.latch])
    }

    func print(from window: NSWindow?) {
        guard let (pdf, name) = onScreen, let window, let operation = PDFDocument(data: pdf)?.printOperation(for: .shared, scalingMode: .pageScaleDownToFit, autoRotate: true) else { return }
        operation.jobTitle = (name as NSString).deletingPathExtension
        operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }
}

// ------------------------------------------------------------------ views

extension PDFPage {
    /// The page as an image with this many pixels to the point, on white.
    func image(scale: CGFloat) -> NSImage {
        let box = bounds(for: .cropBox), turned = rotation % 180 != 0
        let size = turned ? NSSize(width: box.height, height: box.width) : box.size
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: max(1, Int(size.width * scale)), pixelsHigh: max(1, Int(size.height * scale)), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        rep.size = size // before the context is made: it scales by it
        if let context = NSGraphicsContext(bitmapImageRep: rep) {
            context.cgContext.setFillColor(.white)
            context.cgContext.fill(CGRect(origin: .zero, size: size))
            draw(with: .cropBox, to: context.cgContext)
            context.flushGraphics()
        }
        let image = NSImage(size: size)
        image.addRepresentation(rep)
        return image
    }
}

/// Over the preview: which of its views shows, the page, and the pages' tools.
struct PreviewBar: View {
    let model: WindowModel
    let workshop: Workshop
    let tool: (Layout.BarItem) -> Void

    var body: some View {
        VStack(spacing: 0) {
            tools.frame(height: 34)
            if model.tab == .specimen { SpecimenBar(workshop: workshop) }
            Spacer(minLength: 0)
        }
    }

    /// Too narrow for every tool: the zoom buttons go first (-, 0 and + still zoom).
    private var tools: some View {
        ViewThatFits(in: .horizontal) {
            row(zoom: true)
            row(zoom: false)
        }
        .buttonStyle(.borderless)
        .font(.callout)
        .lineLimit(1)
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottom) { Divider() }
    }

    private func row(zoom: Bool) -> some View {
        HStack(spacing: 10) {
            // the views are picked in the window's toolbar, over this bar (DocumentWindow.previewTabsItem)
            Text(model.tab.rawValue).fontWeight(.medium).fixedSize()
            if model.tab == .pdf, let board = model.board { Text("Board \(board)").foregroundStyle(.secondary).fixedSize() }
            if model.tab == .figure, let state = model.live?.state, !state.isEmpty { Text(state).foregroundStyle(.secondary).monospacedDigit().fixedSize() }
            if model.tab.isPages, model.hasPDF, model.pdf.pages > 0 {
                Text("\(model.pdf.page) / \(model.pdf.pages)").monospacedDigit().accessibilityLabel("Page \(model.pdf.page) of \(model.pdf.pages)").fixedSize()
                Text(model.pdf.fit ? "Fit" : "\(Int((model.pdf.scale * 75).rounded()))%").foregroundStyle(.secondary).monospacedDigit().fixedSize()
            }
            Spacer(minLength: 0)
            ForEach(Layout.shared.pdfTools.filter { zoom || !$0.id.hasPrefix("zoom-") }, id: \.id) { item in
                Button { tool(item) } label: { Image(systemName: item.symbol ?? "circle").frame(width: 18, height: 18) }
                    .help(Layout.shared.tooltips[item.id] ?? "")
                    .accessibilityLabel(item.tip ?? item.label ?? item.id)
                    .foregroundStyle(item.id == "latch-btn" && model.latch ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                    .accessibilityValue(item.id == "latch-btn" ? (model.latch ? "On" : "Off") : "")
                    .disabled(item.id == "build-btn" ? model.page.doc == nil : item.id != "latch-btn" && !model.hasPDF)
                    .fixedSize()
            }
        }
    }
}

/// Over the foot of the PDF: which version it is when it is not the document's own, and what
/// Claude is doing with its builds.
struct PreviewPills: View {
    let model: WindowModel
    let claude: (ClaudeActivity) -> Void
    let closeVersion: () -> Void

    var body: some View {
        GlassEffectContainer {
            HStack(spacing: 8) {
                if let version = model.version, model.tab.isPages {
                    Button(action: closeVersion) { Label(version.label, systemImage: "xmark").fontWeight(.medium) }
                        .help("Back to the document's PDF").accessibilityLabel("\(version.label): back to the document's PDF")
                        .padding(.horizontal, 12).padding(.vertical, 6).glassEffect(.regular.tint(.accentColor.opacity(0.2)).interactive())
                }
                if let activity = model.claude {
                    ClaudeLine(activity: activity) { claude(activity) }
                        .padding(.horizontal, 12).padding(.vertical, 6).glassEffect(.regular.interactive())
                }
            }
        }
        .buttonStyle(.plain).font(.callout).lineLimit(1)
        .frame(maxWidth: 420)
        .padding(10)
    }
}

/// "Fix the figure · building draft · 12 s". Pressing it goes where Claude is.
private struct ClaudeLine: View {
    let activity: ClaudeActivity
    let press: () -> Void

    var body: some View {
        Button(action: press) {
            HStack(spacing: 5) {
                Circle().fill(color).frame(width: 6, height: 6)
                // a long chat title gives way, never what happens
                Text(activity.who).truncationMode(.tail)
                Group {
                    switch activity.kind {
                    case .building(let since):
                        TimelineView(.periodic(from: since, by: 1)) { now in Text("· building\(activity.isDraft ? " draft" : "") · \(max(0, Int(now.date.timeIntervalSince(since)))) s").monospacedDigit() }
                    case .failed(let why): Text("· build failed\(why.map { ": \($0.prefix(40))" } ?? "")").help(why ?? "")
                    case .built: Text("· built")
                    case .looking(let page): Text("is looking at p. \(page)")
                    }
                }
                .fixedSize()
            }
            .foregroundStyle(.secondary)
        }
    }

    private var color: Color {
        switch activity.kind {
        case .building: .orange
        case .failed: .red
        case .built, .looking: .green
        }
    }
}

/// Over the PDF pages: the log or its problems, or what to do while there is no PDF.
struct PreviewCover: View {
    let model: WindowModel
    let history: History
    let workshop: Workshop
    let open: (Problem, _ focus: Bool) -> Void
    @State private var selection: Int?

    var body: some View {
        Group {
            switch model.tab {
            case .log:
                LogText(text: model.log)
                    .overlay { if model.log.isEmpty { ContentUnavailableView(model.build == .running ? "Waiting for the build" : "No build log", systemImage: "text.alignleft") } }
            case .problems:
                List(Array(model.problems.enumerated()), id: \.offset, selection: $selection) { _, p in
                    HStack(alignment: .firstTextBaseline) {
                        Image(systemName: p.kind == "error" ? "xmark.octagon.fill" : "exclamationmark.triangle.fill").foregroundStyle(p.kind == "error" ? .red : .orange).accessibilityLabel(p.kind)
                        Text(p.text).textSelection(.enabled)
                        Spacer()
                        if let file = p.file { Text(p.line.map { "\(file):\($0)" } ?? file).foregroundStyle(.secondary) }
                    }
                }
                .contextMenu(forSelectionType: Int.self) { _ in } primaryAction: { if let i = $0.first { open(model.problems[i], true) } }
                .onChange(of: selection) { _, i in if let i, model.problems.indices.contains(i) { open(model.problems[i], false) } }
                .onChange(of: model.problems) { selection = nil }
                .overlay { if model.problems.isEmpty { ContentUnavailableView("No problems", systemImage: "checkmark.circle", description: Text(model.build == .failed ? "The build failed, but its log names no problem. See Log." : "")) } }
            case .history: HistoryList(history: history)
            case .pdf, .figure, .specimen:
                if !model.hasPDF {
                    if model.tab == .specimen, !workshop.isBuilding, let r = workshop.result(), !r.ok {
                        ContentUnavailableView("This specimen didn't build", systemImage: "xmark.octagon", description: Text(r.errors.prefix(3).map { [$0.at, $0.message].compactMap(\.self).joined(separator: ": ") }.joined(separator: "\n")))
                    } else {
                        let isBuilding = model.build == .running || model.tab != .pdf
                        ContentUnavailableView(isBuilding ? "Building…" : "No PDF yet", systemImage: "doc.richtext", description: Text(isBuilding ? "" : "⌘S saves and builds"))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background)
    }
}

/// A text view, since a log has thousands of lines and grows while it is read.
private struct LogText: NSViewRepresentable {
    let text: String

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        if let view = scroll.documentView as? NSTextView {
            view.isEditable = false
            view.drawsBackground = false
            view.textContainerInset = NSSize(width: 8, height: 8)
            view.setAccessibilityLabel("Build log")
        }
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? NSTextView, let storage = view.textStorage, storage.string != text else { return }
        let old = storage.string
        let atEnd = scroll.contentView.bounds.maxY >= view.frame.height - 40
        let style: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular), .foregroundColor: NSColor.labelColor]
        if !old.isEmpty, text.hasPrefix(old) { storage.append(NSAttributedString(string: String(text.dropFirst(old.count)), attributes: style)) } else { storage.setAttributedString(NSAttributedString(string: text, attributes: style)) }
        if atEnd { view.scrollToEndOfDocument(nil) }
    }
}

/// The toolbar's build status; pressing it shows the problems, or the log without any.
struct BuildStatus: View {
    let model: WindowModel
    let press: () -> Void

    private var running: Bool { model.build == .running || model.serverBuilding }

    private var text: String {
        if model.serverBuilding, model.build != .running { return "Building…" }
        switch model.build {
        case .none: return "Not built"
        case .running: return "Building…"
        case .ok, .failed:
            let errors = model.problems.filter { $0.kind == "error" }.count, warnings = model.problems.count - errors
            var parts = [model.build == .ok ? "Built" : "Failed"]
            if errors > 0 { parts.append("\(errors) error\(errors == 1 ? "" : "s")") }
            if warnings > 0 { parts.append("\(warnings) warning\(warnings == 1 ? "" : "s")") }
            return parts.joined(separator: " · ")
        }
    }

    var body: some View {
        Group {
            Button(action: press) {
                HStack(spacing: 6) {
                    if running { ProgressView().controlSize(.mini) } else {
                        Circle().fill(model.build == .ok ? .green : model.build == .failed ? .red : .secondary).frame(width: 7, height: 7)
                    }
                    Text(text).font(.callout).fixedSize()
                }
                .padding(.horizontal, 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help("Show the build's problems")
        }
        .frame(height: 28)
        .opacity(model.page.doc == nil ? 0 : 1)
        .disabled(model.page.doc == nil)
    }
}

/// The server's address and token. The token is checked, then kept in the Keychain.
struct SignInSheet: View {
    let done: (Bool) -> Void
    @State private var url = ""
    @State private var token = ""
    @State private var note = ""
    @State private var problem: String?
    @State private var working = false
    @State private var saved = false

    var body: some View {
        Form {
            Section {
                TextField("Server", text: $url, prompt: Text("example.com/texdojo"))
                SecureField("Token", text: $token)
            } header: {
                Text("Sign in to TeX dojo")
            } footer: {
                if let problem { Text(problem).foregroundStyle(.red) } else { Text(note).foregroundStyle(.secondary) }
            }
        }
        .formStyle(.grouped)
        .disabled(working)
        .safeAreaInset(edge: .bottom) {
            HStack {
                if saved { Button("Sign Out") { Task { await Server.shared.signOut(); done(false) } } }
                Spacer()
                Button("Cancel", role: .cancel) { done(false) }.keyboardShortcut(.cancelAction)
                Button("Sign In", action: signIn).keyboardShortcut(.defaultAction).disabled(url.isEmpty || token.isEmpty || working)
            }
            .padding(16)
        }
        .frame(width: 440, height: 260)
        .task {
            let now = await Server.shared.status()
            url = now.url
            saved = now.source == .keychain
            note = switch now.source {
            case .keychain: "Signed in\(now.name.map { " as \($0)" } ?? ""). The token is in your Keychain."
            case .commandLine: "In use now: the login saved by `texdojo login`. Signing in here replaces it for this app."
            case .environment: "In use now: TEXDOJO_URL and TEXDOJO_TOKEN."
            case nil: "The token is kept in your Keychain."
            }
        }
    }

    private func signIn() {
        working = true
        problem = nil
        Task {
            do {
                try await Server.shared.signIn(url: url, token: token)
                done(true)
            } catch { problem = error.localizedDescription }
            working = false
        }
    }
}
