// One window per document: the editor and its file tabs, the preview beside it and the status
// line, a floating sidebar on the left, and a full-height inspector on the right with the
// Claude chat or the comments. Everything but the editor, the PDF pages and the chat's text
// box is native. What the commands do is in Commands.swift.

import AppKit
import SwiftUI
import WebKit

/// What the SwiftUI bars read.
@MainActor @Observable final class WindowModel {
    var page = PageState()
    var message = ""
    var messageIsError = false

    var tab = PreviewTab.pdf
    /// The PDF page's state: it changes on every pinch step and page scrolled past.
    var pdf = PdfState() { didSet { if pdf.pages != pdfPages { pdfPages = pdf.pages } } }
    /// Just the page count, for views that need no more: reading `pdf` would redraw them with it.
    private(set) var pdfPages = 0
    var hasPDF = false
    var build = BuildState.none
    /// A build of the main line that this window did not start (a chat's turn landing, an MCP
    /// edit going quiet) is running on the server: the toolbar says so.
    var serverBuilding = false
    var log = ""
    var problems: [Problem] = []
    var latch = UserDefaults.standard.object(forKey: "latch") as? Bool ?? true
    var followClaude = true
    /// A turn's PDF in place of the document's, and what Claude is doing with its builds.
    var version: ShownVersion?
    var claude: ClaudeActivity?
    var chatBox = ChatBoxState()
    /// Which of the two vim editors had the keys last: the chat box or the document's editor.
    /// The other one's mode badge is gray.
    var chatBoxActive = false
    /// The ␣ overlay, once it shows.
    var overlay: Leader?
    /// ␣x file mode: the files list has the keys and the overlay lists them.
    var fileMode = false

    /// The snippet board on screen in the editor.
    var board: String?
    struct Live: Equatable {
        var what: String
        /// "building…", "1.2 s" or "failed".
        var state = ""
    }
    /// A figure edited in place.
    var live: Live?
    var outline: [OutlineEntry] = []
    /// Files that are not text.
    var binary: [String] = []
    var threads: [CommentThread] = []
    /// The thread on the cursor's line.
    var activeThread: String?
    /// The lines a comment is being written on.
    var compose: CommentAnchor?
    enum Side { case claude, comments }
    var side = Side.claude
    var docClasses: [DocClass] = []

    /// The preview's views that make sense now.
    var tabs: [PreviewTab] { PreviewTab.allCases.filter { $0 == .figure ? live != nil : $0 == .specimen ? page.doc?.kind == "class" : true } }
    func label(of tab: PreviewTab) -> String {
        switch tab {
        case .pdf: board.map { "Board \($0)" } ?? tab.rawValue
        case .figure: live?.state.isEmpty == false ? "Figure · \(live!.state)" : tab.rawValue
        case .problems: problems.isEmpty ? tab.rawValue : "\(tab.rawValue) (\(problems.count))"
        default: tab.rawValue
        }
    }
}

/// A SwiftUI view that takes the keys itself when nothing in it does, for its own vim keys.
final class KeyHost<Content: View>: NSHostingView<Content> {
    override var acceptsFirstResponder: Bool { true }
    override var focusRingMaskBounds: NSRect { .zero }
}

/// Takes files dropped anywhere on it.
final class DropView: NSView {
    var dropped: ([URL], _ option: Bool) -> Bool = { _, _ in false }
    override init(frame: NSRect) {
        super.init(frame: frame)
        registerForDraggedTypes([.fileURL])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    private func urls(_ info: any NSDraggingInfo) -> [URL] {
        // a drag that began in this app is a copy on its way out
        info.draggingSource == nil ? info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? [] : []
    }
    override func draggingEntered(_ info: any NSDraggingInfo) -> NSDragOperation { urls(info).isEmpty ? [] : .copy }
    override func draggingUpdated(_ info: any NSDraggingInfo) -> NSDragOperation { urls(info).isEmpty ? [] : .copy }
    override func performDragOperation(_ info: any NSDraggingInfo) -> Bool { dropped(urls(info), NSEvent.modifierFlags.contains(.option)) }
}

/// Offers each key to the window's ␣ handling before the views see it.
final class KeyWindow: NSWindow {
    var keyDown: (NSEvent) -> Bool = { _ in false }
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, keyDown(event) { return }
        super.sendEvent(event)
    }
}

@MainActor final class DocumentWindow: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSToolbarItemValidation, NSSplitViewDelegate, EditorBridgeDelegate, ChatHost, HomeHost, PaletteHost, WorkshopHost {
    let model = WindowModel()
    let bridge = EditorBridge()
    private let spellMenuHost = SpellMenu()
    let preview: Preview
    let chats = Chats()
    let chatBox = WebPane(page: "chat.html")
    let home = Home()
    let palette: Palette
    let history = History()
    let volumes = Volumes()
    let sidebar: Sidebar
    /// "/", "?" and ⌘F: find and replace, out of the editor's right edge (Find.swift).
    let findBar = FindBar()
    unowned let app: AppDelegate
    private var leaderKeys = LeaderKeys()
    private var leader: Leader?
    private var leaderTimer: Task<Void, Never>?
    private var responder: NSKeyValueObservation?
    private var sentClipboard = -1
    private var closingApproved = false
    private var pendingDocument: String?

    var documentID: String? { pendingDocument ?? model.page.doc?.id }
    var mayHaveEdits: Bool { model.page.saving || model.page.dirty }

    init(app: AppDelegate) {
        self.app = app
        preview = Preview(model: model)
        palette = Palette(model: model)
        sidebar = Sidebar(model: model, volumes: volumes)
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
        preview.skipDraft = { [weak self] session in
            guard let self, let chat = self.chats.chat(session: session), chat.options.auto, let began = chat.last.flatMap({ date($0.started_at) }) else { return false }
            return (self.model.page.editedAt ?? 0) / 1000 < began.timeIntervalSince1970
        }
        preview.toEditor = { [weak self] in self?.bridge.send($0, $1) }
        home.host = self
        palette.host = self
        preview.workshop.host = self
        history.showChanges = { [weak self] v in self?.showChanges(v) }
        history.showPDF = { [weak self] v in Task { await self?.preview.show(version: v.commit, label: age(v.time)) } }
        sidebar.run = { [weak self] in self?.run($0) }
        sidebar.command = { [weak self] id, args, bang in self?.run(id, args, bang: bang) }
        sidebar.openFile = { [weak self] in self?.openFile($0) }
        sidebar.go = { [weak self] in self?.go(to: $0, line: $1) }
        sidebar.leave = { [weak self] in self?.focusEditor() }
        sidebar.eject = { [weak self] in self?.eject($0) }
        sidebar.drag = { [weak self] in self?.dragOut($0) ?? NSItemProvider() }
        window.keyDown = { [weak self] in self?.leaderKey($0) ?? false }
        responder = window.observe(\.firstResponder) { [weak self] _, _ in
            Task { @MainActor in
                self?.updateLeader()
                self?.followActiveEditor()
                // file mode ends once the files list gives up the keys
                if let self, self.model.fileMode, !self.sidebarHasKeys { self.model.fileMode = false }
            }
        }

        // its own identifier: toolbars that share one copy each other's items, and each window
        // puts in and takes out its own (updateToolbar)
        let toolbar = NSToolbar(identifier: "document-\(UUID().uuidString)")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.toolbarStyle = .unified

        let tabs = NSHostingView(rootView: FileTabBar(model: model, select: { [weak self] in self?.bridge.send("open-file", ["path": $0]) }, close: { [weak self] in self?.bridge.send("close-file", ["path": $0]) }, drag: { [weak self] in self?.dragOut($0) ?? NSItemProvider() }))
        let bar = NSHostingView(rootView: PreviewBar(model: model, workshop: preview.workshop) { [weak self] in self?.runTool($0) })
        let pills = NSHostingView(rootView: PreviewPills(model: model, claude: { [weak self] in self?.show($0) }, closeVersion: { [weak self] in self?.preview.closeVersion() }))
        let cover = NSHostingView(rootView: PreviewCover(model: model, history: history, workshop: preview.workshop) { [weak self] in self?.open($0, focus: $1) })
        let status = NSHostingView(rootView: StatusBar(model: model) { [weak self] in self?.run("class-update", $0) })
        let start = KeyHost(rootView: HomeView(home: home, model: model))
        let overlay = NSHostingView(rootView: LeaderOverlay(model: model))
        let spellPanel = NSHostingView(rootView: SpellPanel(model: model))
        // the window's size is the user's, never the bars'
        for v in [tabs, bar, cover, status, start] as [any SizedByWindow] { v.sizingOptions = [] }
        for v in [overlay, pills, spellPanel] as [any SizedByWindow] { v.sizingOptions = [.intrinsicContentSize] }

        func column(_ top: NSView, _ main: NSView) -> NSView {
            let v = NSView()
            Self.fill(v, [top, main])
            let height = top.heightAnchor.constraint(equalToConstant: 34)
            if top === bar { barHeight = height }
            NSLayoutConstraint.activate([
                top.topAnchor.constraint(equalTo: v.topAnchor),
                height,
                main.topAnchor.constraint(equalTo: top.bottomAnchor),
                main.bottomAnchor.constraint(equalTo: v.bottomAnchor),
                v.widthAnchor.constraint(greaterThanOrEqualToConstant: 300),
            ])
            return v
        }
        split.isVertical = true
        split.dividerStyle = .thin
        split.delegate = self // only for the divider's wider grab area
        let left = column(tabs, bridge.webView)
        split.addArrangedSubview(left)
        let right = column(bar, preview.pane.webView)
        split.addArrangedSubview(right)
        // the sidebars and the window take their room from the editor: the pages keep their
        // size, and what was fitted on screen stays so
        split.setHoldingPriority(.defaultLow, forSubviewAt: 0)
        split.setHoldingPriority(.defaultLow + 10, forSubviewAt: 1)
        Self.fill(right, [cover])
        // no wider than what it shows, so the pages beside it keep their clicks
        pills.translatesAutoresizingMaskIntoConstraints = false
        right.addSubview(pills)
        NSLayoutConstraint.activate([
            pills.centerXAnchor.constraint(equalTo: right.centerXAnchor),
            pills.bottomAnchor.constraint(equalTo: right.bottomAnchor),
            pills.widthAnchor.constraint(lessThanOrEqualTo: right.widthAnchor),
        ])
        // spell mode's panel: over the top of the pages, as wide as they are
        spellPanel.translatesAutoresizingMaskIntoConstraints = false
        right.addSubview(spellPanel)
        NSLayoutConstraint.activate([
            spellPanel.topAnchor.constraint(equalTo: preview.pane.webView.topAnchor),
            spellPanel.leadingAnchor.constraint(equalTo: right.leadingAnchor),
            spellPanel.trailingAnchor.constraint(equalTo: right.trailingAnchor),
        ])
        coverView = cover
        overlayView = overlay
        homeView = start

        let content = DropView()
        content.dropped = { [weak self] in self?.dropped($0, attach: $1, onChat: false) ?? false }
        Self.fill(content, [split, status, start, overlay])
        // over the preview, under the welcome screen; its left edge is the editor's right
        content.addSubview(findBar, positioned: .below, relativeTo: start)
        findBar.send = { [weak self] in self?.bridge.send("find", $0) }
        findBar.closed = { [weak self] in if self?.showsHome == false { self?.focusEditor() } }
        NSLayoutConstraint.activate([
            split.topAnchor.constraint(equalTo: content.safeAreaLayoutGuide.topAnchor),
            split.bottomAnchor.constraint(equalTo: status.topAnchor),
            status.heightAnchor.constraint(equalToConstant: 24),
            status.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            start.topAnchor.constraint(equalTo: split.topAnchor),
            start.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            cover.topAnchor.constraint(equalTo: preview.pane.webView.topAnchor),
            cover.bottomAnchor.constraint(equalTo: right.bottomAnchor),
            overlay.bottomAnchor.constraint(equalTo: status.topAnchor),
            findBar.leadingAnchor.constraint(equalTo: left.trailingAnchor),
            // under the preview's bar, a little way down, as the Electron app has it
            findBar.topAnchor.constraint(equalTo: split.topAnchor, constant: 34 + 20 - FindBar.room),
        ])
        let main = NSViewController()
        main.view = content
        let side = NSViewController()
        let pane = NSHostingView(rootView: ChatPane(model: model, chats: chats, input: chatBox.webView, actions: ChatActions(
            send: { [weak self] in self?.chatBox.send("submit") },
            showInPDF: { [weak self] in self?.showInPDF($0, $1) },
            showVersion: { [weak self] commit, label in Task { await self?.preview.show(version: commit, label: label) } },
            pageOf: { [weak self] in await self?.preview.page(of: $0, line: $1) },
            focusBox: { [weak self] in self?.focusChat() }
        )))
        let notes = KeyHost(rootView: CommentsPane(model: model, act: { [weak self] in self?.bridge.send("comment", $0) }, delete: { [weak self] in self?.delete($0) }, done: { [weak self] in self?.focusEditor() }))
        for v in [pane, notes] as [any SizedByWindow] { v.sizingOptions = [] }
        let both = DropView()
        both.dropped = { [weak self] in self?.dropped($0, attach: $1, onChat: true) ?? false }
        Self.fill(both, [pane, notes])
        for v in [pane, notes] {
            v.topAnchor.constraint(equalTo: both.topAnchor).isActive = true
            v.bottomAnchor.constraint(equalTo: both.bottomAnchor).isActive = true
        }
        (chatView, commentsView) = (pane, notes)
        side.view = both
        let places = NSViewController()
        let list = KeyHost(rootView: SidebarPane(model: model, home: home, sidebar: sidebar))
        list.sizingOptions = []
        places.view = list
        sidebarItem = NSSplitViewItem(sidebarWithViewController: places)
        sidebarItem.minimumThickness = 200
        sidebarItem.maximumThickness = 360
        sidebarItem.allowsFullHeightLayout = true
        let mainItem = NSSplitViewItem(viewController: main)
        mainItem.minimumThickness = 620
        mainItem.automaticallyAdjustsSafeAreaInsets = false
        inspector = NSSplitViewItem(inspectorWithViewController: side)
        inspector.minimumThickness = 340
        inspector.maximumThickness = 640
        inspector.allowsFullHeightLayout = true
        inspector.isCollapsed = true
        panes.splitViewItems = [sidebarItem, mainItem, inspector]
        window.contentViewController = panes
        window.setContentSize(NSSize(width: 1320, height: 840))
        panes.view.layoutSubtreeIfNeeded()
        split.setPosition(split.bounds.width / 2, ofDividerAt: 0)
        split.autosaveName = "document"
        panes.splitView.autosaveName = "panes"
        showTab()
        showSide()
        showHomeView()
        followBar()
        tellChatBox()
        updateToolbar()
        // the toolbar may make its items only once the window is on screen
        Task { @MainActor [weak self] in self?.followPreviewTabs() }
        collapsing = inspector.observe(\.isCollapsed) { [weak self] _, _ in
            Task { @MainActor in
                self?.updateToolbar()
                self?.tellCommentsShown()
            }
        }
        // WebKit takes drops of its own; here they belong to the window
        for v in [bridge.webView, preview.pane.webView, chatBox.webView] { v.unregisterDraggedTypes() }
    }
    let split = NSSplitView()
    let panes = NSSplitViewController()
    private(set) var inspector = NSSplitViewItem()
    private var collapsing: NSKeyValueObservation?
    private(set) var sidebarItem = NSSplitViewItem()
    private(set) var homeView: NSView?
    private var chatView: NSView?
    private(set) var commentsView: NSView?
    private var sideWasOpen = false
    private var barHeight: NSLayoutConstraint?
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
        let covered = withObservationTracking { !model.tab.isPages || !model.hasPDF } onChange: { [weak self] in
            Task { @MainActor in self?.showTab() }
        }
        preview.viewChanged()
        coverView?.isHidden = !covered
        if covered, window?.firstResponder === preview.pane.webView { focusPreview() }
    }

    /// The inspector holds the chat and the comments; both stay as they were while hidden.
    private func showSide() {
        let side = withObservationTracking { model.side } onChange: { [weak self] in Task { @MainActor in self?.showSide() } }
        chatView?.isHidden = side != .claude
        commentsView?.isHidden = side != .comments
        updateToolbar()
        tellCommentsShown()
    }
    private func tellCommentsShown() { bridge.send("comments-shown", ["on": model.side == .comments && !inspector.isCollapsed]) }

    private func showHomeView() {
        let shown = withObservationTracking { home.isShown || model.page.doc == nil } onChange: { [weak self] in Task { @MainActor in self?.showHomeView() } }
        homeView?.isHidden = !shown
        if shown { findBar.dismiss() }
        // there is nothing to chat about or comment on there; what was open comes back
        if shown { if !inspector.isCollapsed { (sideWasOpen, inspector.isCollapsed) = (true, true) } } else if sideWasOpen { (sideWasOpen, inspector.isCollapsed) = (false, false) }
        updateToolbar()
        split.isHidden = shown // its web views would show through and take the clicks
        updateTitle()
    }

    /// A specimen's bar sits under the preview's own, with a line for each release request.
    private func followBar() {
        barHeight?.constant = withObservationTracking {
            guard model.tab == .specimen, let info = preview.workshop.info else { return 34 }
            return 34 + 37 + CGFloat(info.release_requests?.count ?? 0) * 40
        } onChange: { [weak self] in Task { @MainActor in self?.followBar() } }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // ------------------------------------------------------------------ to the page

    func tellPrefs() { for page in [bridge, chatBox] { page.send("prefs", Prefs.page) } }

    /// vim reads the clipboard synchronously, so the page keeps a copy; it goes over when it changed.
    func sendClipboard() {
        let board = NSPasteboard.general
        guard board.changeCount != sentClipboard else { return }
        sentClipboard = board.changeCount
        for page in [bridge, chatBox] { page.send("clipboard", ["text": board.string(forType: .string) ?? ""]) }
    }

    private func hasKeys(_ view: NSView?) -> Bool {
        guard let view, let at = window?.firstResponder as? NSView else { return false }
        return at.isDescendant(of: view)
    }
    var sidebarHasKeys: Bool { hasKeys(sidebarItem.viewController.view) }

    var focusedPane: String {
        let at = window?.firstResponder
        if home.isShown { return "empty" }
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
        model.fileMode = false
        guard !showsHome else { return focusHome() }
        window?.makeFirstResponder(bridge.webView)
        bridge.send("focus")
    }

    /// Opens the inspector on the chat and puts the caret in its box.
    func focusChat() {
        model.side = .claude
        openInspector(focus: true)
        focusChatBox()
    }
    private func focusChatBox() {
        // the box is off until the server runs Claude, and swallows every key then
        guard chats.isReady else { return _ = window?.makeFirstResponder(inspector.viewController.view) }
        window?.makeFirstResponder(chatBox.webView)
        chatBox.send("focus")
    }

    /// Slides the inspector out, as the toolbar's sidebar button does. Its views take the keys
    /// only once they are on screen, so `focus` runs again when it is out.
    func openInspector(focus: Bool = false) {
        guard inspector.isCollapsed else { return }
        let item = inspector
        NSAnimationContext.runAnimationGroup { _ in
            item.animator().isCollapsed = false
        } completionHandler: { [weak self] in
            Task { @MainActor in if focus { self?.focusInspector() } }
        }
    }
    private func focusInspector() {
        guard !inspector.isCollapsed else { return }
        if model.side == .claude { if window?.firstResponder !== chatBox.webView { focusChatBox() } } else if !hasKeys(commentsView) { focusSide() }
    }

    func openDocument(_ id: String) {
        if id == model.page.doc?.id { return leaveHome() }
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
            say("Opening…", false)
            bridge.send("open-document", ["id": id])
        }
    }

    // ------------------------------------------------------------------ from the page

    func spellMenu(word: String, british: String?, suggestions: [String], canAsk: Bool) async -> String? {
        await spellMenuHost.popUp(in: bridge.webView, word: word, british: british, suggestions: suggestions, canAsk: canAsk && chats.isReady)
    }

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
            tellPrefs()
            tellCommentsShown()
            // WebKit restarted the page: bring the document back
            if let id = model.page.doc?.id { bridge.send("open-document", ["id": id]) }
        case .state(let state):
            guard state != model.page else { return }
            let before = model.page
            model.page = state
            if state.doc != nil { pendingDocument = nil }
            if state.doc?.id != before.doc?.id { documentChanged(state.doc) }
            palette.follow(window?.firstResponder === bridge.webView ? state.ex : nil, in: window!)
            if state.current != before.current, let path = state.current, chats.touched.contains(path) {
                say("Claude is editing \(path) in a running turn: if you both change the same lines, Claude resolves it after the turn, keeping your text", false)
            }
            if state.current != before.current { preview.pane.send("latch-file", ["path": state.current as Any? ?? NSNull()]) }
            updateTitle()
            updateLeader()
        case .message(let text, let isError):
            say(text, isError)
            if isError { pendingDocument = nil }
        case .clipboard(let text): copy(text)
        case .command(let id, let args): runNative(id, args)
        case .registers: chatBox.send("registers", ["registers": body["registers"] ?? [:]])
        case .prompt(let text): askClaude(text)
        case .pulled:
            preview.refresh()
            loadDocClasses()
            if model.tab == .history { Task { await history.load() } }
        case .saved:
            preview.saved()
            if model.tab == .history { Task { await history.load() } }
        case .outline(let entries, let binary): (model.outline, model.binary) = (entries, binary)
        case .comments(let threads, let active): (model.threads, model.activeThread) = (threads, active)
        case .compose(let at): compose(at)
        case .board(let name): preview.show(board: name, body["board"] as? [String: Any] ?? [:])
        case .live(let figure): preview.show(live: figure)
        case .showPage(let page):
            if !model.tab.isPages { model.tab = .pdf }
            preview.pane.send("show-page", ["page": page])
        case .copyPage(let page): preview.copy(page: page)
        case .source(let path, let text): preview.pane.send("source", ["path": path, "text": text])
        case .forwardSync(let file, let line, let col, let quiet):
            if quiet {
                guard model.hasPDF, case .pdf = model.tab else { return }
            } else {
                guard model.hasPDF else { return say("No PDF to show it in: ⌘S builds", false) }
                model.tab = .pdf
            }
            preview.pane.send("forward-sync", ["file": file, "line": line, "col": col])
        case .sourceScroll(let file, let line): if model.latch { preview.pane.send("follow", ["file": file, "line": line]) }
        case .problems(let list): model.problems = list
        case .find(let forward, let matchCase, let regex):
            guard !showsHome else { return }
            findBar.show(forward: forward, matchCase: matchCase, regex: regex)
        case .findState(let count, let bad, let query): findBar.update(count: count, bad: bad, query: query)
        default: break
        }
    }

    private func chatPage(_ message: PageMessage, _ body: [String: Any]) {
        switch message {
        case .ready:
            sentClipboard = -1
            sendClipboard()
            tellPrefs()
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
            // every set redraws what reads it, equal or not
            guard state != model.pdf else { return }
            let leaderChanged = state.leader != model.pdf.leader
            model.pdf = state
            if leaderChanged { updateLeader() }
        case .message(let text, let isError): say(text, isError)
        case .clipboard(let text): copy(text)
        case .command("focus-editor", _): focusEditor()
        case .command("preview-tab", let args): stepPreview(args == "prev" ? -1 : 1)
        case .command(let id, _): run(id)
        case .snippetAction: bridge.send("snippet-action", ["action": body["action"] ?? "", "snippet": body["snippet"] ?? NSNull(), "arg": body["arg"] ?? NSNull()])
        case .goto(let file, let line, let col, let approximate):
            bridge.send("goto", ["file": file, "line": line, "col": col as Any? ?? NSNull()])
            focusEditor()
            if approximate { say("Approximate: no word spacing to read here", false) }
        case .selectSource(let focus):
            // made in the PDF just now: the editor shows it, and the keys stay in the PDF
            if focus {
                bridge.send("select-source", body["selection"] ?? NSNull())
                focusEditor()
            } else {
                bridge.send("mirror-source", body["selection"] ?? NSNull())
            }
        case .selectionCleared: bridge.send("selection-cleared")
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
        func item(_ title: String, _ id: String, _ value: String = "") {
            let item = NSMenuItem(title: title, action: #selector(runPdfMenu(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = [id, value]
            menu.addItem(item)
        }
        let short = text.count > 28 ? text.prefix(27) + "…" : text[...]
        if !text.isEmpty {
            item("Look Up “\(short)”", "look-up", text)
            menu.addItem(.separator())
            item("Copy", "copy")
            item("Copy as LaTeX Source", "copy-source")
        }
        item("Show in Editor", "show-in-editor")
        if !text.isEmpty, chats.isReady { item("Ask Claude About This", "ask-claude") }
        if !text.isEmpty {
            menu.addItem(.separator())
            item("Search with Google", "search", text)
        }
        let view = preview.pane.webView
        guard let at = window?.mouseLocationOutsideOfEventStream else { return }
        menu.popUp(positioning: nil, at: view.convert(at, from: nil), in: view)
    }

    @objc private func runPdfMenu(_ item: NSMenuItem) {
        guard let of = item.representedObject as? [String] else { return }
        let view = preview.pane.webView
        switch of[0] {
        case "look-up":
            guard let at = window?.mouseLocationOutsideOfEventStream else { return }
            view.showDefinition(for: NSAttributedString(string: of[1], attributes: [.font: NSFont.systemFont(ofSize: 14)]), at: view.convert(at, from: nil))
        case "search":
            var url = URLComponents(string: "https://www.google.com/search")!
            url.queryItems = [URLQueryItem(name: "q", value: of[1])]
            NSWorkspace.shared.open(url.url!)
        default: preview.pane.send("command", ["id": of[0]])
        }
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
    func show(_ activity: ClaudeActivity) {
        switch activity.kind {
        case .looking: preview.goToClaudePage()
        case .built: focusPreview()
        case .building: if let chat = chats.chat(session: activity.session) { chats.open(chat); focusChat() }
        case .failed(let why):
            guard let chat = chats.chat(session: activity.session) else { return show(.log) }
            model.claude = nil
            focusChat()
            Task { await chats.fix("The build of \(activity.commit.prefix(7)) failed\(why.map { ": \($0)" } ?? ""). Please fix it and build again.", in: chat) }
        }
    }

    // ------------------------------------------------------------------ what the chats ask for

    func saveForClaude() async {
        guard model.page.dirty else { return }
        _ = try? await bridge.saveAll(auto: true)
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
        let text = run.status == "done" || run.status == "stopped" ? "Claude finished\(turns > 0 ? ": \(turns) turn\(turns == 1 ? "" : "s")" : "")" : "Claude's run: \(run.status)"
        say(text, run.status == "failed")
        notify(model.page.doc?.title ?? "TeX dojo", "\(chat.title). \(text)")
    }

    func renameChat(_ title: String) {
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

    func showPastChats() {
        model.side = .claude
        inspector.isCollapsed = false
        updateToolbar()
        guard let item = window?.toolbar?.items.first(where: { $0.itemIdentifier == .pastChats }) else { return }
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
        if window?.attachedSheet == nil, (at as? NSTextView)?.isEditable != true, vimKey(event) { return true }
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

    /// The lists' own keys: the home screen, the sidebar and the comments.
    private func vimKey(_ event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command, .option, .control])
        guard !leaderKeys.pending, modifiers.isEmpty || modifiers == .control, let key = Self.name(of: event, control: modifiers == .control) else { return false }
        if sidebarHasKeys { return showsHome ? home.key(key) : sidebar.key(key) }
        if showsHome { return hasKeys(homeView) || window?.firstResponder === window ? home.key(key) : false }
        if key == "escape", hasKeys(commentsView) || hasKeys(coverView) { focusEditor(); return true }
        return false
    }
    private static func name(of event: NSEvent, control: Bool) -> String? {
        switch event.specialKey {
        case .upArrow: return "up"
        case .downArrow: return "down"
        case .leftArrow: return "left"
        case .rightArrow: return "right"
        case .carriageReturn, .enter: return "enter"
        case .tab: return "tab"
        default: break
        }
        if event.keyCode == 53 { return "escape" }
        if control { return event.charactersIgnoringModifiers.map { "^\($0)" } }
        return event.characters
    }

    /// Shows the overlay a while after ␣, and follows or hides it from then on.
    /// The editor or the chat box, whichever took the keys last, keeps its mode badge in color.
    private func followActiveEditor() {
        let at = window?.firstResponder
        if at === chatBox.webView, !model.chatBoxActive { model.chatBoxActive = true }
        if at === bridge.webView, model.chatBoxActive { model.chatBoxActive = false }
    }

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
        guard let delay = Prefs.leaderDelay else { return }
        leaderTimer = Task {
            try? await Task.sleep(for: .seconds(delay))
            if !Task.isCancelled { model.overlay = next }
        }
    }

    // ------------------------------------------------------------------ the bars

    private func runTool(_ item: Layout.BarItem) {
        if let command = item.command { run(command) } else {
            if !model.tab.isPages { model.tab = .pdf }
            preview.pane.send("command", ["id": item.id])
        }
    }

    @objc func runToolbarCommand(_ item: NSToolbarItem) { run(item.itemIdentifier == .pastChats ? "chats" : item.itemIdentifier.rawValue) }

    func validateToolbarItem(_ item: NSToolbarItem) -> Bool { canRun(item.itemIdentifier == .pastChats ? "chats" : item.itemIdentifier.rawValue) }

    // ------------------------------------------------------------------ sheets

    func showSignIn() {
        sheet(SignInSheet { [weak self] signedIn in
            self?.endSheet()
            if signedIn { Task { await self?.home.load() } }
        })
    }

    func sheet(_ view: some View, resizable: Bool = false) {
        guard let window, window.attachedSheet == nil else { return }
        palette.close()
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
        volumes.ejectAll()
        chats.show(nil)
        leaderTimer?.cancel()
        if let id = model.page.doc?.id { Task { await Server.shared.close(id) } }
        app.closed(self)
    }

    func windowDidBecomeKey(_ note: Notification) {
        app.used(self)
        sendClipboard()
        if window?.firstResponder === window || window?.firstResponder === bridge.webView { focusEditor() }
        if showsHome { Task { await home.load() } }
    }

    func windowDidResignKey(_ note: Notification) { bridge.send("flush") }

    /// The editor/preview divider stays a thin line, but it can be grabbed this far either side of it.
    static let dividerGrab: CGFloat = 12

    func splitView(_ splitView: NSSplitView, effectiveRect proposed: NSRect, forDrawnRect drawn: NSRect, ofDividerAt index: Int) -> NSRect {
        guard splitView === split else { return proposed }
        return drawn.insetBy(dx: -Self.dividerGrab, dy: 0).union(proposed)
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

    /// What the toolbar holds now. Home has its own group by the sidebar's button, so an open
    /// sidebar takes it in; the document's name in the title says what Documents did. The
    /// welcome screen and Home have only the sidebar's group; the chat's items are there only
    /// while the inspector is out. Items are taken out rather than hidden: a hidden item can
    /// leave its glass behind, and hidden ones still kept the trailing group off the edge.
    private var toolbarNow: [NSToolbarItem.Identifier] {
        let home = showsHome
        // the preview's views are parked on the trailing side, right before the next group (the
        // build status and buttons), wherever the editor/preview divider is: dragging the preview
        // narrower than the picker leaves the picker where it is
        var commands = Self.toolbarItems.map(\.id).filter { ![.home, .documents].contains($0) }
        commands.insert(.previewTabs, at: (commands.firstIndex(of: .flexibleSpace) ?? -1) + 1)
        let main: [NSToolbarItem.Identifier] = home ? [] : [.home, .sidebarTrackingSeparator] + commands
        let chat: [NSToolbarItem.Identifier] = home || inspector.isCollapsed ? [] : [.inspectorTrackingSeparator] + (model.side == .comments ? [.chatTitle] : Self.chatItems)
        return [.toggleSidebar, .space] + (home ? [.sidebarTrackingSeparator] : []) + main + chat
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarNow }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.toggleSidebar, .space, .flexibleSpace, .home, .sidebarTrackingSeparator, .previewTabs, .inspectorTrackingSeparator] + Self.toolbarItems.map(\.id) + Self.chatItems
    }

    /// Makes the toolbar hold `toolbarNow`: what differs after the shared start goes and comes back.
    func updateToolbar() {
        guard let toolbar = window?.toolbar else { return }
        // a view more or fewer (Figure, Specimen) makes the picker anew
        if let at = toolbar.items.firstIndex(where: { $0.itemIdentifier == .previewTabs }), (toolbar.items[at] as? NSToolbarItemGroup)?.subitems.count != model.tabs.count {
            toolbar.removeItem(at: at)
            toolbar.insertItem(withItemIdentifier: .previewTabs, at: at)
        }
        let want = toolbarNow, have = toolbar.items.map(\.itemIdentifier)
        guard want != have else { return }
        var same = 0
        while same < min(want.count, have.count), want[same] == have[same] { same += 1 }
        for i in (same..<have.count).reversed() { toolbar.removeItem(at: i) }
        for (i, id) in want.enumerated().dropFirst(same) { toolbar.insertItem(withItemIdentifier: id, at: i) }
    }

    /// The preview's views, as Finder's view picker is made: a toolbar item group that selects
    /// one, its icons in macOS's own glass segmented control. The names are the tooltips.
    private func previewTabsItem() -> NSToolbarItem {
        let tabs = model.tabs, warn = !model.problems.isEmpty
        let group = NSToolbarItemGroup(
            itemIdentifier: .previewTabs,
            images: tabs.map { NSImage(systemSymbolName: $0.symbol(warnings: warn), accessibilityDescription: model.label(of: $0))! },
            selectionMode: .selectOne,
            labels: tabs.map { model.label(of: $0) },
            target: self,
            action: #selector(previewTabPicked(_:))
        )
        group.label = "View"
        group.controlRepresentation = .expanded
        for (sub, tab) in zip(group.subitems, tabs) { sub.toolTip = model.label(of: tab) }
        group.selectedIndex = tabs.firstIndex(of: model.tab) ?? 0
        return group
    }

    @objc private func previewTabPicked(_ group: NSToolbarItemGroup) {
        let tabs = model.tabs
        if tabs.indices.contains(group.selectedIndex) { model.tab = tabs[group.selectedIndex] }
    }

    /// Keeps the picker on the view shown, its icons and names as they are now.
    private func followPreviewTabs() {
        let (tab, tabs, labels, warn) = withObservationTracking {
            (model.tab, model.tabs, model.tabs.map { model.label(of: $0) }, !model.problems.isEmpty)
        } onChange: { [weak self] in Task { @MainActor in self?.followPreviewTabs() } }
        updateToolbar()
        guard let group = window?.toolbar?.items.first(where: { $0.itemIdentifier == .previewTabs }) as? NSToolbarItemGroup, group.subitems.count == tabs.count else { return }
        for (i, sub) in group.subitems.enumerated() {
            sub.toolTip = labels[i]
            sub.label = labels[i]
            sub.image = NSImage(systemSymbolName: tabs[i].symbol(warnings: warn), accessibilityDescription: labels[i])
        }
        group.selectedIndex = tabs.firstIndex(of: tab) ?? 0
    }

    private func chatItem(_ id: NSToolbarItem.Identifier) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: id)
        if id == .chatTitle {
            item.label = "Chat"
            let view = NSHostingView(rootView: ChatTitle(model: model, chats: chats) { [weak self] in self?.run($0) })
            view.sizingOptions = [.minSize, .intrinsicContentSize]
            // a narrow inspector truncates the title rather than overflowing the buttons
            view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            item.view = view
            item.isBordered = false
            item.visibilityPriority = .low
            return item
        }
        let (name, symbol, command) = id == .newChat ? ("New Chat", "plus", "new-chat") : ("Past Chats", "clock", "chats")
        item.label = name
        item.toolTip = command == "new-chat" ? "New Chat (␣ n)" : "Past Chats (:Chats)"
        // never in the toolbar's overflow (») menu: the title gives way first
        item.visibilityPriority = .user
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
        item.isBordered = true
        item.target = self
        item.action = #selector(runToolbarCommand(_:))
        return item
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar: Bool) -> NSToolbarItem? {
        if [.chatTitle, .newChat, .pastChats].contains(id) { return chatItem(id) }
        if id == .previewTabs { return previewTabsItem() }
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
    static let home = Self("home"), documents = Self("documents")
    static let previewTabs = Self("preview-tabs")
}
