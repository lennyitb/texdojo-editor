// Updates through Sparkle. The feed is texdojo.lenny.zone's appcast, which the release workflow
// writes; the app takes only what is signed with the key in SUPublicEDKey. A build without that
// key (any local one) never looks for updates.

import AppKit
import Sparkle

@MainActor final class Updates: NSObject, SPUUpdaterDelegate {
    private var controller: SPUStandardUpdaterController?

    func start() {
        guard let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String, !key.isEmpty else { return }
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
    }

    var canCheck: Bool { controller?.updater.canCheckForUpdates ?? false }
    /// Installs an update that is already here and starts the new version; false without one.
    private var installNow: (() -> Void)?
    func restart() -> Bool {
        installNow?()
        return installNow != nil
    }
    func check() { controller?.checkForUpdates(nil) }

    /// Test builds (v0.3.0-beta.1) reach installs that are one, or that asked for them with
    /// `defaults write zone.lenny.texdojo.native updateChannel test`. Full releases reach all.
    nonisolated static func channels(version: String, chosen: String?) -> Set<String> {
        chosen == "test" || (chosen ?? "auto") == "auto" && version.contains("-") ? ["test"] : []
    }

    nonisolated func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        Self.channels(version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "", chosen: UserDefaults.standard.string(forKey: "updateChannel"))
    }

    #if DEBUG
    /// mac/gate-update.sh: a feed on this Mac, and no questions asked.
    nonisolated func feedURLString(for updater: SPUUpdater) -> String? { ProcessInfo.processInfo.environment["TEXDOJO_FEED"] }

    func runGate() {
        guard let updater = controller?.updater else { return print("FAIL no update key in this build") }
        updater.checkForUpdatesInBackground()
    }
    nonisolated func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock: @escaping () -> Void) -> Bool {
        print("ok   downloaded and verified \(item.displayVersionString); quitting installs it")
        fflush(stdout)
        MainActor.assumeIsolated { NSApp.terminate(nil) }
        return false
    }
    #else
    nonisolated func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock: @escaping () -> Void) -> Bool {
        nonisolated(unsafe) let install = immediateInstallationBlock // Sparkle calls this on the main thread, and so do we
        MainActor.assumeIsolated { installNow = install }
        return true
    }
    #endif

    #if DEBUG
    nonisolated func updater(_ updater: SPUUpdater, didAbortWithError error: any Error) {
        // only mac/gate-update.sh's run ends here; elsewhere (a Debug build, the unit tests'
        // host app on CI, which has the update key now) a failed check is no reason to quit
        guard ProcessInfo.processInfo.environment["TEXDOJO_FEED"] != nil else { return }
        print("FAIL \(error.localizedDescription)")
        fflush(stdout)
        exit(1)
    }
    #endif
}
