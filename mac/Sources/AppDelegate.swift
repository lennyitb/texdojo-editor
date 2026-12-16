// The app: its windows (one per document), the menu bar, the theme and quitting.

import AppKit
import CoreText
import SwiftUI
import UserNotifications

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation, UNUserNotificationCenterDelegate {
    let updates = Updates()
    private(set) var windows: [DocumentWindow] = []
    /// The document window used last, for menu commands while another window is in front.
    private weak var lastUsed: DocumentWindow?

    var front: DocumentWindow? {
        windows.first { $0.window?.isKeyWindow == true } ?? lastUsed ?? windows.last
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        Prefs.register()
        applyTheme()
        // the welcome title's face, from the web app (scripts/build-mac.mjs puts it there)
        if let font = Bundle.main.url(forResource: "Rosarivo-Regular", withExtension: "ttf", subdirectory: "Web/fonts") { CTFontManagerRegisterFontsForURL(font as CFURL, .process, nil) }
        let scene = NSHostingSceneRepresentation { Settings { SettingsView { [weak self] in self?.showSignIn(nil) } } }
        NSApp.addSceneRepresentation(scene)
        settings = scene
        NotificationCenter.default.addObserver(self, selector: #selector(prefsChanged), name: UserDefaults.didChangeNotification, object: nil)
        UNUserNotificationCenter.current().delegate = self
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
        openWindow().start()
    }

    private var settings: NSHostingSceneRepresentation<Settings<SettingsView>>?
    func showSettings() { settings?.environment.openSettings() }

    private var sentPrefs: NSDictionary = [:]
    /// The defaults say that something changed, often, not what, and from any thread.
    @objc private nonisolated func prefsChanged() { Task { @MainActor in applyPrefs() } }
    private func applyPrefs() {
        applyTheme()
        let now = Prefs.page as NSDictionary
        guard now != sentPrefs else { return }
        sentPrefs = now
        for w in windows { w.tellPrefs() }
    }

    /// A notification was clicked: the window it came from comes forward.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let id = response.notification.request.content.userInfo["document"] as? String
        await MainActor.run {
            NSApp.activate()
            id.flatMap(holder)?.window?.makeKeyAndOrderFront(nil)
        }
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
        if windows.isEmpty { openWindow().start() }
        return true
    }

    func applicationDidBecomeActive(_ note: Notification) {
        for w in windows { w.sendClipboard() }
    }

    // ------------------------------------------------------------------ menu

    @objc func newWindow(_ sender: Any?) { openWindow().start() }

    @objc func checkForUpdates(_ sender: Any?) { updates.check() }
    @objc func showSignIn(_ sender: Any?) { (front ?? openWindow()).showSignIn() }

    @objc func runMenuCommand(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        // ⌘W in About or Settings closes that window, not a tab of the document behind it
        if id == "close", let key = NSApp.keyWindow, !windows.contains(where: { $0.window === key }), key.sheetParent == nil, key.styleMask.contains(.closable) {
            return key.performClose(nil)
        }
        if front == nil { openWindow() }
        front?.run(id)
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(checkForUpdates(_:)) { return updates.canCheck }
        guard item.action == #selector(runMenuCommand(_:)) else { return true }
        guard let id = item.representedObject as? String else { return false }
        guard let front else { return DocumentWindow.anytime.contains(id) }
        return front.canRun(id)
    }

    // ------------------------------------------------------------------ theme

    func applyTheme() {
        switch UserDefaults.standard.string(forKey: "theme") {
        case "light": set(.aqua)
        case "dark": set(.darkAqua)
        default: set(nil)
        }
        func set(_ name: NSAppearance.Name?) { if NSApp.appearance?.name != name { NSApp.appearance = name.flatMap(NSAppearance.init) } }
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
        for w in windows { w.volumes.ejectAll() }
        if windows.allSatisfy({ !$0.mayHaveEdits }), Volumes.leaving == 0 { return .terminateNow }
        Task {
            for w in windows where !(await w.saveBeforeClosing(verb: "Quit")) {
                app.reply(toApplicationShouldTerminate: false)
                return
            }
            await Volumes.left()
            app.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    #if DEBUG
    func applicationWillTerminate(_ note: Notification) { Gate.willTerminate() }
    #endif
}
