// The SwiftUI parts around the editor: file tabs, status line, the empty window and the
// list sheet for documents and files.

import SwiftUI

struct FileTabBar: View {
    let model: WindowModel
    let select: (String) -> Void
    let close: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 2) {
                ForEach(model.page.tabs) { tab in
                    FileTab(tab: tab, active: tab.path == model.page.current, select: { select(tab.path) }, close: { close(tab.path) })
                }
            }
            .padding(.horizontal, 8)
            .frame(maxHeight: .infinity)
        }
        .scrollIndicators(.never)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Divider() }
    }
}

private struct FileTab: View {
    let tab: PageState.Tab
    let active: Bool
    let select: () -> Void
    let close: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Button(action: select) {
                Text(tab.path).font(.callout).fontWeight(active ? .semibold : .regular).foregroundStyle(active ? .primary : .secondary)
            }
            .accessibilityAddTraits(active ? .isSelected : [])
            Button(action: close) {
                Image(systemName: tab.dirty && !hovering ? "circle.fill" : "xmark")
                    .font(.system(size: tab.dirty && !hovering ? 7 : 9, weight: .semibold))
                    .foregroundStyle(tab.dirty && !hovering ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                    .frame(width: 16, height: 16)
            }
            .opacity(active || hovering || tab.dirty ? 1 : 0)
            .accessibilityLabel(tab.dirty ? "Close \(tab.path), edited" : "Close \(tab.path)")
        }
        .buttonStyle(.plain)
        .padding(.leading, 10).padding(.trailing, 4).padding(.vertical, 4)
        .background(active ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .capsule)
        .contentShape(.capsule)
        .onTapGesture(perform: select)
        .onHover { hovering = $0 }
    }
}

struct StatusBar: View {
    let model: WindowModel

    var body: some View {
        HStack(spacing: 12) {
            if !model.page.mode.isEmpty {
                Text(model.page.mode).fontWeight(.semibold)
                Text("\(model.page.line):\(model.page.col)").foregroundStyle(.secondary)
            }
            if model.page.cmdline.isEmpty {
                Text(model.message).foregroundStyle(model.messageIsError ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)).help(model.message)
            } else {
                Text(model.page.cmdline + "▏")
            }
            Spacer(minLength: 0)
            Text(model.page.showcmd.replacing(" ", with: "␣")).foregroundStyle(.secondary)
        }
        .font(.system(size: 11, design: .monospaced))
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .top) { Divider() }
    }
}

struct EmptyDocument: View {
    let model: WindowModel
    let choose: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("No document open", systemImage: "doc.text")
        } description: {
            if model.messageIsError { Text(model.message) }
        } actions: {
            Button("Open a Document…", action: choose)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background)
    }
}

/// A searchable list: type to narrow it, ↑ and ↓ to move, Return to pick, Esc to leave.
struct PickerSheet: View {
    struct Row: Identifiable, Equatable, Sendable {
        var id: String
        var title: String
        var detail: String
    }

    let title: String
    let prompt: String
    let load: () async throws -> [Row]
    let pick: (String?) -> Void

    @State private var rows: [Row] = []
    @State private var query = ""
    @State private var selection: String?
    @State private var problem: String?
    @State private var loading = true
    @FocusState private var searching: Bool

    private var shown: [Row] {
        query.isEmpty ? rows : rows.filter { $0.title.localizedStandardContains(query) || $0.detail.localizedStandardContains(query) }
    }

    var body: some View {
        VStack(spacing: 10) {
            TextField(prompt, text: $query)
                .textFieldStyle(.roundedBorder)
                .focused($searching)
                .onSubmit(choose)
                .onKeyPress(.downArrow) { move(1) }
                .onKeyPress(.upArrow) { move(-1) }
            ScrollViewReader { scroller in
                List(shown, selection: $selection) { row in
                    HStack {
                        Text(row.title)
                        Spacer()
                        Text(row.detail).foregroundStyle(.secondary)
                    }
                    .contentShape(.rect)
                    .onTapGesture(count: 2) { pick(row.id) }
                    .simultaneousGesture(TapGesture().onEnded { selection = row.id })
                }
                .overlay {
                    if loading { ProgressView() }
                    else if let problem { ContentUnavailableView("Could not load the list", systemImage: "wifi.exclamationmark", description: Text(problem)) }
                    else if shown.isEmpty { ContentUnavailableView.search(text: query) }
                }
                .onChange(of: selection) { _, now in if let now { scroller.scrollTo(now) } }
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { pick(nil) }.keyboardShortcut(.cancelAction)
                Button("Open", action: choose).keyboardShortcut(.defaultAction).disabled(selection == nil)
            }
        }
        .padding(16)
        .frame(width: 520, height: 420)
        .navigationTitle(title)
        .onChange(of: query) { selection = shown.first?.id }
        .task {
            searching = true
            do { rows = try await load() } catch { problem = error.localizedDescription }
            loading = false
            selection = shown.first?.id
        }
    }

    private func choose() { if let selection { pick(selection) } }

    private func move(_ by: Int) -> KeyPress.Result {
        let list = shown
        guard !list.isEmpty else { return .handled }
        let at = list.firstIndex { $0.id == selection } ?? (by > 0 ? -1 : list.count)
        selection = list[min(max(at + by, 0), list.count - 1)].id
        return .handled
    }
}
