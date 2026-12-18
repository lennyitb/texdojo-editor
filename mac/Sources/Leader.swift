// ␣ keys outside the web pages, and the overlay that lists them. Inside a page the page's own
// vim engine reads ␣ and native only hears what is pending; both use the table in layout.json.

import SwiftUI

/// What is typed after ␣, and where.
struct Leader: Equatable {
    var prefix = ""
    var pane: String
    var visual = false

    struct Entry: Equatable, Hashable {
        var key: String
        var label: String
        var group: String
    }

    /// What can follow, as leaderEntries in src/renderer/leader.ts has it.
    func entries(_ table: Layout.LeaderTable) -> [Entry] {
        if prefix.hasPrefix(" ") {
            guard pane == "source" else { return [] }
            let rest = prefix.dropFirst()
            return table.jumps.filter { $0.key.hasPrefix(rest) && $0.key != rest }.map { Entry(key: (rest.isEmpty ? "␣" : "") + $0.key.dropFirst(rest.count), label: $0.label, group: "Jump") }
        }
        if !prefix.isEmpty { return [] }
        var out = table.groups.flatMap { group in
            table.keys.filter { $0.group == group && $0.panes?.contains(pane) != false && (!visual || $0.selection) }.map { Entry(key: $0.key, label: $0.label, group: group) }
        }
        if pane == "source", !visual { out.append(Entry(key: "␣", label: "Jump (easymotion)…", group: "Jump")) }
        return out
    }
}

/// ␣ and one more key, for focus in a native view (a list, the log, an empty window).
struct LeaderKeys {
    enum Outcome: Equatable { case notMine, pending, cancelled, run(String), unknown(String) }
    private(set) var pending = false

    mutating func key(_ text: String, modifiers: NSEvent.ModifierFlags, pane: String, table: Layout.LeaderTable) -> Outcome {
        guard modifiers.isDisjoint(with: [.command, .control, .option]), !text.isEmpty else { return .notMine }
        guard pending else {
            guard text == " ", !modifiers.contains(.shift) else { return .notMine }
            pending = true
            return .pending
        }
        pending = false
        if text == "\u{1b}" { return .cancelled }
        return table.keys.first { $0.key == text && $0.panes?.contains(pane) != false }.map { .run($0.id) } ?? .unknown(text)
    }

    mutating func reset() { pending = false }
}

struct LeaderOverlay: View {
    let model: WindowModel
    private static let places = ["source": "Editor", "pdf": "PDF", "agent": "Sidebar"]

    /// File mode's keys (␣x), as FILE_KEYS in src/renderer/outline.ts lists them.
    static let fileKeys: [Leader.Entry] = [("r", "Rename"), ("dd", "Delete"), ("n", "New file"), ("N", "New folder"), ("a", "Add files"), ("esc", "Leave file mode")]
        .map { Leader.Entry(key: $0.0, label: $0.1, group: "File mode") }

    var body: some View {
        if model.overlay == nil, model.fileMode {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("␣x").font(.body.monospaced().bold())
                    Text("Files").foregroundStyle(.secondary)
                    Spacer()
                    Text("j k move").foregroundStyle(.secondary)
                }
                Group(entries: Self.fileKeys)
            }
            .padding(16)
            .frame(maxWidth: 320, alignment: .leading)
            .background(.regularMaterial, in: .rect(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(.separator) }
            .shadow(color: .black.opacity(0.2), radius: 16, y: 4)
            .padding(12)
        } else if let leader = model.overlay {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("␣" + leader.prefix.replacing(" ", with: "␣")).font(.body.monospaced().bold())
                    Text((Self.places[leader.pane] ?? "Document") + (leader.visual ? " · selection" : "")).foregroundStyle(.secondary)
                    Spacer()
                    Text("esc closes").foregroundStyle(.secondary)
                }
                HStack(alignment: .top, spacing: 18) {
                    ForEach(Self.columns(leader.entries(Layout.shared.leader)), id: \.self) { column in
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(column, id: \.self) { Group(entries: $0) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(16)
            .background(.regularMaterial, in: .rect(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(.separator) }
            .shadow(color: .black.opacity(0.2), radius: 16, y: 4)
            .padding(12)
        }
    }

    private struct Group: View {
        let entries: [Leader.Entry]
        var body: some View {
            VStack(alignment: .leading, spacing: 3) {
                Text(entries[0].group).font(.caption).foregroundStyle(.secondary)
                ForEach(entries, id: \.self) { e in
                    HStack(spacing: 8) {
                        Text(e.key).font(.callout.monospaced().bold()).frame(minWidth: 18, alignment: .leading)
                        Text(e.label).font(.callout).lineLimit(1)
                    }
                }
            }
        }
    }

    /// The groups in order, in up to four columns of about the same height.
    private static func columns(_ entries: [Leader.Entry]) -> [[[Leader.Entry]]] {
        let groups = entries.chunked(by: \.group)
        let share = Double(entries.count + 2 * groups.count) / 4
        var out: [[[Leader.Entry]]] = [], used = 0.0
        for g in groups {
            if out.isEmpty || used >= share * Double(out.count) && out.count < 4 { out.append([]) }
            out[out.count - 1].append(g)
            used += Double(g.count + 2)
        }
        return out
    }
}

private extension Array {
    /// Runs of neighbours with the same key.
    func chunked<K: Equatable>(by key: (Element) -> K) -> [[Element]] {
        reduce(into: []) { out, e in
            if let last = out.last?.last, key(last) == key(e) { out[out.count - 1].append(e) } else { out.append([e]) }
        }
    }
}
