// The right half of a window: builds, the PDF pages, the log and its problems, and the
// document's change feed.

import PDFKit
import SwiftUI
import UniformTypeIdentifiers

enum BuildState: Equatable { case none, running, ok, failed }
enum PreviewTab: String, CaseIterable, Identifiable {
    case pdf = "PDF", problems = "Problems", log = "Log"
    var id: Self { self }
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
    private var shown: BuildOutputs?
    private var shownEvent: [String: Any]?
    private var builds = 0
    private var buildAgain = false
    /// A failed build opened Problems, so the next good one goes back to the pages.
    private var openedProblems = false
    private var claudePage: (page: Int, label: String)?
    /// Files on offer to the page: the document's build, and the version shown instead.
    private var buildFiles: [String: Data] = [:]
    private var versionFiles: [String: Data] = [:]
    private var versionEvent: [String: Any]?
    private var activityEnds: Task<Void, Never>?
    /// The title of the chat a build came from.
    var chatTitle: (String?) -> String? = { _ in nil }

    init(model: WindowModel) { self.model = model }

    private func say(_ text: String, error: Bool = false) {
        model.message = text
        model.messageIsError = error
    }

    // ------------------------------------------------------------------ the document

    func show(_ next: PageState.Doc?) {
        guard next?.id != doc?.id else { return doc = next }
        feed?.cancel()
        doc = next
        shown = nil
        shownEvent = nil
        claudePage = nil
        buildAgain = false
        (buildFiles, versionFiles, versionEvent) = ([:], [:], nil)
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
        if let event = versionEvent ?? shownEvent { pane.send("show-build", event) }
    }

    // ------------------------------------------------------------------ builds

    func build() {
        guard let doc else { return }
        if model.build == .running { return buildAgain = true }
        model.build = .running
        model.log = ""
        Task {
            let began = ContinuousClock.now
            let sources = await Server.shared.sources(doc.id)
            var exit: Int?, problem: String?
            do {
                for try await event in Self.events(doc.id) {
                    switch event {
                    case .log(let text): if self.doc?.id == doc.id { model.log += text }
                    case .done(let code): exit = code
                    case .error(let text): problem = text
                    case .other: break
                    }
                }
            } catch { problem = error.localizedDescription }
            guard self.doc?.id == doc.id else { return }
            let seconds = (ContinuousClock.now - began).formatted(.units(allowed: [.seconds], width: .narrow, fractionalPart: .show(length: 1)))
            if exit == 0, problem == nil {
                model.build = .ok
                say("Built in \(seconds)")
                if openedProblems, model.tab == .problems { model.tab = .pdf }
                openedProblems = false
            } else {
                model.build = .failed
                say(problem.map { "Build error: \($0)" } ?? exit.map { "Build failed (exit \($0))" } ?? "Build stopped at the time limit", error: true)
                if model.tab == .pdf { openedProblems = true; model.tab = .problems }
            }
            refresh(sources)
            if buildAgain {
                buildAgain = false
                build()
            }
        }
    }

    private static func events(_ id: String) -> AsyncThrowingStream<BuildEvent, Error> {
        AsyncThrowingStream { out in
            let task = Task {
                do {
                    try await Server.shared.build(id) { out.yield($0) }
                    out.finish()
                } catch { out.finish(throwing: error) }
            }
            out.onTermination = { _ in task.cancel() }
        }
    }

    /// Fetches the latest build, one fetch at a time, and shows it if it is not on screen yet.
    func refresh(_ sources: Data? = nil) {
        refreshing = Task { [before = refreshing] in
            await before?.value
            guard let doc else { return }
            do {
                let text = if let sources { sources } else { await Server.shared.sources(doc.id) }
                let o = try await Server.shared.outputs(doc.id, main: doc.main)
                guard self.doc?.id == doc.id else { return }
                if let log = o.log {
                    if model.build != .running { model.log = log }
                    toEditor("build-log", ["log": log])
                }
                display(o, text, main: doc.main)
            } catch { say("Could not fetch the build: \(error.localizedDescription)", error: true) }
        }
    }

    private func display(_ o: BuildOutputs, _ sources: Data, main: String) {
        guard let pdf = o.pdf else {
            if model.build == .none { say("No build yet: ⌘S builds") }
            return
        }
        if model.build == .none { model.build = .ok }
        if let shown, shown.pdf == pdf, shown.synctex == o.synctex, shown.snippets == o.snippets { return }
        builds += 1
        let base = "build/\(builds)"
        var files = ["\(base)/pdf": pdf, "\(base)/sources": sources]
        files["\(base)/synctex"] = o.synctex
        files["\(base)/snippets"] = o.snippets
        buildFiles = files
        shown = o
        let event: [String: Any] = ["base": base, "synctex": o.synctex != nil, "snippets": o.snippets != nil, "main": main]
        shownEvent = event
        if versionEvent == nil { offer(event) }
    }

    private func offer(_ event: [String: Any]) {
        pane.files.build = buildFiles.merging(versionFiles) { a, _ in a }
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
            versionEvent = ["base": base, "synctex": false, "snippets": false, "main": doc.main]
            model.version = ShownVersion(commit: commit, label: label, isDraft: isDraft)
            if !isDraft { model.tab = .pdf }
            offer(versionEvent!)
        } catch { say("Could not show that version: \(error.localizedDescription)", error: true) }
    }

    /// Back to the document's own PDF.
    func closeVersion() {
        guard model.version != nil else { return }
        (model.version, versionEvent, versionFiles) = (nil, nil, [:])
        if let shownEvent { offer(shownEvent) } else {
            pane.files.build = [:]
            pane.send("clear")
            model.hasPDF = false
        }
    }

    /// The PDF on screen, with the name a file of it gets.
    private var onScreen: (pdf: Data, name: String)? {
        guard let doc else { return nil }
        if let version = model.version { return versionFiles.first { $0.key.hasSuffix("/pdf") }.map { ($0.value, "\(doc.title) (\(version.label))") } }
        return shown?.pdf.map { ($0, doc.title) }
    }

    // ------------------------------------------------------------------ the change feed

    private func changed(_ event: DocEvent, in id: String) {
        guard doc?.id == id else { return }
        switch event {
        case .head(let commit, let editor):
            if let commit { toEditor("remote-head", ["commit": commit, "who": editor as Any? ?? NSNull()]) }
        case .build(let b):
            if b.by?.agent == true { claudeBuilt(b) }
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
            if isDraft, model.followClaude, model.build != .running { Task { await show(version: b.commit, label: "Claude's draft", isDraft: true) } }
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

    func export(from window: NSWindow?) {
        guard let (pdf, name) = onScreen, let window else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = name + ".pdf"
        Task {
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return }
            do {
                try pdf.write(to: url)
                say("Exported \(url.lastPathComponent)")
            } catch { say("Could not export: \(error.localizedDescription)", error: true) }
        }
    }

    func print(from window: NSWindow?) {
        guard let (pdf, name) = onScreen, let window, let operation = PDFDocument(data: pdf)?.printOperation(for: .shared, scalingMode: .pageScaleDownToFit, autoRotate: true) else { return }
        operation.jobTitle = name
        operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }
}

// ------------------------------------------------------------------ views

/// Over the preview: which of its views shows, the page, and the pages' tools.
struct PreviewBar: View {
    let model: WindowModel
    let tool: (Layout.BarItem) -> Void

    var body: some View {
        @Bindable var model = model
        HStack(spacing: 10) {
            Picker("Preview", selection: $model.tab) {
                ForEach(PreviewTab.allCases) { tab in
                    Text(tab == .problems && !model.problems.isEmpty ? "\(tab.rawValue) (\(model.problems.count))" : tab.rawValue).tag(tab)
                }
            }
            .pickerStyle(.segmented).labelsHidden().fixedSize()
            if model.tab == .pdf, model.pdf.pages > 0 {
                Text("\(model.pdf.page) / \(model.pdf.pages)").monospacedDigit().accessibilityLabel("Page \(model.pdf.page) of \(model.pdf.pages)").fixedSize()
                Text(model.pdf.fit ? "Fit" : "\(Int((model.pdf.scale * 75).rounded()))%").foregroundStyle(.secondary).monospacedDigit().fixedSize()
            }
            Spacer(minLength: 0)
            ForEach(Layout.shared.pdfTools, id: \.id) { item in
                Button { tool(item) } label: { Image(systemName: item.symbol ?? "circle").frame(width: 18, height: 18) }
                    .help(Layout.shared.tooltips[item.id] ?? "")
                    .accessibilityLabel(item.tip ?? item.label ?? item.id)
                    .foregroundStyle(item.id == "latch-btn" && model.latch ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                    .accessibilityValue(item.id == "latch-btn" ? (model.latch ? "On" : "Off") : "")
                    .disabled(item.id == "build-btn" ? model.page.doc == nil : item.id != "latch-btn" && !model.hasPDF)
                    .fixedSize()
            }
        }
        .buttonStyle(.borderless)
        .font(.callout)
        .lineLimit(1)
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottom) { Divider() }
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
                if let version = model.version, model.tab == .pdf {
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
            case .pdf:
                if !model.hasPDF {
                    ContentUnavailableView(model.build == .running ? "Building…" : "No PDF yet", systemImage: "doc.richtext", description: Text(model.build == .running ? "" : "⌘S saves and builds"))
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

    private var text: String {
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
                    if model.build == .running { ProgressView().controlSize(.mini) } else {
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
