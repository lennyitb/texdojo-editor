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
        Task {
            let shots = env["TEXDOJO_GATE_OUT"].flatMap { $0.isEmpty ? nil : $0 }
            do {
                if env["TEXDOJO_GATE_LOOK"] == "scroll" {
                    try await scroll(window, document)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "build" {
                    try await build(window, document, shots: shots)
                    finish(true)
                } else if env["TEXDOJO_GATE_LOOK"] == "1" {
                    try await look(window, document, shots: shots)
                    finish(true)
                } else {
                    try await run(window, app, document, shots: shots) // ends in willTerminate
                }
            } catch {
                print("FAIL \(error)")
                finish(false)
            }
        }
        return true
    }

    private static func finish(_ ok: Bool) -> Never {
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
        w.showDocuments()
        try await Task.sleep(for: .seconds(2))
        guard let sheet = w.window?.attachedSheet, !model.page.tabs.contains(where: \.dirty) else { throw Failure(description: "no documents sheet") }
        w.window?.endSheet(sheet)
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
    private static func key(_ w: DocumentWindow, _ s: String, _ flags: NSEvent.ModifierFlags) {
        guard let window = w.window else { return }
        let (code, shifted) = s == "\r" ? (36, false) : keyCodes[s] ?? (0, false)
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
    private static func snapshot(_ w: DocumentWindow, to path: String) async throws {
        try await Task.sleep(for: .milliseconds(400))
        guard let frame = w.window?.contentView?.superview, let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { return }
        let web = w.bridge.webView
        let page = try await web.takeSnapshot(configuration: nil)
        frame.cacheDisplay(in: frame.bounds, to: rep)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        page.draw(in: web.convert(web.bounds, to: frame))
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
