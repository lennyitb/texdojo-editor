// What each command of src/shared/commands.ts does here. The editor page runs those that work
// on text; the rest are native. `run` is for menus, the toolbar, the palette and ␣ keys in
// native views, and `runNative` also for what the page passes on (an ex command or a ␣ key).

import AppKit
import UserNotifications

extension DocumentWindow {
    /// Commands the editor page runs.
    nonisolated static let inEditor = Set([
        "save-build", "pull", "find", "normal-mode", "close", "forward-sync", "next-problem", "prev-problem", "close-tab", "next-tab", "prev-tab",
        "conflict-ours", "conflict-theirs", "conflict-both", "resolve-with-claude", "unwrap", "spell", "comment", "next-comment", "prev-comment", "palette-ex",
        "new-file", "new-folder", "move-file", "delete-file", "undo-file-op",
    ]).union(snippets)
    private nonisolated static let snippets: Set = [
        "new-snippet", "copy-snippet", "copy-snippet-image", "export-snippet", "send-snippet", "snippet-this", "boards", "board", "board-back", "dup-snippet",
        "promote", "keep-only", "delete-snippet", "board-delete", "edit-in-place", "variants", "next-snippet", "prev-snippet",
    ]
    /// Commands that need no open document.
    nonisolated static let anytime: Set = [
        "home", "documents", "classes", "new-document", "new-snippets", "new-from-folder", "new-class", "link-class", "theme", "settings", "close", "check-updates", "restart-update", "sign-in",
    ]
    private nonisolated static let onAnyDocument: Set = ["rename-document", "export-pdf", "export-zip", "export-folder"]
    private nonisolated static let onPDF: Set = ["print", "pdf-back", "pdf-forward"]
    private nonisolated static let native: Set = [
        "focus-editor", "focus-pdf", "focus-chat", "claude", "comments", "sidebar", "build", "latch", "log", "follow-claude", "claude-page", "history", "problems",
        "new-chat", "chats", "rename-chat", "accept", "review-resolution", "undo-resolution", "files", "palette-commands", "palette-outline", "outline", "add-files", "attach",
        "file-mode",
        "specimen", "build-specimens", "class-variant", "compare", "class-problem", "class-github", "class-release", "use-class", "class-update", "class-usage",
    ]
    /// Every command this app has, for the check that none of the table is missing.
    nonisolated static let all = inEditor.union(anytime).union(onAnyDocument).union(onPDF).union(native)

    var showsHome: Bool { home.isShown || model.page.doc == nil }

    func canRun(_ id: String) -> Bool {
        if window?.attachedSheet != nil { return false }
        if Self.anytime.contains(id) { return true }
        if Self.onAnyDocument.contains(id), home.selected != nil { return true }
        if Self.onPDF.contains(id) { return model.hasPDF && !showsHome }
        return model.page.doc != nil
    }

    func run(_ id: String) { run(id, "") }
    func run(_ id: String, _ args: String) { run(id, args, bang: false) }
    func run(_ id: String, _ args: String, bang: Bool) {
        guard canRun(id) else {
            // a menu item is off then; a ␣ key says why nothing happened
            if window?.attachedSheet == nil { say(model.page.doc == nil ? "Open a document first" : "No PDF yet: ⌘S builds", false) }
            return
        }
        if id == "close", showsHome { return closeHome() }
        guard Self.inEditor.contains(id) else {
            if id == "focus-editor", window?.firstResponder === preview.pane.webView { return preview.pane.send("command", ["id": id]) } // a selection there comes along
            return runNative(id, args)
        }
        if home.isShown { leaveHome() }
        if id == "normal-mode" {
            if window?.firstResponder === chatBox.webView { return chatBox.send("normal-mode") }
            focusEditor()
        }
        if ["find", "palette-ex", "comment"].contains(id) { window?.makeFirstResponder(bridge.webView) }
        var event: [String: Any] = ["id": id, "args": args]
        if bang { event["bang"] = true }
        if focusedPane == "pdf", model.tab.isPages { event["pdfPage"] = model.pdf.page }
        bridge.send("command", event)
    }

    func runNative(_ id: String, _ args: String) {
        let arg = args.trimmingCharacters(in: .whitespaces)
        // the document comes back for what is done to it; its own name and exports work from home
        if home.isShown, !Self.anytime.contains(id), !Self.onAnyDocument.contains(id) { leaveHome() }
        if preview.workshop.run(id, specimenArgs(id, arg)) { return }
        switch id {
        case "home": showHome(arg == "stay" ? home.place : .welcome)
        case "documents": showHome(.all)
        case "classes":
            guard ["", "thumbs", "list"].contains(arg) else { return say("Usage: :Classes thumbs | list", true) }
            if !arg.isEmpty { UserDefaults.standard.set(arg == "list", forKey: "classList") }
            showHome(.classes)
        case "new-document": home.newDocument()
        case "new-snippets": home.newDocument(template: "snippets")
        case "new-from-folder": home.newDocument(folder: true)
        case "new-class": home.newClass(arg)
        case "link-class": home.linkClass(arg)
        case "rename-document": theDocument { self.home.rename($0) }
        case "export-pdf":
            guard let what = ExportKind(rawValue: arg.isEmpty ? "pdf" : arg) else { return say("Usage: :Export pdf | zip | folder", true) }
            if what == .pdf, home.selected == nil, let (pdf, name) = preview.onScreen { return keep(pdf, as: name) }
            theDocument { self.export($0, what) }
        case "export-zip": theDocument { self.export($0, .zip) }
        case "export-folder": theDocument { self.export($0, .folder) }
        case "print": if model.hasPDF { preview.print(from: window) } else { say("No PDF yet: ⌘S builds", false) }
        case "pdf-back", "pdf-forward": preview.pane.send("command", ["id": id])
        case "sign-in": showSignIn()
        case "settings": app.showSettings()
        case "check-updates": if app.updates.canCheck { app.updates.check() } else { say("This build doesn't look for updates", false) }
        case "restart-update": if !app.updates.restart() { say("No update is waiting", false) }
        case "theme":
            guard ["", "light", "dark", "system"].contains(arg) else { return say("Usage: :Theme light | dark | system", true) }
            app.setTheme(arg)
        case "close": closeHome()

        case "focus-editor": focusEditor()
        case "focus-pdf": focusPreview()
        case "focus-chat": focusChat()
        case "build": preview.build()
        case "latch":
            preview.toggleLatch()
            say(model.latch ? "The PDF and the source scroll together" : "The PDF and the source scroll apart", false)
        case "log": show(.log)
        case "problems": show(.problems)
        case "history": show(.history)
        case "follow-claude":
            model.followClaude.toggle()
            say(model.followClaude ? "Following Claude: the PDF goes to the page it looks at" : "Not following Claude: its page is still marked (␣g goes there)", false)
        case "claude-page": preview.goToClaudePage()

        case "files": openPalette(arg)
        case "palette-commands": openPalette(">")
        case "palette-outline": openPalette("@")
        case "outline": toggleSidebar(arg)
        case "add-files": addFiles()
        case "attach": attachFolder()
        case "file-mode": toggleFileMode()

        case "claude": toggleSide(.claude)
        case "comments": toggleSide(.comments)
        case "sidebar":
            let inside = focusedPane == "agent"
            inspector.animator().isCollapsed.toggle()
            if inside { focusEditor() }
        case "new-chat":
            chats.newChat()
            focusChat()
        case "chats": showPastChats()
        case "rename-chat": renameChat(arg)
        case "accept": Task { await chats.toggleAccept() }
        case "review-resolution": Task { await chats.reviewResolution() }
        case "undo-resolution": Task { await chats.undoResolution() }

        case "use-class": useClass(arg)
        case "class-update":
            guard let doc = model.page.doc, doc.kind != "class" else { return say("Open a document that uses a class", true) }
            changeClasses(":ClassUpdate") { let cs = try await Server.shared.updateClasses(doc.id, arg); return (cs, "Classes: \(DocClass.line(cs))") }
        default: say("“\(Layout.shared.commands[id]?.title ?? id)” is not in the native app", true)
        }
    }

    // ------------------------------------------------------------------ the home screen

    /// What a new window opens with; asks for a login when there is none.
    func start() {
        showHome(.welcome)
        Task { if await Server.shared.status().source == nil { showSignIn() } }
    }

    func showHome(_ place: Home.Place) {
        home.place = place
        home.isShown = true
        bridge.send("flush")
        Task {
            await home.load()
            if showsHome { focusHome() }
        }
        focusHome()
    }

    func focusHome() { if let homeView, window?.attachedSheet == nil { window?.makeFirstResponder(homeView) } }

    func leaveHome() {
        guard model.page.doc != nil else { return }
        home.isShown = false
        Task { focusEditor() } // once the editor is back on screen
    }

    /// ⌘W on the home screen: back to its start, and from there the window closes.
    private func closeHome() {
        if !home.isShown, model.page.doc != nil { showHome(.welcome) } else if home.place != .welcome { home.place = .welcome } else { window?.performClose(nil) }
    }

    /// Another document is in the window, or the first one.
    func documentChanged(_ doc: PageState.Doc?) {
        preview.show(doc)
        chats.show(doc?.id)
        volumes.show(doc?.id)
        history.show(doc?.id)
        findBar.dismiss()
        (model.compose, model.docClasses, sidebar.selection, sidebar.opened) = (nil, [], nil, [])
        guard let doc else { return }
        Prefs.lastDocument = doc.id
        loadDocClasses()
        leaveHome()
    }

    func updateTitle() {
        let page = model.page
        window?.title = showsHome ? "TeX dojo" : page.doc?.title ?? "TeX dojo"
        // the welcome screen says it in large type; the Window menu still has the name
        window?.titleVisibility = showsHome ? .hidden : .visible
        window?.subtitle = showsHome ? "" : page.doc.map { ([$0.kind == "class" ? "Class \($0.slug)" : $0.slug, String(page.commit.prefix(7)), page.unsaved].filter { !$0.isEmpty }).joined(separator: " · ") } ?? ""
        window?.isDocumentEdited = page.tabs.contains(where: \.dirty)
    }

    /// The document picked on the home screen, or the open one, as the server has it now.
    private func theDocument(_ use: @escaping @MainActor (DocumentInfo) -> Void) {
        if let d = home.selected { return use(d) }
        guard let id = model.page.doc?.id else { return say("Open a document first", false) }
        Task { do { use(try await Server.shared.document(id)) } catch { say(error.localizedDescription, true) } }
    }

    func renamed(_ doc: DocumentInfo) { if doc.id == model.page.doc?.id { Task { await bridge.pull() } } }

    // ------------------------------------------------------------------ panes

    /// Shows a view of the preview with the keys in it, or goes back to the pages.
    func show(_ tab: PreviewTab) {
        model.tab = model.tab == tab ? .pdf : tab
        if model.tab == .pdf { return focusEditor() }
        Task { focusPreview() } // once SwiftUI has made the view
    }

    /// gt and gT over the preview.
    func stepPreview(_ by: Int) {
        let tabs = model.tabs, at = tabs.firstIndex(of: model.tab) ?? 0
        model.tab = tabs[(at + by + tabs.count) % tabs.count]
        Task { focusPreview() }
    }

    /// ␣c and ␣C go to an open pane first, and close the one that has the keys.
    private func toggleSide(_ side: WindowModel.Side) {
        if !inspector.isCollapsed, model.side == side, focusedPane == "agent" {
            inspector.animator().isCollapsed = true
            return focusEditor()
        }
        if side == .claude { return focusChat() }
        model.side = side
        openInspector(focus: true)
        focusSide()
    }
    func focusSide() {
        commentsView?.isHidden = false // the observation unhides it only after this
        window?.makeFirstResponder(commentsView)
    }

    private func toggleSidebar(_ arg: String) {
        let was = sidebar.tab
        switch arg {
        case "files": sidebar.tab = .files
        case "outline": sidebar.tab = .outline
        case "": break
        default: return say("Usage: :Outline files | outline", true)
        }
        if !sidebarItem.isCollapsed, sidebarHasKeys, arg.isEmpty || sidebar.tab == was {
            sidebarItem.animator().isCollapsed = true
            return focusEditor()
        }
        sidebarItem.isCollapsed = false
        if sidebar.selection == nil { sidebar.selection = sidebar.rows.first?.id }
        window?.makeFirstResponder(sidebarItem.viewController.view)
    }

    /// ␣x: the files list takes the keys, with an overlay of what they do (r, dd, n, N); ␣x or
    /// esc leaves.
    private func toggleFileMode() {
        if model.fileMode, sidebarHasKeys {
            model.fileMode = false
            return focusEditor()
        }
        sidebar.tab = .files
        sidebarItem.isCollapsed = false
        if let at = model.page.current, sidebar.rows.contains(where: { $0.id == at }) { sidebar.selection = at }
        if sidebar.selection == nil { sidebar.selection = sidebar.rows.first?.id }
        window?.makeFirstResponder(sidebarItem.viewController.view)
        model.fileMode = true
    }

    private func openPalette(_ text: String) { if let window { palette.open(text, over: window) } }

    func askClaude(_ prompt: String) {
        model.side = .claude
        openInspector()
        Task { await chats.sendAsIs(prompt) }
    }

    func compose(_ at: CommentAnchor) {
        model.side = .comments
        openInspector(focus: true)
        focusSide() // the window gives the keys only to a field in the view that has them
        model.compose = at
    }

    func delete(_ thread: CommentThread) {
        Task {
            if await confirm("Delete this comment thread?", "\(thread.place), \(thread.messages.count) message\(thread.messages.count == 1 ? "" : "s"). The document's history keeps it.", button: "Delete") { bridge.send("comment", ["action": "delete", "id": thread.id]) }
        }
    }

    // ------------------------------------------------------------------ for the palette and the lists

    func openFile(_ path: String) {
        bridge.send("open-file", ["path": path])
        focusEditor()
    }
    func go(to file: String, line: Int) {
        bridge.send("goto", ["file": file, "line": line, "col": NSNull()])
        focusEditor()
    }
    func startEx(_ text: String, replace: Bool) {
        window?.makeFirstResponder(bridge.webView)
        bridge.send("ex", ["text": text, "replace": replace])
    }
    func search(_ text: String) async -> [EditorBridge.Hit] { await bridge.search(text, limit: 200) }
    func excerpt(_ path: String, line: Int) async -> EditorBridge.Excerpt? { await bridge.excerpt(path, line: line) }

    func showChanges(_ v: Version) {
        guard let doc = model.page.doc else { return }
        guard let before = v.parents.first else { return say("That is the document's first version", false) }
        Task {
            do { showDiff("\(v.title)\n\(v.who) · \(age(v.time))", try await Server.shared.diff(doc.id, before, v.commit), actions: []) } catch { say("Could not load the changes: \(error.localizedDescription)", true) }
        }
    }

    // ------------------------------------------------------------------ classes

    func save() async -> Bool { ((try? await bridge.saveAll()) ?? ["?"]).isEmpty }

    /// `:Specimen add name` writes the name into the class's texdojo.toml, which the editor does.
    private func specimenArgs(_ id: String, _ arg: String) -> String {
        guard id == "specimen", let m = arg.wholeMatch(of: /add\s+([\w-]+)/), let info = preview.workshop.info else { return arg }
        bridge.send("add-specimen", ["name": String(m.1), "have": info.specimens])
        return String(m.1)
    }

    func loadDocClasses() {
        guard let doc = model.page.doc, doc.kind != "class" else { return }
        Task {
            let found = (try? await Server.shared.docClasses(doc.id)) ?? []
            if model.page.doc?.id == doc.id { model.docClasses = found }
        }
    }

    private func useClass(_ arg: String) {
        guard let doc = model.page.doc else { return }
        if doc.kind == "class" { return preview.workshop.useInDocument() }
        let words = arg.split(separator: " ").map(String.init)
        guard let name = words.first else {
            Task { do { say(DocClass.line(try await Server.shared.docClasses(doc.id)), false) } catch { say(error.localizedDescription, true) } }
            return
        }
        changeClasses(":Class") {
            guard await self.save() else { return nil }
            let cs = try await Server.shared.useClass(doc.id, name, ref: words.count > 1 ? words[1] : "main")
            return (cs, "Uses \(DocClass.line(cs.filter { $0.name == name })): building")
        }
    }
    private func changeClasses(_ what: String, _ change: @escaping @MainActor () async throws -> ([DocClass], String)?) {
        Task {
            do {
                guard let (classes, text) = try await change() else { return }
                model.docClasses = classes
                say(text, false)
                await bridge.pull()
                preview.build()
            } catch { say("\(what): \(error.localizedDescription)", true) }
        }
    }

    // ------------------------------------------------------------------ files in and out

    func save(_ data: Data, as name: String) async throws -> URL? {
        guard let window else { return nil }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.directoryURL = .downloadsDirectory
        guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return nil }
        try data.write(to: url)
        return url
    }
    private func keep(_ data: Data, as name: String) {
        Task { do { if let url = try await save(data, as: name) { reveal(url) } } catch { say("Could not export: \(error.localizedDescription)", true) } }
    }
    private func reveal(_ url: URL) {
        say("Exported \(url.lastPathComponent)", false)
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    func export(_ doc: DocumentInfo, _ what: ExportKind) {
        Task {
            do {
                if what == .pdf {
                    guard let pdf = try await Server.shared.pdf(doc) else { return say("\(doc.title) has no PDF yet: build it first", true) }
                    return keep(pdf, as: Names.pdf(title: doc.title, slug: doc.slug))
                }
                let files = try await Server.shared.source(doc.id, unsaved: doc.id == model.page.doc?.id ? await bridge.unsavedTexts() : [:])
                if what == .zip { return keep(try Zip.write(files.map { TarEntry(path: "\(doc.slug)/\($0.path)", data: $0.data) }), as: "\(doc.slug).zip") }
                guard let window, let parent = await pick(folders: true, files: false, button: "Export Here", "A folder named \(doc.slug) is made inside the one you pick.", in: window).first else { return }
                reveal(try LocalFiles.write(files, named: doc.slug, in: parent))
            } catch { say("Could not export: \(error.localizedDescription)", true) }
        }
    }

    private func pick(folders: Bool, files: Bool, button: String, _ message: String, in window: NSWindow) async -> [URL] {
        let panel = NSOpenPanel()
        (panel.canChooseDirectories, panel.canChooseFiles, panel.allowsMultipleSelection, panel.canCreateDirectories) = (folders, files, files, folders && !files)
        (panel.prompt, panel.message) = (button, message)
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : []
    }

    private func addFiles() {
        guard let window else { return }
        Task { await add(pick(folders: true, files: true, button: "Add", "The files are copied into the document as one commit.", in: window)) }
    }

    private func add(_ urls: [URL], chat: Chat? = nil) async {
        guard !urls.isEmpty, let doc = model.page.doc else { return }
        do {
            let files = try await Task.detached { try LocalFiles.read(urls) }.value
            guard !files.isEmpty else { return say("There is nothing to add in there", false) }
            try await Server.shared.add(files, to: doc.id, session: chat?.id)
            if chat != nil { return say("Copied \(files.count) file\(files.count == 1 ? "" : "s") into this chat's workspace only", false) }
            await bridge.pull()
            say("Added \(files.count == 1 ? files[0].path : "\(files.count) files") to the document", false)
        } catch { say("Adding files failed: \(error.localizedDescription)", true) }
    }

    /// Files dropped on the window go into the document, and those dropped on a chat into that
    /// chat's working copy. With ⌥, a folder is attached instead.
    func dropped(_ urls: [URL], attach: Bool, onChat: Bool) -> Bool {
        guard model.page.doc != nil, !showsHome, !urls.isEmpty else { return false }
        if attach, urls.count == 1, (try? urls[0].resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true { self.attach(urls[0]) } else { Task { await add(urls, chat: onChat && model.side == .claude ? chats.current : nil) } }
        return true
    }

    private func attachFolder() {
        guard let window else { return }
        Task { if let url = await pick(folders: true, files: false, button: "Attach", "The document can read this folder at /volumes while its window is open.", in: window).first { attach(url) } }
    }
    private func attach(_ url: URL) {
        say("Attaching \(url.lastPathComponent)…", false)
        Task {
            do {
                let v = try await volumes.attach(url)
                say("Attached \(v.name) read-only at /volumes/\(v.name). Files are read from this Mac when something opens them, while this window is open.", false)
            } catch { say("Attaching failed: \(error.localizedDescription)", true) }
        }
    }
    func eject(_ name: String) {
        Task { do { try await volumes.eject(name); say("Ejected \(name)", false) } catch { say("Eject failed: \(error.localizedDescription)", true) } }
    }

    /// A file on its way to Finder or another app, with what is in the editor now.
    func dragOut(_ path: String) -> NSItemProvider {
        let provider = NSItemProvider()
        guard let doc = model.page.doc?.id else { return provider }
        provider.suggestedName = (path as NSString).lastPathComponent
        provider.registerFileRepresentation(for: .init(filenameExtension: (path as NSString).pathExtension) ?? .data, visibility: .all) { done in
            nonisolated(unsafe) let done = done // called once, from wherever the file is ready
            Task { @MainActor [weak self] in
                let text = await self?.bridge.unsavedTexts()[path]
                let data: Data? = if let text { Data(text.utf8) } else { await Server.shared.file(doc, path) }
                let url = data.flatMap { LocalFiles.dragCopy(path, $0, of: doc) }
                done(url, false, url == nil ? CocoaError(.fileNoSuchFile) : nil)
            }
            return nil
        }
        return provider
    }

    // ------------------------------------------------------------------ notifications

    /// Says something to whoever is elsewhere; nothing while this window has the keys.
    func notify(_ title: String, _ text: String) {
        if window?.isKeyWindow == true, NSApp.isActive { return }
        let content = UNMutableNotificationContent()
        (content.title, content.body, content.sound) = (title, text, .default)
        if let id = model.page.doc?.id { content.userInfo = ["document": id] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        Task {
            let center = UNUserNotificationCenter.current()
            guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return }
            try? await center.add(request)
        }
    }
}
