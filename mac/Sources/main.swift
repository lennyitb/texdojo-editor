import AppKit

// Holding a key repeats it (vim's normal mode needs that) instead of opening the accent picker.
// Written to the app's own domain, which outranks the system-wide setting.
UserDefaults.standard.set(false, forKey: "ApplePressAndHoldEnabled")

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
