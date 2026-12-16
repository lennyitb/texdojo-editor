// A unified diff, as the server sends one: its files, what they gained and lost, and the
// sheet that shows it.

import SwiftUI

struct Diff: Equatable, Sendable {
    struct Line: Equatable, Sendable {
        enum Kind: Sendable { case same, added, removed, hunk }
        var kind: Kind
        var text: String
        var old: Int?
        var new: Int?
    }
    struct File: Equatable, Sendable, Identifiable {
        var path: String
        var lines: [Line] = []
        var isBinary = false
        var id: String { path }
        var added: Int { lines.count { $0.kind == .added } }
        var removed: Int { lines.count { $0.kind == .removed } }
        /// The first and last changed line in the new text; for a pure deletion, where it was.
        var range: ClosedRange<Int>? {
            let at = lines.filter { $0.kind == .added || $0.kind == .removed }.compactMap(\.new)
            return at.min().flatMap { low in at.max().map { low...$0 } }
        }
    }
    var files: [File] = []
    var added: Int { files.reduce(0) { $0 + $1.added } }
    var removed: Int { files.reduce(0) { $0 + $1.removed } }

    init(_ text: String) {
        var old = 0, new = 0, left = (old: 0, new: 0)
        for l in text.split(separator: "\n", omittingEmptySubsequences: false) {
            // within a hunk its own counts say what a line is: "--- x" may be a removed "-- x"
            if left.old > 0 || left.new > 0, !files.isEmpty {
                let i = files.count - 1
                switch l.first {
                case "+":
                    files[i].lines.append(Line(kind: .added, text: String(l.dropFirst()), new: new))
                    new += 1; left.new -= 1
                case "-":
                    files[i].lines.append(Line(kind: .removed, text: String(l.dropFirst()), old: old, new: max(new, 1)))
                    old += 1; left.old -= 1
                case "\\": break // no newline at the end of the file
                default:
                    files[i].lines.append(Line(kind: .same, text: String(l.dropFirst()), old: old, new: new))
                    old += 1; new += 1; left.old -= 1; left.new -= 1
                }
            } else if l.hasPrefix("diff --git ") {
                // the last " b/" splits it, unless +++ or a rename names the file better
                files.append(File(path: l.range(of: " b/", options: .backwards).map { String(l[$0.upperBound...]) } ?? String(l.dropFirst(11))))
            } else if let m = l.prefixMatch(of: /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/), !files.isEmpty {
                old = Int(m.1) ?? 0; new = Int(m.3) ?? 0
                left = (m.2.flatMap { Int($0) } ?? 1, m.4.flatMap { Int($0) } ?? 1)
                files[files.count - 1].lines.append(Line(kind: .hunk, text: "Line \(new)" + m.5))
            } else if l.hasPrefix("+++ "), l != "+++ /dev/null", !files.isEmpty {
                let name = l.dropFirst(4)
                files[files.count - 1].path = String(name.hasPrefix("b/") ? name.dropFirst(2) : name)
            } else if l.hasPrefix("Binary files "), !files.isEmpty { files[files.count - 1].isBinary = true }
        }
    }
}

struct DiffSheet: View {
    let title: String
    let diff: Diff
    var actions: [(title: String, destructive: Bool, run: @MainActor () -> Void)] = []
    let done: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(title).font(.headline).lineLimit(2)
                Spacer()
                DiffCount(added: diff.added, removed: diff.removed)
            }
            .padding(16)
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                    ForEach(diff.files) { file in
                        Section {
                            if file.isBinary { Text("Binary file").foregroundStyle(.secondary).padding(12) }
                            ForEach(Array(file.lines.enumerated()), id: \.offset) { DiffRow(line: $1) }
                        } header: {
                            HStack {
                                Text(file.path).font(.callout.monospaced().weight(.semibold))
                                Spacer()
                                DiffCount(added: file.added, removed: file.removed)
                            }
                            .padding(.horizontal, 16).padding(.vertical, 8)
                            .background(.background.secondary)
                        }
                    }
                }
                .textSelection(.enabled)
            }
            .background(.background)
            .overlay { if diff.files.isEmpty { ContentUnavailableView("No changes", systemImage: "equal.circle") } }
            Divider()
            HStack {
                ForEach(actions, id: \.title) { a in Button(a.title, role: a.destructive ? .destructive : nil, action: a.run) }
                Spacer()
                Button("Done", action: done).keyboardShortcut(.cancelAction)
            }
            .padding(16)
        }
        .frame(minWidth: 560, idealWidth: 820, minHeight: 300, idealHeight: 560)
    }
}

struct DiffCount: View {
    let added: Int
    let removed: Int
    var body: some View {
        HStack(spacing: 6) {
            Text("+\(added)").foregroundStyle(.green)
            Text("−\(removed)").foregroundStyle(.red)
        }
        .font(.callout.monospaced())
        .accessibilityElement()
        .accessibilityLabel("\(added) lines added, \(removed) removed")
    }
}

private struct DiffRow: View {
    let line: Diff.Line

    var body: some View {
        if line.kind == .hunk {
            Text(line.text).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 16).padding(.vertical, 6)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text((line.kind == .removed ? line.old : line.new).map(String.init) ?? "").foregroundStyle(.tertiary).frame(width: 40, alignment: .trailing)
                Text(line.kind == .added ? "+" : line.kind == .removed ? "−" : " ").foregroundStyle(tint).accessibilityLabel(line.kind == .added ? "Added" : line.kind == .removed ? "Removed" : "")
                Text(line.text).frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.system(size: 12, design: .monospaced))
            .padding(.horizontal, 12).padding(.vertical, 1.5)
            .background(line.kind == .same ? .clear : tint.opacity(0.12))
        }
    }

    private var tint: Color { line.kind == .added ? .green : line.kind == .removed ? .red : .clear }
}
