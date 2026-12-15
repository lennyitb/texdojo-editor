// The stage 1 gate, in debug builds only: drives the real window with real key events.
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
                if env["TEXDOJO_GATE_LOOK"] == "1" {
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
        w.openDocument(document)
        try await until("the document opens", 30) { model.page.doc != nil && model.page.current != nil }
        let first = model.page.current!
        pass("opened \(model.page.doc!.slug): \(model.page.files.count) text files")
        if let other = model.page.files.first(where: { $0 != first }) {
            w.bridge.emit("open-file", ["path": other])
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

    private nonisolated static func pass(_ what: String) { print("ok   \(what)") }

    private static func text(_ w: DocumentWindow) async throws -> String {
        let lines = try await w.bridge.webView.callAsyncJavaScript("return texdojo._text()", arguments: [:], in: nil, contentWorld: .page)
        return lines as? String ?? ""
    }

    private nonisolated static func serverText(_ document: String, _ path: String) async throws -> String {
        guard let login = Login.find() else { throw Failure(description: "no login") }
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
        NSGraphicsContext.restoreGraphicsState()
        try rep.representation(using: .png, properties: [:])?.write(to: URL(filePath: path))
        print("     screenshot \(path)")
    }
}
#endif
