// One window per document: the editor and its file tabs, the preview beside it and the status
// line, and a full-height inspector on the right with the Claude chat. Everything but the
// editor, the PDF pages and the chat's text box is native.

import AppKit
import SwiftUI
import WebKit

/// What the SwiftUI bars read.
@MainActor @Observable final class WindowModel {
    var page = PageState()
    var message = ""
    var messageIsError = false

    var tab = PreviewTab.pdf
    var pdf = PdfState()
    var hasPDF = false
    var build = BuildState.none
    var log = ""
    var problems: [Problem] = []
    var latch = UserDefaults.standard.object(forKey: "latch") as? Bool ?? true
    var followClaude = true
    /// A turn's PDF in place of the document's, and what Claude is doing with its builds.
    var version: ShownVersion?
    var claude: ClaudeActivity?
    var chatBox = ChatBoxState()
    /// The ␣ overlay, once it shows.
    var overlay: Leader?
}

/// Offers each key to the window's ␣ handling before the views see it.
final class KeyWindow: NSWindow {
    var keyDown: (NSEvent) -> Bool = { _ in false }
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, keyDown(event) { return }
        super.sendEvent(event)
    }
}

@MainActor final class DocumentWindow: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSToolbarItemValidation, EditorBridgeDelegate, ChatHost {
    let model = WindowModel()
    let bridge = EditorBridge()
    let preview: Preview
    let chats = Chats()
    let chatBox = WebPane(page: "chat.html")
    private unowned let app: AppDelegate
    private var leaderKeys = LeaderKeys()
    private var leader: Leader?
    private var leaderTimer: Task<Void, Never>?
    private var responder: NSKeyValueObservation?
    private var sentClipboard = -1
    private var closingApproved = false
    private var pendingDocument: String?

    var documentID: String? { pendingDocument ?? model.page.doc?.id }
    var mayHaveEdits: Bool { model.page.saving || model.page.tabs.contains(where: \.dirty) }

    init(app: AppDelegate) {
        self.app = app
        preview = Preview(model: model)
        let window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "TeX dojo"
        window.minSize = NSSize(width: 720, height: 400)
        window.tabbingMode = .disallowed
        window.isReleasedWhenClosed = false
        super.init(window: window)
        window.delegate = self
        bridge.delegate = self
        bridge.received = { [weak self] message, body in self?.page(message, body) }
        preview.pane.received = { [weak self] message, body in self?.pdfPage(message, body) }
        chatBox.received = { [weak self] message, body in self?.chatPage(message, body) }
        chatBox.webView.underPageBackgroundColor = .clear
        chatBox.webView.setValue(false, forKey: "drawsBackground") // the native frame shows through
        chats.host = self
        preview.chatTitle = { [weak self] in self?.chats.chat(session: $0)?.title }
        preview.toEditor = { [weak self] in self?.bridge.send($0, $1) }
        window.keyDown = { [weak self] in self?.leaderKey($0) ?? false }
        responder = window.observe(\.firstResponder) { [weak self] _, _ in Task { @MainActor in self?.updateLeader() } }

        let toolbar = NSToolbar(identifier: "document")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.toolbarStyle = .unified

        let tabs = NSHostingView(rootView: FileTabBar(model: model, select: { [weak self] in self?.bridge.send("open-file", ["path": $0]) }, close: { [weak self] in self?.bridge.send("close-file", ["path": $0]) }))
        let bar = NSHostingView(rootView: PreviewBar(model: model) { [weak self] in self?.runTool($0) })
        let pills = NSHostingView(rootView: PreviewPills(model: model, claude: { [weak self] in self?.show($0) }, closeVersion: { [weak self] in self?.preview.closeVersion() }))
        let cover = NSHostingView(rootView: PreviewCover(model: model) { [weak self] in self?.open($0, focus: $1) })
        let status = NSHostingView(rootView: StatusBar(model: model))
        let empty = NSHostingView(rootView: EmptyDocument(model: model) { [weak self] in self?.showDocuments() })
        let overlay = NSHostingView(rootView: LeaderOverlay(model: model))
        // the window's size is the user's, never the bars'
        for v in [tabs, bar, cover, status, empty] as [any SizedByWindow] { v.sizingOptions = [] }
        for v in [overlay, pills] as [any SizedByWindow] { v.sizingOptions = [.intrinsicContentSize] }

        func column(_ top: NSView, _ main: NSView) -> NSView {
            let v = NSView()
            Self.fill(v, [top, main])
            NSLayoutConstraint.activate([
                top.topAnchor.constraint(equalTo: v.topAnchor),
                top.heightAnchor.constraint(equalToConstant: 34),
                main.topAnchor.constraint(equalTo: top.bottomAnchor),
                main.bottomAnchor.constraint(equalTo: v.bottomAnchor),
                v.widthAnchor.constraint(greaterThanOrEqualToConstant: 300),
            ])
            return v
        }
        split.isVertical = true
        split.dividerStyle = .thin
        split.addArrangedSubview(column(tabs, bridge.webView))
        let right = column(bar, preview.pane.webView)
        split.addArrangedSubview(right)
        Self.fill(right, [cover])
        // no wider than what it shows, so the pages beside it keep their clicks
        pills.translatesAutoresizingMaskIntoConstraints = false
        right.addSubview(pills)
        NSLayoutConstraint.activate([
            pills.centerXAnchor.constraint(equalTo: right.centerXAnchor),
            pills.bottomAnchor.constraint(equalTo: right.bottomAnchor),
            pills.widthAnchor.constraint(lessThanOrEqualTo: right.widthAnchor),
        ])
        coverView = cover
        overlayView = overlay
        emptyView = empty

        let content = NSView()
        Self.fill(content, [split, status, empty, overlay])
        NSLayoutConstraint.activate([
            split.topAnchor.constraint(equalTo: content.safeAreaLayoutGuide.topAnchor),
            split.bottomAnchor.constraint(equalTo: status.topAnchor),
            status.heightAnchor.constraint(equalToConstant: 24),
            status.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            empty.topAnchor.constraint(equalTo: split.topAnchor),
            empty.bottomAnchor.constraint(equalTo: split.bottomAnchor),
            cover.topAnchor.constraint(equalTo: preview.pane.webView.topAnchor),
            cover.bottomAnchor.constraint(equalTo: right.bottomAnchor),
            overlay.bottomAnchor.constraint(equalTo: status.topAnchor),
        ])
        let main = NSViewController()
        main.view = content
        let side = NSViewController()
        let pane = NSHostingView(rootView: ChatPane(model: model, chats: chats, input: chatBox.webView, actions: ChatActions(
            send: { [weak self] in self?.chatBox.send("submit") },
            showInPDF: { [weak self] in self?.showInPDF($0, $1) },
            showVersion: { [weak self] commit, label in Task { await self?.preview.show(version: commit, label: label) } },
            pageOf: { [weak self] in await self?.preview.page(of: $0, line: $1) }
        )))
        pane.sizingOptions = []
        side.view = pane
        let mainItem = NSSplitViewItem(viewController: main)
        mainItem.minimumThickness = 620
        mainItem.automaticallyAdjustsSafeAreaInsets = false
        inspector = NSSplitViewItem(inspectorWithViewController: side)
        inspector.minimumThickness = 340
        inspector.maximumThickness = 640
        inspector.allowsFullHeightLayout = true
        inspector.isCollapsed = true
        panes.splitViewItems = [mainItem, inspector]
        window.contentViewController = panes
        window.setContentSize(NSSize(width: 1320, height: 840))
        panes.view.layoutSubtreeIfNeeded()
        split.setPosition(split.bounds.width / 2, ofDividerAt: 0)
        split.autosaveName = "document"
        panes.splitView.autosaveName = "window"
        showTab()
        tellChatBox()
        updateChatItems()
        collapsing = inspector.observe(\.isCollapsed) { [weak self] _, _ in Task { @MainActor in self?.updateChatItems() } }
    }
    let split = NSSplitView()
    let panes = NSSplitViewController()
    private(set) var inspector = NSSplitViewItem()
    private var collapsing: NSKeyValueObservation?
    private var emptyView: NSView?
    private var coverView: NSView?
    private(set) var overlayView: NSView?

    private static func fill(_ parent: NSView, _ views: [NSView]) {
        for v in views {
            v.translatesAutoresizingMaskIntoConstraints = false
            parent.addSubview(v)
            v.leadingAnchor.constraint(equalTo: parent.leadingAnchor).isActive = true
            v.trailingAnchor.constraint(equalTo: parent.trailingAnchor).isActive = true
        }
    }

    /// The cover lies over the PDF page, which stays loaded and in place under it.
    private func showTab() {
        let covered = withObservationTracking { model.tab != .pdf || !model.hasPDF } onChange: { [weak self] in
            Task { @MainActor in self?.showTab() }
        }
        coverView?.isHidden = !covered
        if covered, window?.firstResponder === preview.pane.webView { focusPreview() }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // ------------------------------------------------------------------ to the page

    /// vim reads the clipboard synchronously, so the page keeps a copy; it goes over when it changed.
    func sendClipboard() {
        let board = NSPasteboard.general
        guard board.changeCount != sentClipboard else { return }
        sentClipboard = board.changeCount
        for page in [bridge, chatBox] { page.send("clipboard", ["text": board.string(forType: .string) ?? ""]) }
    }

    var focusedPane: String {
        let at = window?.firstResponder
        if at === bridge.webView { return "source" }
        if let view = at as? NSView, view.isDescendant(of: inspector.viewController.view) { return "agent" }
        return at === preview.pane.webView || (at as? NSView).map { v in coverView.map(v.isDescendant(of:)) ?? false } == true ? "pdf" : "empty"
    }

    func focusPreview() {
        let view: NSView? = coverView?.isHidden == false ? coverView.map { Self.focusable(in: $0) ?? $0 } : preview.pane.webView
        window?.makeFirstResponder(view)
        if view === preview.pane.webView { preview.pane.send("focus") }
    }

    /// The list or text in a SwiftUI view, which is what takes keys.
    private static func focusable(in view: NSView) -> NSView? {
        if view is NSTableView || view is NSTextView { return view }
        for v in view.subviews { if let found = focusable(in: v) { return found } }
        return nil
    }

    /// Two steps: the web view takes the keys, then the page puts the caret in CodeMirror.
    func focusEditor() {
        window?.makeFirstResponder(bridge.webView)
        bridge.send("focus")
    }

    /// Opens the inspector on the chat and puts the caret in its box.
    func focusChat() {
        inspector.isCollapsed = false
        // the box is off until the server runs Claude, and swallows every key then
        guard chats.isReady else { return _ = window?.makeFirstResponder(inspector.viewController.view) }
        window?.makeFirstResponder(chatBox.webView)
        chatBox.send("focus")
    }

    func openDocument(_ id: String) {
        if let other = app.holder(of: id), other !== self {
            other.window?.makeKeyAndOrderFront(nil)
            return
        }
        Task {
            // opening replaces the page's files, so what is unsaved goes to the server first
            guard await saveBeforeClosing(verb: "Open") else { return }
            let before = model.page.doc?.id
            pendingDocument = id
            if let before, before != id { await Server.shared.close(before) }
            bridge.send("open-document", ["id": id])
            focusEditor()
        }
    }

    // ------------------------------------------------------------------ from the page

    func mayOpen(_ id: String) -> Bool {
        guard let other = app.holder(of: id), other !== self else { return true }
        other.window?.makeKeyAndOrderFront(nil)
        return false
    }

    private func page(_ message: PageMessage, _ body: [String: Any]) {
        switch message {
        case .ready:
            sentClipboard = -1
            sendClipboard()
            // WebKit restarted the page: bring the document back
            if let id = model.page.doc?.id { bridge.send("open-document", ["id": id]) }
        case .state(let state):
            guard state != model.page else { return }
            let before = model.page
            model.page = state
            if state.doc != nil { pendingDocument = nil }
            preview.show(state.doc)
            chats.show(state.doc?.id)
            if state.current != before.current, let path = state.current, chats.touched.contains(path) {
                say("Claude is editing \(path) in a running turn: if you both change the same lines, Claude resolves it after the turn, keeping your text", false)
            }
            if state.current != before.current { preview.pane.send("latch-file", ["path": state.current as Any? ?? NSNull()]) }
            emptyView?.isHidden = state.doc != nil
            window?.title = state.doc?.title ?? "TeX dojo"
            window?.subtitle = state.doc.map { "\($0.slug) · \(state.commit.prefix(7))" } ?? ""
            window?.isDocumentEdited = state.tabs.contains(where: \.dirty)
            updateLeader()
        case .message(let text, let isError):
            say(text, isError)
            if isError { pendingDocument = nil }
        case .clipboard(let text): copy(text)
        case .command("build", _): preview.build()
        case .command(let id, let args): runNative(id, args)
        case .registers: chatBox.send("registers", ["registers": body["registers"] ?? [:]])
        case .prompt(let text):
            inspector.isCollapsed = false
            Task { await chats.sendAsIs(text) }
        case .pulled: preview.refresh()
        case .source(let path, let text): preview.pane.send("source", ["path": path, "text": text])
        case .forwardSync(let file, let line, let col):
            guard model.hasPDF else { return say("No PDF to show it in: ⌘S builds", false) }
            model.tab = .pdf
            preview.pane.send("forward-sync", ["file": file, "line": line, "col": col])
        case .sourceScroll(let file, let line): if model.latch { preview.pane.send("follow", ["file": file, "line": line]) }
        case .problems(let list): model.problems = list
        default: break
        }
    }

    private func chatPage(_ message: PageMessage, _ body: [String: Any]) {
        switch message {
        case .ready:
            sentClipboard = -1
            sendClipboard()
            tellChatBox()
        case .chatState(let state):
            model.chatBox = state
            updateLeader()
        case .send(let text): Task { await chats.send(text) }
        case .interrupt: Task { await chats.interrupt() }
        case .message(let text, let isError): say(text, isError)
        case .clipboard(let text): copy(text)
        case .registers: bridge.send("registers", ["registers": body["registers"] ?? [:]])
        case .command(let id, let args): run(id, args)
        default: break
        }
    }

    /// Keeps the box's hint, and whether it takes text, as the chats have it.
    private func tellChatBox() {
        let state = withObservationTracking {
            let chat = chats.current, live = chat?.live != nil
            let hint = !chats.isReady ? "Claude isn't available" : live ? "Message Claude (joins the current turn)" : chat != nil ? "Continue this chat" : "Ask Claude about this document…"
            return ["disabled": !(chats.isReady && model.page.doc != nil), "placeholder": hint, "live": live]
        } onChange: { [weak self] in Task { @MainActor in self?.tellChatBox() } }
        chatBox.send("chat-box", state)
    }

    private func pdfPage(_ message: PageMessage, _ body: [String: Any]) {
        switch message {
        case .ready: preview.pageReady()
        case .pdfState(let state):
            model.pdf = state
            updateLeader()
        case .message(let text, let isError): say(text, isError)
        case .clipboard(let text): copy(text)
        case .command("focus-editor", _): focusEditor()
        case .command("preview-tab", _): model.tab = .problems
        case .command(let id, _): run(id)
        case .goto(let file, let line, let col, let approximate):
            bridge.send("goto", ["file": file, "line": line, "col": col as Any? ?? NSNull()])
            focusEditor()
            if approximate { say("Approximate: no word spacing to read here", false) }
        case .selectSource:
            bridge.send("select-source", body["selection"] ?? NSNull())
            focusEditor()
        case .latchScroll(let file, let line): bridge.send("latch-scroll", ["file": file, "line": line])
        case .menu(let text): showPdfMenu(text)
        case .ask(let text):
            focusChat()
            if chats.isReady { chatBox.send("set-text", ["text": text]) }
        default: break
        }
    }

    func say(_ text: String, _ isError: Bool) {
        model.message = text
        model.messageIsError = isError
    }

    private func copy(_ text: String) {
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(text, forType: .string)
        sentClipboard = board.changeCount
        for page in [bridge, chatBox] { page.send("clipboard", ["text": text]) }
    }

    private func showPdfMenu(_ text: String) {
        let menu = NSMenu()
        for (title, id) in (text.isEmpty ? [] : [("Copy", "copy")]) + [("Show in Editor", "show-in-editor")] + (text.isEmpty || !chats.isReady ? [] : [("Ask Claude About This", "ask-claude")]) {
            let item = NSMenuItem(title: title, action: #selector(runPdfMenu(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = id
            menu.addItem(item)
        }
        let view = preview.pane.webView
        guard let at = window?.mouseLocationOutsideOfEventStream else { return }
        menu.popUp(positioning: nil, at: view.convert(at, from: nil), in: view)
    }

    @objc private func runPdfMenu(_ item: NSMenuItem) {
        if let id = item.representedObject as? String { preview.pane.send("command", ["id": id]) }
    }

    /// A problem from the list: shows its line, and puts the caret there when it was opened.
    private func open(_ p: Problem, focus: Bool) {
        guard let file = p.file else { return }
        bridge.send("goto", ["file": file, "line": p.line ?? 1, "col": NSNull()])
        if focus { focusEditor() }
    }

    private func showInPDF(_ file: String, _ line: Int) {
        guard model.hasPDF else { return say("No PDF to show it in: ⌘S builds", false) }
        preview.closeVersion()
        model.tab = .pdf
        preview.pane.send("forward-sync", ["file": file, "line": line, "col": 0])
    }

    /// The line about Claude over the preview was pressed.
    private func show(_ activity: ClaudeActivity) {
        switch activity.kind {
        case .looking: preview.goToClaudePage()
        case .built: focusPreview()
        case .building: if let chat = chats.chat(session: activity.session) { chats.open(chat); focusChat() }
        case .failed(let why):
            guard let chat = chats.chat(session: activity.session) else { return show(.log) }
            model.claude = nil
            inspector.isCollapsed = false
            Task { await chats.fix("The build of \(activity.commit.prefix(7)) failed\(why.map { ": \($0)" } ?? ""). Please fix it and build again.", in: chat) }
        }
    }

    // ------------------------------------------------------------------ what the chats ask for

    func saveForClaude() async {
        guard model.page.tabs.contains(where: \.dirty) else { return }
        _ = try? await bridge.saveAll()
    }

    func sourceSelection() async -> SourceSelection? { model.page.selection == nil ? nil : await bridge.selection() }

    func showDiff(_ title: String, _ diff: Diff, actions: [(title: String, destructive: Bool, run: @MainActor () -> Void)]) {
        endSheet()
        let closing = actions.map { a in
            let run: @MainActor () -> Void = { [weak self] in self?.endSheet(); a.run() }
            return (title: a.title, destructive: a.destructive, run: run)
        }
        sheet(DiffSheet(title: title, diff: diff, actions: closing) { [weak self] in self?.endSheet() }, resizable: true)
    }

    func confirm(_ question: String, _ detail: String, button: String) async -> Bool {
        guard let window else { return false }
        let alert = NSAlert()
        alert.messageText = question
        alert.informativeText = detail
        alert.addButton(withTitle: button).hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel")
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }

    func claudeFinished(_ chat: Chat, _ run: AgentRun) {
        let turns = chat.turns(in: run.id)
        say(run.status == "done" || run.status == "stopped" ? "Claude finished\(turns > 0 ? ": \(turns) turn\(turns == 1 ? "" : "s")" : "")" : "Claude's run: \(run.status)", run.status == "failed")
    }

    private func renameChat(_ title: String) {
        if !title.isEmpty {
            Task { await chats.rename(title) }
            return
        }
        guard let chat = chats.current else { return say("No chat to rename: send a message first", false) }
        let alert = NSAlert(), field = NSTextField(string: chat.title)
        field.frame = NSRect(x: 0, y: 0, width: 260, height: 24)
        alert.messageText = "Rename this chat"
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        alert.addButton(withTitle: "Rename")
        alert.addButton(withTitle: "Cancel")
        guard let window else { return }
        Task { if await alert.beginSheetModal(for: window) == .alertFirstButtonReturn { await chats.rename(field.stringValue) } }
    }

    private func showPastChats() {
        guard let item = window?.toolbar?.items.first(where: { $0.itemIdentifier == .pastChats }) else { return }
        inspector.isCollapsed = false
        updateChatItems()
        let popover = NSPopover()
        popover.behavior = .transient
        popover.contentViewController = NSHostingController(rootView: PastChats(chats: chats) { [weak self, weak popover] chat in
            popover?.close()
            if let chat { self?.chats.open(chat) }
            self?.focusChat()
        })
        popover.show(relativeTo: item)
        Task { await chats.load() }
    }

    // ------------------------------------------------------------------ ␣ keys

    /// ␣ in a native view. The pages read their own, and text fields type it.
    private func leaderKey(_ event: NSEvent) -> Bool {
        let at = window?.firstResponder
        if window?.attachedSheet == nil, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "." {
            Task { await chats.interrupt() }
            return true
        }
        if window?.attachedSheet != nil || at === bridge.webView || at === chatBox.webView || at === preview.pane.webView || (at as? NSTextView)?.isEditable == true { return false }
        let pane = focusedPane
        let outcome = leaderKeys.key(event.characters ?? "", modifiers: event.modifierFlags, pane: pane, table: Layout.shared.leader)
        updateLeader()
        switch outcome {
        case .notMine: return false
        case .pending, .cancelled: break
        case .run(let id): run(id)
        case .unknown(let key): say("␣\(key == " " ? "␣" : key) does nothing here", false)
        }
        return true
    }

    /// Shows the overlay a second after ␣, and follows or hides it from then on.
    private func updateLeader() {
        let pane = focusedPane
        let next: Leader? = switch window?.firstResponder {
        case let at where at === bridge.webView: model.page.leader.map { Leader(prefix: $0, pane: pane, visual: model.page.visual) }
        case let at where at === chatBox.webView: model.chatBox.leader.map { Leader(prefix: $0, pane: pane) }
        case let at where at === preview.pane.webView: model.pdf.leader ? Leader(pane: pane) : nil
        default: leaderKeys.pending ? Leader(pane: pane) : nil
        }
        guard next != leader else { return }
        leader = next
        leaderTimer?.cancel()
        guard let next, !next.entries(Layout.shared.leader).isEmpty else { return model.overlay = nil }
        if model.overlay != nil { return model.overlay = next }
        leaderTimer = Task {
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled { model.overlay = next }
        }
    }

    // ------------------------------------------------------------------ commands

    /// Every command this app has so far.
    nonisolated static let commands = editorCommands.union(pdfCommands).union(documentCommands).union(chatCommands).union(anytimeCommands).union(["export-pdf", "print"])
    private nonisolated static let anytimeCommands: Set = ["documents", "home", "theme", "close"]
    private nonisolated static let editorCommands: Set = ["save-build", "pull", "find", "normal-mode", "close", "forward-sync", "next-problem", "prev-problem", "conflict-ours", "conflict-theirs", "conflict-both", "resolve-with-claude", "edit", "close-tab", "next-tab", "prev-tab"]
    private nonisolated static let chatCommands: Set = ["claude", "sidebar", "focus-chat", "new-chat", "chats", "rename-chat", "accept", "review-resolution", "undo-resolution"]
    private nonisolated static let pdfCommands: Set = ["pdf-back", "pdf-forward"]
    private nonisolated static let documentCommands: Set = ["files", "focus-editor", "focus-pdf", "latch", "log", "problems", "follow-claude", "claude-page"]

    func canRun(_ id: String) -> Bool {
        if window?.attachedSheet != nil { return false }
        if Self.anytimeCommands.contains(id) { return true }
        if ["export-pdf", "print"].contains(id) || Self.pdfCommands.contains(id) { return model.hasPDF }
        return model.page.doc != nil && (Self.editorCommands.contains(id) || Self.documentCommands.contains(id) || Self.chatCommands.contains(id))
    }

    /// Runs a command from a menu, the toolbar or a ␣ key outside the editor.
    func run(_ id: String, _ args: String = "") {
        guard canRun(id) else {
            // a menu item is off then; a ␣ key says why nothing happened
            if window?.attachedSheet == nil { notYet(id) }
            return
        }
        if id == "normal-mode" {
            if window?.firstResponder === chatBox.webView { return chatBox.send("normal-mode") }
            focusEditor()
        }
        if id == "focus-editor", window?.firstResponder === preview.pane.webView {
            preview.pane.send("command", ["id": id]) // a selection there comes along
        } else if Self.editorCommands.contains(id) { bridge.send("command", ["id": id, "args": args]) } else { runNative(id, args) }
    }

    private func runNative(_ id: String, _ args: String) {
        switch id {
        case "documents", "home": showDocuments()
        case "files": showFiles()
        case "theme": app.setTheme(args)
        case "close": window?.performClose(nil)
        case "focus-editor": focusEditor()
        case "focus-pdf": focusPreview()
        case "latch":
            preview.toggleLatch()
            say(model.latch ? "The PDF and the source scroll together" : "The PDF and the source scroll apart", false)
        case "log": show(.log)
        case "problems": show(.problems)
        case "follow-claude":
            model.followClaude.toggle()
            say(model.followClaude ? "Following Claude: the PDF goes to the page it looks at" : "Not following Claude: its page is still marked (␣g goes there)", false)
        case "claude-page": preview.goToClaudePage()
        case "claude", "sidebar":
            let inside = focusedPane == "agent"
            // ␣c goes to an open chat first; ⌘B only opens and closes
            if inspector.isCollapsed || id == "claude" && !inside { return focusChat() }
            inspector.animator().isCollapsed = true
            if inside { focusEditor() }
        case "focus-chat": focusChat()
        case "new-chat":
            chats.newChat()
            focusChat()
        case "chats": showPastChats()
        case "rename-chat": renameChat(args)
        case "accept": Task { await chats.toggleAccept() }
        case "review-resolution": Task { await chats.reviewResolution() }
        case "undo-resolution": Task { await chats.undoResolution() }
        case "export-pdf": preview.export(from: window)
        case "print": preview.print(from: window)
        case let id where Self.pdfCommands.contains(id): preview.pane.send("command", ["id": id])
        default: notYet(id)
        }
    }

    private func notYet(_ id: String) {
        say(Self.commands.contains(id) ? (model.page.doc == nil ? "Open a document first" : "No PDF yet: ⌘S builds") : "“\(Layout.shared.commands[id]?.title ?? id)” is not in the native app yet", false)
    }

    /// Shows a view of the preview with the keys in it, or goes back to the pages.
    private func show(_ tab: PreviewTab) {
        model.tab = model.tab == tab ? .pdf : tab
        if model.tab == .pdf { return focusEditor() }
        Task { focusPreview() } // once SwiftUI has made the view
    }

    private func runTool(_ item: Layout.BarItem) {
        if let command = item.command { run(command) } else {
            model.tab = .pdf
            preview.pane.send("command", ["id": item.id])
        }
    }

    @objc func runToolbarCommand(_ item: NSToolbarItem) { run(item.itemIdentifier == .pastChats ? "chats" : item.itemIdentifier.rawValue) }

    func validateToolbarItem(_ item: NSToolbarItem) -> Bool { canRun(item.itemIdentifier == .pastChats ? "chats" : item.itemIdentifier.rawValue) }

    // ------------------------------------------------------------------ sheets

    func showSignIn() {
        sheet(SignInSheet { [weak self] signedIn in
            self?.endSheet()
            if signedIn, self?.model.page.doc == nil { self?.showDocuments() }
        })
    }

    func showDocuments() {
        Task {
            if await Server.shared.status().source == nil { showSignIn() } else { showDocumentList() }
        }
    }

    private func showDocumentList() {
        sheet(PickerSheet(title: "Documents", prompt: "Find a document", load: {
            try await Server.shared.documents().sorted { $0.updated_at > $1.updated_at }.map { .init(id: $0.id, title: $0.title, detail: $0.slug) }
        }, pick: { [weak self] in self?.endSheet(); if let id = $0 { self?.openDocument(id) } else { self?.focusEditor() } }))
    }

    func showFiles() {
        let files = model.page.files
        sheet(PickerSheet(title: "Files", prompt: "Find a file", load: { files.map { .init(id: $0, title: $0, detail: "") } }, pick: { [weak self] in
            self?.endSheet()
            if let path = $0 { self?.bridge.send("open-file", ["path": path]) }
            self?.focusEditor()
        }))
    }

    private func sheet(_ view: some View, resizable: Bool = false) {
        guard let window, window.attachedSheet == nil else { return }
        let sheet = NSWindow(contentViewController: NSHostingController(rootView: view))
        if resizable {
            sheet.styleMask.insert(.resizable)
            sheet.setContentSize(NSSize(width: min(860, window.frame.width - 80), height: min(620, window.frame.height - 80)))
        }
        window.beginSheet(sheet)
    }

    func endSheet() {
        if let sheet = window?.attachedSheet { window?.endSheet(sheet) }
    }

    // ------------------------------------------------------------------ saving and closing

    /// Saves what is unsaved. False when it could not and the user wants to stay.
    func saveBeforeClosing(verb: String) async -> Bool {
        guard bridge.isReady, mayHaveEdits else { return true }
        let unsaved: String
        do {
            let left = try await bridge.saveAll()
            if left.isEmpty { return true }
            unsaved = left.joined(separator: ", ")
        } catch {
            unsaved = "the editor does not answer (\(error.localizedDescription))"
        }
        guard let window else { return true }
        window.makeKeyAndOrderFront(nil)
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Saving failed, so the window is still open."
        alert.informativeText = "Unsaved: \(unsaved). \(model.message)"
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "\(verb) Without Saving").hasDestructiveAction = true
        return await alert.beginSheetModal(for: window) == .alertSecondButtonReturn
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if closingApproved || !mayHaveEdits { return true }
        Task {
            guard await saveBeforeClosing(verb: "Close") else { return }
            closingApproved = true
            window?.close()
        }
        return false
    }

    func windowWillClose(_ note: Notification) {
        preview.close()
        chats.show(nil)
        leaderTimer?.cancel()
        if let id = model.page.doc?.id { Task { await Server.shared.close(id) } }
        app.closed(self)
    }

    func windowDidBecomeKey(_ note: Notification) {
        app.used(self)
        sendClipboard()
        if window?.firstResponder === window || window?.firstResponder === bridge.webView { focusEditor() }
    }

    // ------------------------------------------------------------------ toolbar

    /// The toolbar's commands in LAYOUT.toolbar's order, and the build status. Its other status
    /// texts are the window's title and subtitle here, as Mac apps have them.
    private static let toolbarItems: [(id: NSToolbarItem.Identifier, item: Layout.BarItem?)] = Layout.shared.toolbar.compactMap { item in
        if item.kind == "flex" { return (.flexibleSpace, nil) }
        if item.id == "build-status" { return (NSToolbarItem.Identifier(item.id), item) }
        return item.command.map { (NSToolbarItem.Identifier($0), item) }
    }

    /// Over the inspector, past the divider's line through the toolbar.
    private static let chatItems: [NSToolbarItem.Identifier] = [.chatTitle, .flexibleSpace, .newChat, .pastChats]

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { Self.toolbarItems.map(\.id) + [.inspectorTrackingSeparator] + Self.chatItems }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) }

    private func updateChatItems() {
        for item in window?.toolbar?.items ?? [] where [.chatTitle, .newChat, .pastChats].contains(item.itemIdentifier) { item.isHidden = inspector.isCollapsed }
    }

    private func chatItem(_ id: NSToolbarItem.Identifier) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: id)
        if id == .chatTitle {
            item.label = "Chat"
            let view = NSHostingView(rootView: ChatTitle(chats: chats) { [weak self] in self?.run($0) })
            view.sizingOptions = [.intrinsicContentSize]
            item.view = view
            item.isBordered = false
            return item
        }
        let (name, symbol, command) = id == .newChat ? ("New Chat", "plus", "new-chat") : ("Past Chats", "clock", "chats")
        item.label = name
        item.toolTip = command == "new-chat" ? "New Chat (␣ n)" : "Past Chats (:Chats)"
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
        item.isBordered = true
        item.target = self
        item.action = #selector(runToolbarCommand(_:))
        return item
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar: Bool) -> NSToolbarItem? {
        if [.chatTitle, .newChat, .pastChats].contains(id) { return chatItem(id) }
        guard let spec = Self.toolbarItems.first(where: { $0.id == id })?.item else { return nil }
        let item = NSToolbarItem(itemIdentifier: id)
        let name = Layout.shared.commands[id.rawValue]?.title ?? spec.label ?? id.rawValue
        item.label = name
        if spec.id == "build-status" {
            item.label = "Build"
            let view = NSHostingView(rootView: BuildStatus(model: model) { [weak self] in
                guard let self else { return }
                show(model.problems.isEmpty ? .log : .problems)
            })
            view.sizingOptions = [.intrinsicContentSize]
            item.view = view
            return item
        }
        item.toolTip = Layout.shared.tooltips[spec.id]
        item.image = NSImage(systemSymbolName: spec.symbol ?? "circle", accessibilityDescription: name)
        item.isBordered = true
        item.target = self
        item.action = #selector(runToolbarCommand(_:))
        return item
    }
}

@MainActor private protocol SizedByWindow: AnyObject { var sizingOptions: NSHostingSizingOptions { get set } }
extension NSHostingView: SizedByWindow {}

private extension NSToolbarItem.Identifier {
    static let chatTitle = Self("chat-title"), newChat = Self("new-chat"), pastChats = Self("past-chats")
}
