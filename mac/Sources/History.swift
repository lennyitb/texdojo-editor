// The document's history: its commits, newest first, each with its changes a click away.

import SwiftUI

@MainActor @Observable final class History {
    private(set) var rows: [HistoryRow] = []
    private(set) var problem: String?
    private(set) var isLoading = false
    /// Folded runs of board commits that were opened.
    var open: Set<String> = []
    @ObservationIgnored private var doc: String?
    @ObservationIgnored var showChanges: (Version) -> Void = { _ in }
    @ObservationIgnored var showPDF: (Version) -> Void = { _ in }

    func show(_ next: String?) {
        guard next != doc else { return }
        (doc, rows, problem, open) = (next, [], nil, [])
    }

    func load() async {
        guard let doc else { return }
        isLoading = rows.isEmpty
        defer { isLoading = false }
        do {
            let rows = HistoryRow.fold(try await Server.shared.versions(doc))
            if self.doc == doc { (self.rows, problem) = (rows, nil) }
        } catch { if self.doc == doc { problem = error.localizedDescription } }
    }
}

struct HistoryList: View {
    let history: History
    @State private var selection: String?

    private struct Line: Identifiable {
        var id: String
        var version: Version?
        var run: [Version] = []
        var isInner = false
    }
    private var lines: [Line] {
        history.rows.flatMap { row in
            switch row {
            case .commit(let v): [Line(id: v.id, version: v)]
            case .boards(let run): [Line(id: row.id, run: run)] + (history.open.contains(row.id) ? run.map { Line(id: $0.id, version: $0, isInner: true) } : [])
            }
        }
    }

    var body: some View {
        List(lines, selection: $selection) { line in
            if let v = line.version { commit(v).padding(.leading, line.isInner ? 22 : 0) } else { fold(line) }
        }
        .contextMenu(forSelectionType: String.self) { ids in
            if let v = version(ids.first) {
                Button("Show Changes") { history.showChanges(v) }
                Button("Show This Version's PDF") { history.showPDF(v) }
                Divider()
                Button("Copy Commit") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(v.commit, forType: .string) }
            }
        } primaryAction: { pick($0.first) }
        .overlay {
            if history.isLoading { ProgressView() }
            else if let problem = history.problem, history.rows.isEmpty { ContentUnavailableView("Could not load the history", systemImage: "wifi.exclamationmark", description: Text(problem)) }
        }
        .task { await history.load() }
    }

    private func version(_ id: String?) -> Version? { lines.first { $0.id == id }?.version }
    private func pick(_ id: String?) {
        if let v = version(id) { history.showChanges(v) } else if let id { toggle(id) }
    }
    private func toggle(_ id: String) { if history.open.remove(id) == nil { history.open.insert(id) } }

    private func commit(_ v: Version) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(v.message.split(separator: "\n").first.map(String.init) ?? "").lineLimit(1)
                    ForEach(v.tags, id: \.self) { Text($0).font(.caption.weight(.medium)).padding(.horizontal, 6).background(.tint.opacity(0.18), in: .capsule) }
                }
                Text(v.who).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(age(v.time)).foregroundStyle(.secondary)
            Text(v.commit.prefix(7)).font(.callout.monospaced()).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }

    private func fold(_ line: Line) -> some View {
        let names = HistoryRow.boards(in: line.run), isOpen = history.open.contains(line.id)
        return HStack(spacing: 8) {
            Button { toggle(line.id) } label: { Image(systemName: isOpen ? "chevron.down" : "chevron.right").frame(width: 14) }
                .buttonStyle(.borderless).accessibilityLabel(isOpen ? "Fold these snippet board edits" : "Show each commit")
            Text("\(line.run.count) snippet board edits" + (names.isEmpty ? "" : ": \(names.joined(separator: ", "))")).foregroundStyle(.secondary).lineLimit(1)
            Spacer()
            Text(age(line.run[0].time)).foregroundStyle(.secondary)
        }
    }
}
