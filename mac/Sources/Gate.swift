// The stage 1 gate, in debug builds only: drives the real window with real key events.
//   mac/gate.sh <document>
// It opens the document, types a marker line with vim, saves with :w, checks the keys that
// belong to the menus, then undoes the marker and saves again, so the text ends as it was.

#if DEBUG
import AppKit
import Carbon
import WebKit

@MainActor enum Gate {
    static func runIfAsked(_ app: AppDelegate) -> Bool {
        let env = ProcessInfo.processInfo.environment
        guard let document = env["TEXDOJO_GATE"], !document.isEmpty else { return false }
        let window = app.openWindow()
        Task {
            var ok = false
            do {
                try await run(window, app, document, shots: env["TEXDOJO_GATE_OUT"])
                ok = true
            } catch { print("FAIL \(error)") }
            print(ok ? "GATE PASSED" : "GATE FAILED")
            fflush(stdout)
            exit(ok ? 0 : 1)
        }
        return true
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
        try await serverHas(document, model.page.current!, containing: marker, true)
        pass("a fresh download from the server has the marker")
        if let shots { try await snapshot(w, to: shots + "/saved.png") }

        type(w, "u")
        try await until("u takes the marker out") { try await text(w) == original }
        command(w, "s")
        try await until("⌘S saves", 30) { model.page.commit != saved && !model.page.tabs.contains(where: \.dirty) && !model.page.saving }
        try await serverHas(document, model.page.current!, containing: marker, false)
        pass("undone and saved with ⌘S as \(model.page.commit); the text is as it was")
    }

    private static func pass(_ what: String) { print("ok   \(what)") }

    private static func text(_ w: DocumentWindow) async throws -> String {
        let lines = try await w.bridge.webView.callAsyncJavaScript("return texdojo._text()", arguments: [:], in: nil, contentWorld: .page)
        return lines as? String ?? ""
    }

    private static func serverHas(_ document: String, _ path: String, containing marker: String, _ expected: Bool) async throws {
        guard let login = Login.find() else { throw Failure(description: "no login") }
        let (_, entries) = try await API(login).archive(document)
        let text = entries.first { $0.path == path }.map { String(decoding: $0.data, as: UTF8.self) } ?? ""
        guard text.contains(marker) == expected else { throw Failure(description: "the server's \(path) \(expected ? "lacks" : "still has") the marker") }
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
