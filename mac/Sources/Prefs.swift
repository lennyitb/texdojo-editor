// The settings, in UserDefaults, and the window that changes them.

import SwiftUI

enum Prefs {
    private static var d: UserDefaults { .standard }
    static let labelKeys = "aoeuidhtnspyfgcrlqjkxbmwvz"
    static let scrolloffs: [(Int, String)] = [(0, "None"), (3, "3 lines"), (5, "5 lines"), (7, "7 lines"), (10, "10 lines"), (15, "15 lines")]
    static let leaderDelays: [(Double, String)] = [(0.3, "0.3 seconds"), (0.6, "0.6 seconds"), (1, "1 second"), (1.5, "1.5 seconds"), (2, "2 seconds"), (0, "Never")]

    static func register() { d.register(defaults: ["theme": "system", "latch": true, "autosave": true, "leaderDelay": 1.0, "displayJk": true, "scrolloff": 7, "spellComments": false, "vimrc": "", "labelKeys": labelKeys, "classList": false]) }

    /// How long ␣ waits before the overlay lists what can follow; nil for never.
    static var leaderDelay: Double? { let s = d.double(forKey: "leaderDelay"); return s > 0 ? s : nil }
    static var lastDocument: String? {
        get { d.string(forKey: "lastDocument") }
        set { d.set(newValue, forKey: "lastDocument") }
    }
    /// PagePrefs in src/web/bridge.ts.
    static var page: [String: Any] {
        let keys = d.string(forKey: "labelKeys") ?? ""
        return ["vimrc": d.string(forKey: "vimrc") ?? "", "labelKeys": isLabelKeys(keys) ? keys : labelKeys, "displayJk": d.bool(forKey: "displayJk"), "scrolloff": d.integer(forKey: "scrolloff"), "spellComments": d.bool(forKey: "spellComments"), "autosave": d.bool(forKey: "autosave")]
    }
    static func isLabelKeys(_ s: String) -> Bool { s.count >= 2 && Set(s).count == s.count && s.allSatisfy { $0.isASCII && $0.isLowercase } }
}

struct SettingsView: View {
    @AppStorage("theme") private var theme = "system"
    @AppStorage("autosave") private var autosave = true
    @AppStorage("latch") private var latch = true
    @AppStorage("leaderDelay") private var leaderDelay = 1.0
    @AppStorage("displayJk") private var displayJk = true
    @AppStorage("scrolloff") private var scrolloff = 7
    @AppStorage("labelKeys") private var labelKeys = Prefs.labelKeys
    @AppStorage("spellComments") private var spellComments = false
    @AppStorage("vimrc") private var vimrc = ""
    @AppStorage("updateChannel") private var updateChannel = "auto"
    let signIn: () -> Void
    @State private var server = ""

    var body: some View {
        TabView {
            Tab("General", systemImage: "gearshape") {
                Form {
                    Picker("Appearance", selection: $theme) {
                        Text("Match the System").tag("system")
                        Text("Light").tag("light")
                        Text("Dark").tag("dark")
                    }
                    Toggle(isOn: $autosave) { Text("Save as you type"); Text("Edits go to the server a second after you pause. Builds still wait for :w or ⌘S.") }
                    Toggle(isOn: $latch) { Text("Scroll the PDF with the source"); Text("For new windows. ␣L switches it in one.") }
                    Picker("Updates", selection: $updateChannel) {
                        Text("As This Version").tag("auto")
                        Text("Releases").tag("stable")
                        Text("Releases and Test Versions").tag("test")
                    }
                    LabeledContent("Server") {
                        HStack { Text(server).foregroundStyle(.secondary); Button("Sign In…", action: signIn) }
                    }
                }
                .formStyle(.grouped)
            }
            Tab("Editor", systemImage: "keyboard") {
                Form {
                    Picker("Show what follows ␣ after", selection: $leaderDelay) { ForEach(Prefs.leaderDelays, id: \.0) { Text($0.1).tag($0.0) } }
                    Toggle(isOn: $displayJk) { Text("j, k and ↑ ↓ move by lines on screen"); Text("A wrapped paragraph then takes several presses.") }
                    Picker(selection: $scrolloff) { ForEach(Prefs.scrolloffs, id: \.0) { Text($0.1).tag($0.0) } } label: { Text("Scroll margin"); Text("Lines on screen kept between the cursor and the top or bottom, as with vim's scrolloff, also while the PDF scrolls the text.") }
                    TextField(text: $labelKeys) { Text("Jump labels"); Text(Prefs.isLabelKeys(labelKeys) ? "The keys easymotion labels use, best first." : "Two or more different lower-case letters are needed; until then the usual ones are used.") }
                        .font(.body.monospaced())
                    Toggle(isOn: $spellComments) { Text("Check spelling in comments"); Text("Words after % get red underlines too.") }
                    Section {
                        TextEditor(text: $vimrc).font(.body.monospaced()).frame(height: 130).accessibilityLabel("Vim settings")
                    } header: { Text("Vim settings") } footer: { Text("Lines of a vimrc: map, noremap, set and let. They take effect in files opened from now on.").foregroundStyle(.secondary) }
                }
                .formStyle(.grouped)
            }
        }
        .frame(width: 520, height: 460)
        .task {
            let now = await Server.shared.status()
            server = now.source == nil ? "Not signed in" : now.url
        }
    }
}
