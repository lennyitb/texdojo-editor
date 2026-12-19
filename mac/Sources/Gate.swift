// The gates, in debug builds only: drives the real window with real key events.
//   mac/gate.sh <document>
// It opens the document, types a marker line with vim, saves with :w, checks the keys that
// belong to the menus, then undoes everything and quits with ⌘Q, which must save the undo, so
// the text ends as it was.  mac/gate.sh --look <document> only opens it and switches tabs.

#if DEBUG
import AppKit
import Carbon
import Synchronization
import WebKit

@MainActor enum Gate {
    static func runIfAsked(_ app: AppDelegate) -> Bool {
        let env = ProcessInfo.processInfo.environment
        guard let document = env["TEXDOJO_GATE"], !document.isEmpty else { return false }
        let window = app.openWindow()
        _ = lastDocument
        Task {
            let shots = env["TEXDOJO_GATE_OUT"].flatMap { $0.isEmpty ? nil : $0 }
            do {
                if env["TEXDOJO_GATE_LOOK"] == "scroll" {
                    try await scroll(window, document)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "build" {
                    try await build(window, document, shots: shots)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "parity" {
                    try await parity(window, document, shots: shots)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "chat" {
                    try await chat(window, document, shots: shots)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "1" {
                    try await look(window, document, shots: shots)
                    finish(true)
                } else {
                    try await run(window, app, document, shots: shots) // ends in willTerminate
                }
            } catch {
                print("FAIL \(error)\n     it says: \(window.model.message) | \(window.model.page.unsaved)")
                finish(false)
            }
        }
        return true
    }

    /// What the home screen offers to resume is the user's own.
    private static let lastDocument = Prefs.lastDocument

    private static func finish(_ ok: Bool) -> Never {
        Prefs.lastDocument = lastDocument
        UserDefaults.standard.synchronize()
        print(ok ? "GATE PASSED" : "GATE FAILED")
        fflush(stdout)
        exit(ok ? 0 : 1)
    }

    /// Set once ⌘Q is pressed: the document, its file and the text the server must have now.
    private static var expected: (document: String, path: String, text: String)?

    /// The app is about to go: whatever ⌘Q saved is on the server by now.
    static func willTerminate() {
        guard let expected else { return }
        let done = DispatchSemaphore(value: 0)
        let problem = Mutex<String?>("the server did not answer")
        Task.detached {
            let found: String?
            do { found = try await serverText(expected.document, expected.path) == expected.text ? nil : "⌘Q quit without saving" } catch { found = error.localizedDescription }
            problem.withLock { $0 = found }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 20)
        let result = problem.withLock { $0 }
        if let result { print("FAIL \(result)") } else { pass("⌘Q saved the last edits, then quit; the text is as it was") }
        finish(result == nil)
    }

    struct Failure: Error, CustomStringConvertible { var description: String }

    private static func run(_ w: DocumentWindow, _ app: AppDelegate, _ document: String, shots: String?) async throws {
        let model = w.model
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil }
        pass("opened \(model.page.doc!.slug) at \(model.page.commit.prefix(7)): \(model.page.files.count) text files")
        let start = model.page.commit
        let original = try await text(w)

        try await until("the app is in front") { NSApp.isActive && w.window?.isKeyWindow == true }
        let marker = "% native gate \(UUID().uuidString.prefix(8))"
        type(w, "Go\(marker)")
        try await until("typing reaches the editor") { model.page.mode == "INSERT" && model.page.tabs.contains(where: \.dirty) }
        try await until("the marker is in the text") { try await text(w).hasSuffix("\n" + marker) }
        pass("vim typed the marker; the tab shows it as edited")
        if let shots { try await snapshot(w, to: shots + "/editing.png") }

        // ⌘N is a menu key: it must leave insert mode, not open a window
        command(w, "n")
        try await until("⌘N gives normal mode") { model.page.mode == "NORMAL" }
        guard app.windows.count == 1 else { throw Failure(description: "⌘N opened a window") }
        pass("⌘N is normal mode")

        w.window?.makeFirstResponder(nil)
        command(w, "e")
        try await until("⌘E focuses the web view") { w.window?.firstResponder === w.bridge.webView }
        let line = model.page.line
        type(w, "k")
        try await until("keys work after ⌘E") { model.page.line == line - 1 }
        pass("⌘E focuses the editor and its caret takes keys")

        type(w, ":w\r")
        try await until(":w saves", 30) { model.page.commit != start && !model.page.tabs.contains(where: \.dirty) && !model.page.saving }
        let saved = model.page.commit
        pass(":w saved \(saved)")
        guard try await serverText(document, model.page.current!).contains(marker) else { throw Failure(description: "the server lacks the marker") }
        pass("a fresh download from the server has the marker")
        if let shots { try await snapshot(w, to: shots + "/saved.png") }

        type(w, "jx") // from the empty line to the marker, and a character off it
        command(w, "s")
        try await until("⌘S saves", 30) { model.page.commit != saved && !model.page.tabs.contains(where: \.dirty) && !model.page.saving }
        pass("⌘S saved \(model.page.commit)")

        type(w, "uu")
        try await until("u takes both edits out") { try await text(w) == original && model.page.tabs.contains(where: \.dirty) }
        expected = (document, model.page.current!, original)
        command(w, "q")
        try await Task.sleep(for: .seconds(40))
        throw Failure(description: "⌘Q did not quit: \(model.message)")
    }

    /// Opens a document and its other files, and changes nothing.
    private static func look(_ w: DocumentWindow, _ document: String, shots: String?) async throws {
        let model = w.model
        w.showHome(.all)
        try await Task.sleep(for: .seconds(2))
        guard w.showsHome, !w.home.docs.isEmpty else { throw Failure(description: "no documents on the home screen") }
        w.showSignIn()
        try await Task.sleep(for: .seconds(1))
        if let login = w.window?.attachedSheet, let view = login.contentView {
            if let shots, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
                view.cacheDisplay(in: view.bounds, to: rep)
                try rep.representation(using: .png, properties: [:])?.write(to: URL(filePath: shots + "/login.png"))
            }
            w.window?.endSheet(login)
        } else { throw Failure(description: "no login sheet") }
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil }
        let first = model.page.current!
        pass("opened \(model.page.doc!.slug): \(model.page.files.count) text files")
        if let other = model.page.files.first(where: { $0 != first }) {
            w.bridge.send("open-file", ["path": other])
            try await until("a second tab") { model.page.tabs.count == 2 && model.page.current == other }
            try await until("the app is in front") { NSApp.isActive && w.window?.isKeyWindow == true }
            w.focusEditor()
            type(w, "gt")
            try await until("gt changes tabs") { model.page.current == first }
            pass("two tabs, \(first) and \(other); gt switches")
            if let shots { try await snapshot(w, to: shots + "/tabs.png") }
            command(w, "w")
            try await until("⌘W closes a tab") { model.page.tabs.map(\.path) == [other] }
            pass("⌘W closes the tab, not the window")
        }
    }

    /// The stage 2 gate: an edit, ⌘S builds it, the PDF follows, SyncTeX both ways, ␣ keys, a
    /// failing build and its problem, and a change made elsewhere. The text ends as it was.
    private static func build(_ w: DocumentWindow, _ document: String, shots: String?) async throws {
        let model = w.model, pdf = w.preview.pane.webView
        func inPdf(_ js: String) async throws -> Any? { try await pdf.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page) }
        func pages() async throws -> String { try await inPdf("const s = document.querySelector('.pdf-scroll'); s.scrollTop = s.scrollHeight; return [...document.querySelectorAll('.textLayer')].map((l) => l.textContent).join(' ')") as? String ?? "" }
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil }
        let main = model.page.current!
        let original = try await text(w)
        guard original.contains("\\end{document}") else { throw Failure(description: "not a whole document") }
        try await until("the app is in front") { NSApp.isActive && w.window?.isKeyWindow == true }
        w.focusEditor()

        let word = "Gate" + UUID().uuidString.prefix(6).filter(\.isLetter) + "word"
        type(w, "G?end{doc\rO\(word) was typed here.\u{1b}")
        try await until("typing") { try await text(w).contains(word) }
        command(w, "s")
        try await until("⌘S starts a build", 30) { model.build == .running }
        if let shots { try await snapshot(w, to: shots + "/building.png") }
        try await until("the build ends", 180) { model.build != .running }
        guard model.build == .ok else { throw Failure(description: "the build failed: \(model.message)") }
        pass("⌘S saved and built: \(model.message)")
        try await until("the PDF shows the new text", 20) { try await pages().contains(word) }
        pass("the PDF shows the new text")

        func press(_ keys: String) { type(w, keys) }
        func flashed() async throws -> Bool { try await inPdf("return !!document.querySelector('.pdf-overlay > :not(.pdf-click)')") as? Bool == true }
        command(w, "j")
        try await until("⌘J highlights in the PDF") { try await flashed() }
        pass("⌘J highlights the cursor's place in the PDF")
        try await Task.sleep(for: .seconds(3))

        press("gg")
        try await until("gg") { model.page.line == 1 }
        let target = original.components(separatedBy: "\n").count // the line typed above \end{document}
        _ = try await inPdf("""
            const span = [...document.querySelectorAll(".textLayer span")].find((s) => s.textContent.includes("\(word)")), r = span.getBoundingClientRect();
            span.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, clientX: r.left + 12, clientY: r.top + r.height / 2 }));
            """)
        try await until("⌘-click goes to the source") { model.page.line > 1 }
        guard try await text(w).components(separatedBy: "\n")[model.page.line - 1].contains(word) else { throw Failure(description: "⌘-click went to line \(model.page.line), not near \(target)") }
        guard w.window?.firstResponder === w.bridge.webView else { throw Failure(description: "⌘-click left the keys in the PDF") }
        pass("⌘-click in the PDF puts the caret on line \(model.page.line) of the source")

        press(" ")
        guard model.overlay == nil else { throw Failure(description: "the overlay came at once") }
        try await until("␣ shows the overlay", 3) { model.overlay?.pane == "source" }
        if let shots { try await snapshot(w, to: shots + "/overlay.png") }
        press("p")
        try await until("␣p focuses the PDF") { w.window?.firstResponder === pdf && model.overlay == nil }
        press(" ")
        try await until("␣ shows the overlay in the PDF", 3) { model.overlay?.pane == "pdf" }
        press("e")
        try await until("␣e focuses the editor") { w.window?.firstResponder === w.bridge.webView && model.overlay == nil }
        pass("␣ shows the native overlay in both panes; ␣p and ␣e move the keys")
        press(" q")
        try await until("␣q shows the problems") { model.tab == .problems && w.window?.firstResponder !== w.bridge.webView }
        try await Task.sleep(for: .milliseconds(300))
        press(" e")
        try await until("␣e works from a native list") { w.window?.firstResponder === w.bridge.webView }
        model.tab = .pdf
        pass("␣q shows the problems, and ␣e comes back from them")

        // a selection made in the PDF shows in the editor at once, and the keys stay in the PDF
        press(" p")
        try await until("␣p focuses the PDF") { w.window?.firstResponder === pdf && model.overlay == nil }
        _ = try await inPdf("""
            const span = [...document.querySelectorAll(".textLayer span")].find((s) => s.textContent.includes("\(word)")), r = span.getBoundingClientRect();
            const at = { bubbles: true, cancelable: true, detail: 1, button: 0, clientX: r.left + 2, clientY: r.top + r.height / 2 };
            span.dispatchEvent(new MouseEvent("mousedown", at));
            const t = span.firstChild, i = t.textContent.indexOf("\(word)"), range = document.createRange();
            range.setStart(t, i);
            range.setEnd(t, i + \(word.count));
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            span.dispatchEvent(new MouseEvent("mouseup", at));
            """)
        try await until("the PDF selection shows in the editor") { model.page.visual && model.page.selection != nil }
        guard w.window?.firstResponder === pdf else { throw Failure(description: "a selection in the PDF took the keys") }
        let picked = await w.sourceSelection()
        guard picked?.text.contains(word) == true else { throw Failure(description: "the chat would send \(String(describing: picked))") }
        press("\u{1b}")
        try await until("⎋ in the PDF drops it from the editor too") { !model.page.visual && model.page.selection == nil }
        pass("a selection in the PDF is the editor's visual selection at once, the keys staying in the PDF")

        // a pinch as WebKit reports it, and back
        let scale = model.pdf.scale
        _ = try await inPdf("""
            for (const [type, scale] of [["gesturestart", 1], ["gesturechange", 1.25], ["gestureend", 1.25]])
              document.querySelector(".pdf-scroll").dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 200, clientY: 200 }));
            """)
        try await until("a pinch zooms the PDF") { abs(model.pdf.scale / scale - 1.25) < 0.01 }
        w.preview.pane.send("command", ["id": "zoom-fit"])
        try await until("Fit fits it again") { model.pdf.fit && abs(model.pdf.scale - scale) < 0.01 }
        pass("pinch gestures zoom the PDF, and Fit undoes it")

        // an error: the build fails, the problem is listed and leads to its line
        type(w, "G?end{doc\rO\\undefinedgatecommand\u{1b}")
        command(w, "s")
        try await until("the second build starts", 30) { model.build == .running }
        try await until("the second build ends", 180) { model.build != .running }
        try await until("its problem is listed", 20) { model.problems.contains { $0.kind == "error" && $0.line != nil } }
        guard model.build == .failed, model.tab == .problems else { throw Failure(description: "a failed build did not show its problems") }
        let bad = model.problems.first { $0.kind == "error" && $0.line != nil }!
        pass("a failed build opens its problems: \(bad.file ?? "?"):\(bad.line!) \(bad.text)")
        if let shots { try await snapshot(w, to: shots + "/problems.png") }

        // both edits out again: the text as it was, built, through the other client's eyes
        press("uu")
        try await until("u takes both edits out") { try await text(w) == original }
        command(w, "s")
        try await until("the third build starts", 30) { model.build == .running }
        try await until("the third build ends", 180) { model.build != .running }
        guard model.build == .ok, model.tab == .pdf else { throw Failure(description: "the last build did not go back to the PDF: \(model.message)") }
        try await until("the PDF is as it was", 20) { try await !pages().contains(word) }
        guard try await serverText(document, main) == original else { throw Failure(description: "the server's text is not as it was") }
        pass("both edits undone, saved and built; the text is as it was")

        // someone else's edit, through another connection
        guard let login = Login.find()?.login else { throw Failure(description: "no login") }
        let other = Server(API(login)), id = model.page.doc!.id
        _ = try await other.open(id)
        let edited = original + "% from another client\n"
        _ = try await other.save(id, files: [main: edited], deleted: [], message: nil, autosave: false)
        try await until("another client's edit arrives", 15) { try await text(w) == edited }
        _ = try await other.save(id, files: [main: original], deleted: [], message: nil, autosave: false)
        try await until("and goes", 15) { try await text(w) == original }
        pass("edits made by another client arrive on their own")
    }

    /// The stage 3 gate: a whole Claude session with the smallest model. A turn that merges and is
    /// undone, one in manual mode that Keep merges, an interrupt, and the chat read again from
    /// the server. The text ends as it was.
    private static func chat(_ w: DocumentWindow, _ document: String, shots: String?) async throws {
        let model = w.model, chats = w.chats, box = w.chatBox.webView
        func typed() async throws -> String { try await box.callAsyncJavaScript("return texdojo._text()", arguments: [:], in: nil, contentWorld: .page) as? String ?? "" }
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil }
        let main = model.page.current!, id = model.page.doc!.id
        let original = try await text(w)
        try await until("the app is in front") { NSApp.isActive && w.window?.isKeyWindow == true }
        try await until("the chats load", 20) { chats.status != .loading }
        guard chats.status == .ready else { throw Failure(description: "Claude is not ready here: \(chats.status)") }

        // a yank crosses from the editor to the chat box, whose ␣ and Esc keys work
        w.focusEditor()
        try await until("normal mode") { model.page.mode == "NORMAL" }
        w.inspector.isCollapsed = true // a window opens with it as it was left
        type(w, "ggyy c")
        try await until("␣c opens the chat") { !w.inspector.isCollapsed && w.window?.firstResponder === box && model.chatBox.mode == "INSERT" }
        type(w, "\u{1b}p")
        let first = original.components(separatedBy: "\n")[0]
        try await until("the yank pastes in the chat box") { try await typed().contains(first) }
        type(w, "u\u{1b}")
        try await until("Esc goes back to the editor") { w.window?.firstResponder === w.bridge.webView }
        pass("␣c opens the full-height chat, a yank pastes in its box, and Esc goes back")

        await chats.set(model: "claude-haiku-5-5", effort: "low")
        func ask(_ text: String) async throws {
            w.focusChat()
            try await until("the box takes text") { w.window?.firstResponder === box && model.chatBox.mode == "INSERT" }
            type(w, text)
            try await until("the message is typed", 20) { try await typed() == text }
            type(w, "\r")
        }
        let marker = "% chat gate \(UUID().uuidString.prefix(6))"
        w.focusEditor()
        type(w, "ggV")
        try await until("a selection") { model.page.selection != nil }
        if let shots { try await snapshot(w, to: shots + "/chat-selection.png") }
        try await ask("Add the line '\(marker)' right after the line I selected in \(main), with the Edit tool. Change nothing else, and don't build. Then reply in one short sentence that names \\textwidth in backticks.")
        try await until("Claude starts", 60) { chats.current?.items.isEmpty == false }
        let chat = chats.current!
        guard case .user(let said) = chat.items[0].kind, SourceSelection.split(said).selection?.text == first else { throw Failure(description: "the selection did not go along: \(chat.items[0])") }
        try await until("Claude works") { chat.isWorking }
        if let shots { try await snapshot(w, to: shots + "/chat-working.png") }
        try await until("the turn merges", 180) { chat.turns.last?.status == .merged }
        try await until("its edit reaches the editor", 30) { try await text(w).contains(marker) }
        let turn = chat.turns.last!
        try await until("its changes are listed", 20) { chats.diffs[turn.commit] != nil }
        guard let diff = chats.diffs[turn.commit], diff.added >= 1, diff.files.map(\.path) == [main] else { throw Failure(description: "the turn's diff: \(String(describing: chats.diffs[turn.commit]))") }
        pass("a message with the selection: the turn merged (+\(diff.added) −\(diff.removed)) and the editor has it")
        try await until("the turn's build ends", 180) { chat.turns.last?.build != nil && model.build != .running }
        guard chat.turns.last?.build == "ok" else { throw Failure(description: "the turn's build: \(chat.turns.last?.build ?? "none")") }
        try await until("Claude's reply", 60) { !chat.isWorking && chat.items.contains { if case .text = $0.kind { true } else { false } } }
        try await Task.sleep(for: .seconds(2))
        if let shots { try await snapshot(w, to: shots + "/chat-turn.png") }
        await chats.showDiff(turn)
        try await until("the diff sheet") { w.window?.attachedSheet != nil }
        if let shots { try await Task.sleep(for: .milliseconds(500)); try picture(w.window?.attachedSheet?.contentView, to: shots + "/chat-diff.png") }
        w.endSheet()
        await w.preview.show(version: turn.commit, label: "Turn 1")
        try await until("the turn's PDF shows", 20) { model.version?.commit == turn.commit && model.pdf.pages > 0 }
        w.preview.closeVersion()
        pass("the turn built; its diff and its own PDF open")

        try await until("the run ends", 60) { chat.live == nil }
        await chats.undo(turn, in: chat)
        try await until("Undo Turn takes it out", 30) { try await text(w) == original }
        pass("Undo Turn puts the text back")

        // manual: the turn waits until Keep
        await chats.toggleAccept()
        guard !chat.options.auto else { throw Failure(description: "the chat is not manual: \(model.message)") }
        try await ask("Add the line '\(marker) two' as line 2 of \(main) with the Edit tool. Change nothing else, don't build, and reply 'done'.")
        try await until("the second turn", 180) { chat.turns.count == 2 && !chat.isWorking && chat.live == nil }
        guard chat.turns[1].status == .branch, try await serverText(document, main) == original else { throw Failure(description: "a manual turn did not wait: \(chat.turns[1].status)") }
        if let shots { try await snapshot(w, to: shots + "/chat-manual.png") }
        await chats.keep(chat.turns[1], in: chat)
        try await until("Keep merges it", 30) { try await text(w).contains(marker + " two") && chat.turns[1].status == .merged }
        guard !chat.options.auto, try await Server.shared.run(chat.last!.id).accept == "manual" else { throw Failure(description: "Keep left manual mode") }
        await chats.undo(chat.turns[1], in: chat)
        try await until("and Undo Turn takes it out", 30) { try await text(w) == original }
        pass("manual mode: the turn waited on its branch, Keep merged it, and the chat stayed manual")

        try await ask("Count slowly from 1 to 400 in words, one per line, without any tool.")
        try await until("Claude works on it", 90) { chat.live?.status == "running" && chat.busy }
        try await Task.sleep(for: .seconds(3))
        command(w, ".")
        try await until("⌘. interrupts", 60) { !chat.isWorking && chat.items.contains { if case .note("Interrupted", _, _) = $0.kind { true } else { false } } }
        pass("⌘. interrupts Claude")
        try await until("that run ends", 60) { chat.live == nil }

        // the chat as the server has it
        let before = chat.items, title = chat.title
        chats.show(nil)
        chats.show(id)
        try await until("the chats load again", 20) { chats.chats.contains { $0.id == chat.id } }
        let again = chats.chats.first { $0.id == chat.id }!
        chats.open(again)
        try await until("the transcript is read again", 30) { again.items.count >= before.count }
        for (a, b) in zip(before, again.items) where a.kind != b.kind { print("     was \(a.kind)\n     now \(b.kind)") }
        guard again.items.map(\.kind) == before.map(\.kind), again !== chat else { throw Failure(description: "the transcript read again differs") }
        pass("the chat “\(title)” reads the same again: \(before.count) entries over \(again.runs.count) runs")
        run(w, "chats")
        try await Task.sleep(for: .seconds(1))
        w.focusChat()
        run(w, "claude")
        try await until("␣c closes the chat") { w.inspector.isCollapsed }
        guard try await serverText(document, main) == original else { throw Failure(description: "the server's text is not as it was") }
        pass("the text is as it was")
    }

    /// The stage 4 gate: the rest of the app on a scratch document, whose text, comments, boards
    /// and files end as they were. The home screen and a class (if there is one) are only read.
    private static func parity(_ w: DocumentWindow, _ document: String, shots: String?) async throws {
        let model = w.model, home = w.home
        func shot(_ name: String) async throws { if let shots { try await snapshot(w, to: "\(shots)/\(name).png") } }
        let missing = Set(Layout.shared.palette.map(\.id)).subtracting(DocumentWindow.all)
        guard missing.isEmpty else { throw Failure(description: "commands without code: \(missing.sorted())") }
        pass("all \(Layout.shared.palette.count) commands have code")

        // home
        w.showHome(.welcome)
        try await until("the app is in front") { NSApp.isActive && w.window?.isKeyWindow == true }
        try await until("the home screen loads", 30) { home.isLoaded && !home.docs.isEmpty }
        try await Task.sleep(for: .seconds(3))
        try await shot("home")
        type(w, "j")
        try await until("j picks a recent document") { home.selection == home.recent.first?.id }
        type(w, "a")
        try await until("a lists all documents") { home.place == .all }
        try await until("one is picked") { home.selection != nil }
        let was = home.selection
        type(w, "j")
        try await until("j moves down the list") { home.selection != was || home.docs.count == 1 }
        try await Task.sleep(for: .seconds(2))
        try await shot("documents")
        type(w, "\u{1b}")
        try await until("Esc goes back") { home.place == .welcome }
        type(w, "c")
        try await until("c shows the classes") { home.place == .classes }
        try await Task.sleep(for: .seconds(3))
        try await shot("classes")
        type(w, "\u{1b}n")
        try await until("n opens the new document form") { w.window?.attachedSheet != nil }
        try await Task.sleep(for: .milliseconds(600))
        if let shots { try picture(w.window?.attachedSheet?.contentView, to: shots + "/new.png") }
        w.endSheet()
        pass("the home screen lists \(home.docs.count) documents and \(home.classes.count) classes, and its keys work")

        // a document, and autosave
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil && !w.showsHome }
        let id = model.page.doc!.id, main = model.page.current!, original = try await text(w), start = model.page.commit
        try await until("the editor has the keys") { w.window?.firstResponder === w.bridge.webView }
        let word = "% parity \(UUID().uuidString.prefix(6))"
        type(w, "Go\(word)\u{1b}")
        try await until("typing") { try await text(w).contains(word) }
        try await until("autosave sends it", 15) { model.page.commit != start && !model.page.dirty }
        guard try await serverText(document, main).contains(word) else { throw Failure(description: "autosave did not reach the server") }
        pass("autosave sent the edit on its own")

        // comments
        type(w, "gg m")
        try await until("␣m asks for a comment") { model.side == .comments && !w.inspector.isCollapsed && model.compose != nil }
        try await Task.sleep(for: .milliseconds(500))
        type(w, "A gate comment")
        try await Task.sleep(for: .milliseconds(300))
        try await shot("comment")
        command(w, "\r")
        try await until("⌘⏎ adds it") { model.threads.contains { $0.messages.first?.text == "A gate comment" } }
        let thread = model.threads.first { $0.messages.first?.text == "A gate comment" }!
        w.bridge.send("comment", ["action": "reply", "id": thread.id, "text": "and a reply"])
        w.bridge.send("comment", ["action": "resolve", "id": thread.id])
        try await until("a reply, and resolved") { model.threads.first { $0.id == thread.id }.map { $0.messages.count == 2 && $0.status != "open" } ?? false }
        try await until("comments are saved", 15) { !model.page.dirty || model.message.contains("too old to keep comments") }
        if model.page.dirty { print("     this server refuses comments, so they were not saved") } else {
            guard try await serverText(document, ".texdojo/comments.json").contains("and a reply") else { throw Failure(description: "the comments are not on the server") }
        }
        w.bridge.send("comment", ["action": "delete", "id": thread.id])
        try await until("and deleted") { !model.threads.contains { $0.id == thread.id } }
        pass("a comment is added, answered, resolved and deleted")

        // the palette
        func panel() -> NSWindow? { w.window?.childWindows?.first { $0.isVisible && $0.title == "Palette" } }
        func into(_ text: String) { if let p = panel() { for c in text { key(p, String(c), []) } } }
        w.focusEditor()
        command(w, "p")
        try await until("⌘P opens the palette") { panel()?.isKeyWindow == true }
        try await Task.sleep(for: .milliseconds(400))
        if let shots { try save(photograph(panel()), to: shots + "/palette-files.png") }
        into(">outl")
        try await until("> finds commands") { w.palette.rows.first.map { if case .command = $0.pick { true } else { false } } ?? false }
        into("\u{1b}")
        try await until("Esc closes it") { panel() == nil && w.window?.isKeyWindow == true }
        w.run("palette-commands")
        try await until("commands") { w.palette.rows.count > 40 }
        try await Task.sleep(for: .milliseconds(400))
        if let shots { try save(photograph(panel()), to: shots + "/palette-commands.png") }
        w.palette.query = "/\(word.suffix(6))"
        try await until("/ finds text in the files") { w.palette.rows.contains { if case .line(let h) = $0.pick { h.file == main } else { false } } }
        w.palette.choose(keepOpen: false)
        try await until("and goes there") { panel() == nil && model.page.line > 1 }
        w.focusEditor()
        type(w, ":Ex")
        try await until("vim's line shows in the panel") { model.page.ex?.text == "Ex" && panel() != nil && panel()?.isKeyWindow == false }
        try await Task.sleep(for: .milliseconds(400))
        if let shots { try save(photograph(panel()), to: shots + "/palette-ex.png") }
        type(w, "\u{1b}")
        try await until("and goes with it") { model.page.ex == nil && panel() == nil }
        pass("the palette finds files, commands and text, and shows vim's command line")

        // the sidebar
        w.run("outline", "outline")
        try await until("the outline has the keys") { w.sidebarHasKeys && !w.sidebarItem.isCollapsed }
        type(w, "\t")
        try await until("Tab shows the files") { w.sidebar.tab == .files && w.sidebar.rows.first?.id == model.page.doc?.main }
        try await Task.sleep(for: .milliseconds(500))
        try await shot("files")
        type(w, "\t")
        try await until("and the outline again") { w.sidebar.tab == .outline }
        type(w, "jj")
        try await Task.sleep(for: .milliseconds(500))
        try await shot("outline")
        type(w, "\u{1b}")
        try await until("Esc goes to the editor") { w.window?.firstResponder === w.bridge.webView }
        pass("the sidebar lists \(model.outline.count) outline entries and \(w.sidebar.rows.count) rows, with vim's keys")

        // history
        w.run("history")
        try await until("the history loads", 20) { model.tab == .history && !w.history.rows.isEmpty }
        try await Task.sleep(for: .milliseconds(500))
        try await shot("history")
        let newest = w.history.rows.lazy.compactMap { if case .commit(let v) = $0 { v } else { nil } }.first!
        w.showChanges(newest)
        try await until("a version's changes", 20) { w.window?.attachedSheet != nil }
        w.endSheet()
        w.show(.history)
        pass("the history lists \(w.history.rows.count) versions and opens one's changes")

        // files in, a folder attached, files out
        let folder = FileManager.default.temporaryDirectory.appending(path: "gate-\(UUID().uuidString.prefix(6).lowercased())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("1,2\n".utf8).write(to: folder.appending(path: "gate.csv"))
        guard w.dropped([folder.appending(path: "gate.csv")], attach: false, onChat: false) else { throw Failure(description: "the window refused a file") }
        try await until("a dropped file joins the document", 20) { (model.page.files + model.binary).contains { $0.hasSuffix("gate.csv") } }
        let added = (model.page.files + model.binary).first { $0.hasSuffix("gate.csv") }!
        guard w.dropped([folder], attach: true, onChat: false) else { throw Failure(description: "the window refused a folder") }
        try await until("⌥-drop attaches a folder", 20) { !w.volumes.list.isEmpty }
        try Data("3,4\n".utf8).write(to: folder.appending(path: "more.csv"))
        try await until("the folder's top shows its new file", 20) { await w.volumes.load(); return w.volumes.list.first?.paths?.contains("more.csv") == true }
        w.eject(w.volumes.list[0].name)
        try await until("eject", 20) { w.volumes.list.isEmpty }
        try FileManager.default.removeItem(at: folder)
        let zip = try Zip.write(try await Server.shared.source(id, unsaved: await w.bridge.unsavedTexts()))
        guard zip.prefix(2) == Data("PK".utf8), zip.count > 200 else { throw Failure(description: "the zip is not one") }
        pass("files drop in, a folder attaches, follows its changes and ejects, and the source zips (\(zip.count) bytes)")

        // a snippet board
        w.focusEditor()
        type(w, "G?end{doc\rO\\begin{figure}\r$a=b$\r\\caption{Gate}\r\\end{figure}\u{1b}kk")
        try await until("a figure") { try await text(w).contains("\\end{figure}") && model.page.mode == "NORMAL" }
        w.run("snippet-this", "gate")
        try await until("a snippet board opens", 20) { model.board != nil }
        try await until("it builds", 90) { w.model.pdf.pages > 0 && model.build != .running && model.hasPDF }
        try await Task.sleep(for: .seconds(6))
        try await shot("board")
        let board = model.board!
        w.run("board-back")
        try await until("and leads back", 20) { model.board == nil }
        pass("a snippet goes on the board “\(board)” and builds there")

        // settings and menus that open something
        w.run("settings")
        try await until("settings open") { NSApp.windows.contains { $0.isVisible && $0 !== w.window && $0.canBecomeKey && $0.title != "Palette" } }
        let settings = NSApp.windows.first { $0.isVisible && $0 !== w.window && $0.canBecomeKey && $0.title != "Palette" }
        try await Task.sleep(for: .milliseconds(600))
        if let shots { try save(photograph(settings), to: shots + "/settings.png") }
        settings?.close()
        w.window?.makeKeyAndOrderFront(nil)
        pass("the Settings window opens")

        // everything as it was
        w.openFile(main)
        try await until("the main file") { model.page.current == main && model.page.mode == "NORMAL" }
        let now = try await Server.shared.source(id, unsaved: [:])
        let extra = now.map(\.path).filter { $0.hasPrefix(".snippets/") } + [added]
        _ = try await Server.shared.save(id, files: [main: original], deleted: extra, message: "Gate: as it was", autosave: false)
        try await until("the text is as it was", 20) { try await text(w) == original && !model.page.dirty }
        pass("the text is as it was")

        // a class, read only
        if let c = home.classes.first {
            w.openDocument(c.document_id)
            try await until("a class opens", 30) { model.page.doc?.kind == "class" }
            w.run("specimen")
            try await until("its specimen shows", 60) { model.tab == .specimen && w.preview.workshop.info != nil }
            try await Task.sleep(for: .seconds(5))
            try await shot("class")
            w.run("compare")
            try await Task.sleep(for: .seconds(5))
            if let shots, let sheet = w.window?.attachedSheet { try save(photograph(sheet), to: shots + "/compare.png") }
            w.endSheet()
            pass("the class \(c.name) shows its specimens")
        }
    }

    private static func save(_ image: CGImage?, to path: String) throws {
        guard let image else { return print("     no picture for \(path)") }
        try NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(filePath: path))
        print("     screenshot \(path)")
    }

    private static func run(_ w: DocumentWindow, _ id: String) { w.run(id) }

    private static func picture(_ view: NSView?, to path: String) throws {
        guard let view, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        try rep.representation(using: .png, properties: [:])?.write(to: URL(filePath: path))
        print("     screenshot \(path)")
    }

    /// How smoothly a document's PDF scrolls while its pages are drawn: end to end and back at
    /// 40 px a frame, right after it loads. Changes nothing.
    private static func scroll(_ w: DocumentWindow, _ document: String) async throws {
        w.window?.setContentSize(NSSize(width: 1600, height: 900))
        w.window?.center()
        w.split.autosaveName = nil // the user's own divider stays where it was
        w.split.setPosition(1600 - 1140, ofDividerAt: 0)
        w.openDocument(document)
        try await until("the PDF loads", 60) { w.model.pdf.pages > 0 }
        let found = try await w.preview.pane.webView.callAsyncJavaScript("""
            const el = document.querySelector(".pdf-scroll"), frame = () => new Promise(requestAnimationFrame);
            let last = await frame(), at = [];
            const step = 1000 / 60, gaps = [];
            for (const dir of [1, -1]) {
              for (let y = -1; y !== el.scrollTop; ) {
                y = el.scrollTop; el.scrollTop += 40 * dir;
                const now = await frame(); gaps.push(now - last);
                if (now - last > 1.5 * step) at.push(Math.round(now - last));
                last = now;
              }
            }
            return `${gaps.length} frames, ${at.length} late, longest ${Math.round(Math.max(...gaps))} ms, ${el.clientWidth} px wide at ${devicePixelRatio}x: ${at.join(" ")}`;
            """, arguments: [:], in: nil, contentWorld: .page)
        pass("\(w.model.pdf.pages) pages: \(found ?? "nothing")")
    }

    private nonisolated static func pass(_ what: String) { print("ok   \(what)") }

    private static func text(_ w: DocumentWindow) async throws -> String {
        let lines = try await w.bridge.webView.callAsyncJavaScript("return texdojo._text()", arguments: [:], in: nil, contentWorld: .page)
        return lines as? String ?? ""
    }

    private nonisolated static func serverText(_ document: String, _ path: String) async throws -> String {
        guard let login = Login.find()?.login else { throw Failure(description: "no login") }
        let (_, entries) = try await API(login).archive(document)
        return entries.first { $0.path == path }.map { String(decoding: $0.data, as: UTF8.self) } ?? ""
    }

    private static func until(_ what: String, _ seconds: Double = 5, _ done: () async throws -> Bool) async throws {
        let end = Date.now.addingTimeInterval(seconds)
        while Date.now < end {
            if try await done() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw Failure(description: "timed out: \(what)")
    }

    /// Keys as if typed: the first responder, then the menus.
    private static func type(_ w: DocumentWindow, _ text: String) {
        for c in text { key(w, String(c), []) }
    }
    private static func command(_ w: DocumentWindow, _ key: String) { self.key(w, key, .command) }

    /// Posted to the event queue, where a keyboard's events come from: WebKit hands a key the page
    /// did not take back to the menu only for the event the app is handling.
    private static func key(_ w: DocumentWindow, _ s: String, _ flags: NSEvent.ModifierFlags) { if let window = w.window { key(window, s, flags) } }
    private static func key(_ window: NSWindow, _ s: String, _ flags: NSEvent.ModifierFlags) {
        let (code, shifted) = ["\r": (UInt16(36), false), "\t": (48, false), "\u{1b}": (53, false)][s] ?? keyCodes[s] ?? (0, false)
        for kind in [NSEvent.EventType.keyDown, .keyUp] {
            if let e = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: shifted ? flags.union(.shift) : flags, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, characters: s, charactersIgnoringModifiers: s, isARepeat: false, keyCode: code) { NSApp.postEvent(e, atStart: false) }
        }
    }

    /// Where each character sits on the keyboard layout in use (Dvorak and QWERTY differ).
    private static let keyCodes: [String: (code: UInt16, shift: Bool)] = {
        var out: [String: (code: UInt16, shift: Bool)] = [:]
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return out }
        let layout = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        layout.withUnsafeBytes { bytes in
            for shift in [true, false] {
                for code in UInt16(0)...50 {
                    var dead: UInt32 = 0, count = 0, chars = [UniChar](repeating: 0, count: 4)
                    UCKeyTranslate(bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress!, code, UInt16(kUCKeyActionDown), shift ? 2 : 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &count, &chars)
                    if count == 1 { out[String(utf16CodeUnits: chars, count: 1)] = (code, shift) }
                }
            }
        }
        return out
    }()

    /// The window's own drawing with the web view's on top. Not a screen capture, which would
    /// ask for the Screen Recording permission; glass and shadows look flatter than on screen.
    /// The window as the window server has it, glass and all. An app may take its own windows
    /// without the Screen Recording permission; the call is gone from the SDK, not the system.
    private static func photograph(_ window: NSWindow?) -> CGImage? {
        typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        guard let window, let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return nil }
        // only this window (1 << 3), without its shadow (1 << 0)
        return unsafeBitCast(symbol, to: Take.self)(.null, 1 << 3, UInt32(window.windowNumber), 1)?.takeRetainedValue()
    }

    private static func snapshot(_ w: DocumentWindow, to path: String) async throws {
        try await Task.sleep(for: .milliseconds(400))
        if let image = photograph(w.window), image.width > 100 {
            try NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(filePath: path))
            return print("     screenshot \(path)")
        }
        guard let frame = w.window?.contentView?.superview, let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { return }
        var pages: [(WKWebView, NSImage)] = []
        for web in [w.bridge.webView, w.preview.pane.webView, w.chatBox.webView] where web.window != nil && !web.isHiddenOrHasHiddenAncestor && web.bounds.width > 1 && web.visibleRect.width > 1 {
            pages.append((web, try await web.takeSnapshot(configuration: nil)))
        }
        frame.cacheDisplay(in: frame.bounds, to: rep)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        for (web, page) in pages where web !== w.preview.pane.webView || w.model.tab == .pdf && w.model.hasPDF { page.draw(in: web.convert(web.bounds, to: frame)) }
        if let over = w.overlayView, w.model.overlay != nil, let top = over.bitmapImageRepForCachingDisplay(in: over.bounds) {
            over.cacheDisplay(in: over.bounds, to: top)
            NSColor.windowBackgroundColor.setFill() // the blur behind it is the window server's
            over.convert(over.bounds, to: frame).insetBy(dx: 12, dy: 12).fill()
            top.draw(in: over.convert(over.bounds, to: frame), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        NSGraphicsContext.restoreGraphicsState()
        try rep.representation(using: .png, properties: [:])?.write(to: URL(filePath: path))
        print("     screenshot \(path)")
    }
}
#endif
