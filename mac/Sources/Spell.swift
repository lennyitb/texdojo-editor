// Spell checking, native side: spell mode's panel over the preview and the right-click menu on a
// misspelled word. The page finds the words and runs the mode (src/renderer/spell.ts); the
// server checks them (POST /documents/{id}/spell/*, answered in Bridge.swift).

import AppKit
import SwiftUI

/// SpellView in src/renderer/spell.ts: the word spell mode is on, its fixes and its keys.
struct SpellView: Decodable, Equatable {
    struct Claude: Decodable, Equatable {
        /// "asking" or "done".
        var state: String
        var word: String?
    }
    struct Key: Decodable, Equatable, Hashable {
        var key: String
        var label: String
    }
    var word: String
    /// "british" or "unknown".
    var kind: String
    var british: String?
    var suggestions: [String]
    var claude: Claude?
    var index: Int
    var count: Int
    var file: String
    var keys: [Key]
}

/// Spell mode's panel, over the top of the preview. Keys go to the editor; this only shows them.
struct SpellPanel: View {
    let model: WindowModel

    var body: some View {
        if let v = model.page.spell {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Spelling").font(.caption.bold()).textCase(.uppercase).foregroundStyle(.secondary)
                    Text("\(v.index) of \(v.count)").font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    Spacer()
                    Text(v.file).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(v.word).font(.title2.bold()).underline(pattern: .solid, color: .red)
                    Text(v.kind == "british" ? "British spelling: American is “\(v.british ?? v.suggestions.first ?? "?")”" : "Not in the dictionary")
                        .foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 3) {
                    if v.suggestions.isEmpty {
                        Text("No guesses: press c to ask Claude, or e to fix it by hand").foregroundStyle(.secondary)
                    }
                    ForEach(Array(v.suggestions.enumerated()), id: \.offset) { i, s in
                        row(String(i + 1), Text(s).font(.title3))
                    }
                    if let c = v.claude {
                        if c.state == "asking" {
                            row("…", Text("Asking Claude…").foregroundStyle(.secondary))
                        } else if let w = c.word {
                            row("0", Text(w).font(.title3) + Text("  Claude").font(.caption).foregroundStyle(.secondary))
                        } else {
                            row("–", Text("Claude has no better word").foregroundStyle(.secondary))
                        }
                    }
                }
                Divider()
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), alignment: .leading)], alignment: .leading, spacing: 3) {
                    ForEach(v.keys.filter { $0.key != "1–9" }, id: \.self) { k in
                        row(k.key, Text(k.label).font(.callout))
                    }
                }
            }
            .padding(16)
            .background(.regularMaterial, in: .rect(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(.separator) }
            .shadow(color: .black.opacity(0.2), radius: 16, y: 4)
            .padding(12)
            .allowsHitTesting(false)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Spelling: \(v.word)")
        }
    }

    private func row(_ key: String, _ label: Text) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(key).font(.body.monospaced().bold()).foregroundStyle(.tint).frame(minWidth: 26, alignment: .leading)
            label.lineLimit(1)
        }
    }
}

/// The right-click menu on a misspelled word; it answers with the id of the item picked.
@MainActor final class SpellMenu: NSObject {
    private var done: CheckedContinuation<String?, Never>?

    /// Pops the menu at the mouse in `view`; nil when it was dismissed.
    func popUp(in view: NSView, word: String, british: String?, suggestions: [String], canAsk: Bool) async -> String? {
        let menu = NSMenu()
        menu.autoenablesItems = false
        func item(_ title: String, _ id: String?) {
            let item = NSMenuItem(title: title, action: id == nil ? nil : #selector(pick(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = id
            item.isEnabled = id != nil
            menu.addItem(item)
        }
        if let british { item("British spelling: American is “\(british)”", nil) }
        for (i, s) in suggestions.enumerated() { item(s, "s\(i)") }
        if suggestions.isEmpty { item("No Guesses Found", nil) }
        menu.addItem(.separator())
        if canAsk {
            item("Ask Claude for the Word", "ask")
            menu.addItem(.separator())
        }
        item("Add “\(word)” to This Document", "add-document")
        item("Add “\(word)” to My Words", "add-personal")
        item("Ignore Spelling", "ignore")
        guard let window = view.window else { return nil }
        let at = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
        return await withCheckedContinuation { c in
            done = c
            // the item's action can come after popUp returns: only a dismissal ends it here
            if !menu.popUp(positioning: nil, at: at, in: view) { finish(nil) }
        }
    }

    @objc private func pick(_ item: NSMenuItem) { finish(item.representedObject as? String) }

    private func finish(_ id: String?) {
        done?.resume(returning: id)
        done = nil
    }
}
