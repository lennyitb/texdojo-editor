// The app: its windows (one per document), the menu bar, the theme and quitting.

import AppKit

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private let updates = Updates()
    private(set) var windows: [DocumentWindow] = []
    /// The document window used last, for menu commands while another window is in front.
    private weak var lastUsed: DocumentWindow?

    var front: DocumentWindow? {
        windows.first { $0.window?.isKeyWindow == true } ?? lastUsed ?? windows.last
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        applyTheme()
        NSApp.mainMenu = MenuBuilder.build(.shared, appName: "TeX dojo")
        NSApp.activate()
        #if DEBUG
        if Gate.runIfAsked(self) { return }
        if ProcessInfo.processInfo.environment["TEXDOJO_FEED"] != nil {
            updates.start()
            return updates.runGate()
        }
        #endif
        updates.start()
        openWindow().showDocuments()
    }

    @discardableResult func openWindow() -> DocumentWindow {
        let w = DocumentWindow(app: self)
        if let from = front?.window { w.window?.setFrameOrigin(NSPoint(x: from.frame.minX + 24, y: from.frame.minY - 24)) } else { w.window?.center() }
        windows.append(w)
        w.showWindow(nil)
        return w
    }

    func used(_ w: DocumentWindow) { lastUsed = w }
    func closed(_ w: DocumentWindow) { windows.removeAll { $0 === w } }
    func holder(of document: String) -> DocumentWindow? { windows.first { $0.documentID == document } }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if windows.isEmpty { openWindow().showDocuments() }
        return true
    }

    func applicationDidBecomeActive(_ note: Notification) {
        for w in windows { w.sendClipboard() }
    }

    // ------------------------------------------------------------------ menu

    @objc func newWindow(_ sender: Any?) { openWindow().showDocuments() }

    @objc func checkForUpdates(_ sender: Any?) { updates.check() }
    @objc func showSignIn(_ sender: Any?) { (front ?? openWindow()).showSignIn() }

    @objc func runMenuCommand(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        if front == nil { openWindow() }
        front?.run(id)
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(checkForUpdates(_:)) { return updates.canCheck }
        guard item.action == #selector(runMenuCommand(_:)) else { return true }
        guard let id = item.representedObject as? String else { return false }
        guard let front else { return id == "documents" || id == "home" || id == "theme" }
        return front.canRun(id)
    }

    // ------------------------------------------------------------------ theme

    func applyTheme() {
        switch UserDefaults.standard.string(forKey: "theme") {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    /// `:Theme light`, `:Theme dark`, `:Theme system`, or the other one of light and dark.
    func setTheme(_ name: String) {
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        UserDefaults.standard.set(["light", "dark", "system"].contains(name) ? name : dark ? "light" : "dark", forKey: "theme")
        applyTheme()
    }

    // ------------------------------------------------------------------ quitting

    /// ⌘Q saves every window, then quits, in one press. Only a failed save asks anything.
    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        if windows.allSatisfy({ !$0.mayHaveEdits }) { return .terminateNow }
        Task {
            for w in windows where !(await w.saveBeforeClosing(verb: "Quit")) {
                app.reply(toApplicationShouldTerminate: false)
                return
            }
            app.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    #if DEBUG
    func applicationWillTerminate(_ note: Notification) { Gate.willTerminate() }
    #endif
}
