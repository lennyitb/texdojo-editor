// One window per document: a unified toolbar, the file tabs, the editor web view and the
// status line. Everything but the web view is native.

import AppKit
import SwiftUI
import WebKit

/// What the SwiftUI bars read.
@MainActor @Observable final class WindowModel {
    var page = PageState()
    var message = ""
    var messageIsError = false
}

@MainActor final class DocumentWindow: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSToolbarItemValidation, EditorBridgeDelegate {
    let model = WindowModel()
    let bridge = EditorBridge()
    private unowned let app: AppDelegate
    private var pageReady = false
    /// Events for a page that has not loaded yet.
    private var waiting: [() -> Void] = []
    private var sentClipboard = -1
    private var closingApproved = false
    private var pendingDocument: String?

    var documentID: String? { pendingDocument ?? model.page.doc?.id }
    var mayHaveEdits: Bool { model.page.saving || model.page.tabs.contains(where: \.dirty) }

    init(app: AppDelegate) {
        self.app = app
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 780), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "TeX dojo"
        window.minSize = NSSize(width: 560, height: 360)
        window.tabbingMode = .disallowed
        window.isReleasedWhenClosed = false
        super.init(window: window)
        window.delegate = self
        bridge.delegate = self

        let toolbar = NSToolbar(identifier: "document")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.toolbarStyle = .unified

        let tabs = NSHostingView(rootView: FileTabBar(model: model, select: { [weak self] in self?.send("open-file", ["path": $0]) }, close: { [weak self] in self?.send("close-file", ["path": $0]) }))
        let status = NSHostingView(rootView: StatusBar(model: model))
        let empty = NSHostingView(rootView: EmptyDocument(model: model) { [weak self] in self?.showDocuments() })
        let content = NSView()
        for v in [tabs, bridge.webView, status, empty] {
            v.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(v)
            v.leadingAnchor.constraint(equalTo: content.leadingAnchor).isActive = true
            v.trailingAnchor.constraint(equalTo: content.trailingAnchor).isActive = true
        }
        // the window's size is the user's, never the bars'
        tabs.sizingOptions = []
        status.sizingOptions = []
        empty.sizingOptions = []
        NSLayoutConstraint.activate([
            tabs.topAnchor.constraint(equalTo: content.topAnchor),
            tabs.heightAnchor.constraint(equalToConstant: 34),
            bridge.webView.topAnchor.constraint(equalTo: tabs.bottomAnchor),
            bridge.webView.bottomAnchor.constraint(equalTo: status.topAnchor),
            status.heightAnchor.constraint(equalToConstant: 24),
            status.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            empty.topAnchor.constraint(equalTo: tabs.topAnchor),
            empty.bottomAnchor.constraint(equalTo: bridge.webView.bottomAnchor),
        ])
        emptyView = empty
        window.contentView = content
    }
    private var emptyView: NSView?

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // ------------------------------------------------------------------ to the page

    private func send(_ channel: String, _ payload: Any = NSNull()) {
        let go = { [bridge] in bridge.emit(channel, payload) }
        if pageReady { go() } else { waiting.append(go) }
    }

    /// vim reads the clipboard synchronously, so the page keeps a copy; it goes over when it changed.
    func sendClipboard() {
        let board = NSPasteboard.general
        guard board.changeCount != sentClipboard else { return }
        sentClipboard = board.changeCount
        send("clipboard", ["text": board.string(forType: .string) ?? ""])
    }

    /// Two steps: the web view takes the keys, then the page puts the caret in CodeMirror.
    func focusEditor() {
        window?.makeFirstResponder(bridge.webView)
        send("focus")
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
            send("open-document", ["id": id])
            focusEditor()
        }
    }

    // ------------------------------------------------------------------ from the page

    func mayOpen(_ id: String) -> Bool {
        guard let other = app.holder(of: id), other !== self else { return true }
        other.window?.makeKeyAndOrderFront(nil)
        return false
    }

    func page(_ message: PageMessage) {
        switch message {
        case .ready:
            pageReady = true
            sendClipboard()
            for go in waiting { go() }
            waiting = []
        case .state(let state):
            guard state != model.page else { return }
            model.page = state
            if state.doc != nil { pendingDocument = nil }
            emptyView?.isHidden = state.doc != nil
            window?.title = state.doc?.title ?? "TeX dojo"
            window?.subtitle = state.doc.map { "\($0.slug) · \(state.commit.prefix(7))" } ?? ""
            window?.isDocumentEdited = state.tabs.contains(where: \.dirty)
        case .message(let text, let isError):
            model.message = text
            model.messageIsError = isError
            if isError { pendingDocument = nil }
        case .clipboard(let text):
            let board = NSPasteboard.general
            board.clearContents()
            board.setString(text, forType: .string)
            sentClipboard = board.changeCount
        case .command(let id, let args):
            runNative(id, args)
        }
    }

    // ------------------------------------------------------------------ commands

    private static let pageCommands: Set = ["save-build", "pull", "find", "focus-editor", "normal-mode", "close"]
    private static let nativeCommands: Set = ["documents", "home", "files", "theme"]

    func canRun(_ id: String) -> Bool {
        if window?.attachedSheet != nil { return false }
        if Self.nativeCommands.contains(id) { return id != "files" || model.page.doc != nil }
        return id == "close" || Self.pageCommands.contains(id) && model.page.doc != nil
    }

    /// Runs a command from a menu or the toolbar.
    func run(_ id: String) {
        guard canRun(id) else { return }
        if id == "focus-editor" { return focusEditor() }
        if Self.pageCommands.contains(id) { send("command", ["id": id]) } else { runNative(id, "") }
    }

    private func runNative(_ id: String, _ args: String) {
        switch id {
        case "documents", "home": showDocuments()
        case "files": showFiles()
        case "theme": app.setTheme(args)
        case "close": window?.performClose(nil)
        default:
            model.message = "“\(Layout.shared.commands[id]?.title ?? id)” is not in the native app yet"
            model.messageIsError = false
        }
    }

    @objc func runToolbarCommand(_ item: NSToolbarItem) { run(item.itemIdentifier.rawValue) }

    func validateToolbarItem(_ item: NSToolbarItem) -> Bool { canRun(item.itemIdentifier.rawValue) }

    // ------------------------------------------------------------------ sheets

    func showDocuments() {
        sheet(PickerSheet(title: "Documents", prompt: "Find a document", load: {
            try await Server.shared.documents().sorted { $0.updated_at > $1.updated_at }.map { .init(id: $0.id, title: $0.title, detail: $0.slug) }
        }, pick: { [weak self] in self?.endSheet(); if let id = $0 { self?.openDocument(id) } else { self?.focusEditor() } }))
    }

    func showFiles() {
        let files = model.page.files
        sheet(PickerSheet(title: "Files", prompt: "Find a file", load: { files.map { .init(id: $0, title: $0, detail: "") } }, pick: { [weak self] in
            self?.endSheet()
            if let path = $0 { self?.send("open-file", ["path": path]) }
            self?.focusEditor()
        }))
    }

    private func sheet(_ view: some View) {
        guard let window, window.attachedSheet == nil else { return }
        let sheet = NSWindow(contentViewController: NSHostingController(rootView: view))
        window.beginSheet(sheet)
    }

    private func endSheet() {
        if let sheet = window?.attachedSheet { window?.endSheet(sheet) }
    }

    // ------------------------------------------------------------------ saving and closing

    /// Saves what is unsaved. False when it could not and the user wants to stay.
    func saveBeforeClosing(verb: String) async -> Bool {
        guard pageReady, mayHaveEdits else { return true }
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
        if let id = model.page.doc?.id { Task { await Server.shared.close(id) } }
        app.closed(self)
    }

    func windowDidBecomeKey(_ note: Notification) {
        app.used(self)
        sendClipboard()
        if window?.firstResponder === window || window?.firstResponder === bridge.webView { focusEditor() }
    }

    // ------------------------------------------------------------------ toolbar

    /// The toolbar's commands in LAYOUT.toolbar's order. Its status texts are the window's title
    /// and subtitle here, as Mac apps have them.
    private static let toolbarItems: [(id: NSToolbarItem.Identifier, item: Layout.BarItem?)] = Layout.shared.toolbar.compactMap { item in
        if item.kind == "flex" { return (.flexibleSpace, nil) }
        return item.command.map { (NSToolbarItem.Identifier($0), item) }
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { Self.toolbarItems.map(\.id) }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { Self.toolbarItems.map(\.id) }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar: Bool) -> NSToolbarItem? {
        guard let spec = Self.toolbarItems.first(where: { $0.id == id })?.item else { return nil }
        let item = NSToolbarItem(itemIdentifier: id)
        let name = Layout.shared.commands[id.rawValue]?.title ?? spec.label ?? id.rawValue
        item.label = name
        item.toolTip = Layout.shared.tooltips[spec.id]
        item.image = NSImage(systemSymbolName: spec.symbol ?? "circle", accessibilityDescription: name)
        item.isBordered = true
        item.target = self
        item.action = #selector(runToolbarCommand(_:))
        return item
    }
}
