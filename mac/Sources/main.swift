import AppKit

// Holding a key repeats it (vim's normal mode needs that) instead of opening the accent picker.
// Written to the app's own domain, which outranks the system-wide setting.
UserDefaults.standard.set(false, forKey: "ApplePressAndHoldEnabled")
// Two quick spaces are ␣␣ (easymotion), not macOS's "add a period with double-space": with that
// on, the text system turned the second space into a replacement the vim engine never saw.
UserDefaults.standard.set(false, forKey: "NSAutomaticPeriodSubstitutionEnabled")
UserDefaults.standard.set(false, forKey: "WebAutomaticTextReplacementEnabled")

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
