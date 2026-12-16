// The comments pane, in the same inspector as the chat. The threads are the editor page's (they
// move with the text there, and save with the document); this shows them and says what to do.

import SwiftUI

struct CommentsPane: View {
    let model: WindowModel
    /// A CommentAction in src/web/bridge.ts.
    let act: ([String: Any]) -> Void
    let delete: (CommentThread) -> Void
    let done: () -> Void
    @State private var showsResolved = false
    @State private var draft = ""
    @FocusState private var composing: Bool

    private var shown: [CommentThread] {
        model.threads.filter { $0.status == "open" || showsResolved || $0.id == model.activeThread }
            .sorted { ($0.file != model.page.current ? 1 : 0, $0.file, $0.from) < ($1.file != model.page.current ? 1 : 0, $1.file, $1.from) }
    }
    private var resolved: Int { model.threads.count { $0.status != "open" } }

    var body: some View {
        ScrollViewReader { scroller in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let at = model.compose { composer(at) }
                    if shown.isEmpty, model.compose == nil {
                        Text("No comments yet. Put the cursor on a line, or select some lines in visual mode, and press ␣m. Comments are saved with the document.").foregroundStyle(.secondary)
                    }
                    ForEach(shown) { t in ThreadCard(thread: t, isActive: t.id == model.activeThread, act: act, delete: { delete(t) }).id(t.id) }
                    if resolved > 0 { Button(showsResolved ? "Hide Resolved" : "Show Resolved (\(resolved))") { showsResolved.toggle() }.buttonStyle(.link) }
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
            .onChange(of: model.activeThread) { _, id in if let id { withAnimation { scroller.scrollTo(id) } } }
        }
        .onChange(of: model.compose, initial: true) { _, at in
            guard at != nil else { return }
            draft = ""
            Task { composing = true } // once the field is there
        }
    }

    private func composer(_ at: CommentAnchor) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Comment on \(at.file):\(at.from)\(at.to > at.from ? "–\(at.to)" : "")").font(.callout.weight(.semibold))
            Quote(text: at.quote)
            TextField("Comment", text: $draft, axis: .vertical).lineLimit(3...10).textFieldStyle(.roundedBorder).focused($composing)
                .onKeyPress(.escape) { model.compose = nil; done(); return .handled }
            HStack {
                Spacer()
                Button("Cancel") { model.compose = nil; done() }
                Button("Add") { add(at) }.keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent).disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(12).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10))
    }
    private func add(_ at: CommentAnchor) {
        act(["action": "add", "at": at.json, "text": draft.trimmingCharacters(in: .whitespacesAndNewlines)])
        model.compose = nil
        done()
    }
}

private struct Quote: View {
    let text: String
    var body: some View {
        Text(text).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3)
            .padding(.leading, 8).overlay(alignment: .leading) { Rectangle().fill(.tertiary).frame(width: 2) }
    }
}

private struct ThreadCard: View {
    let thread: CommentThread
    let isActive: Bool
    let act: ([String: Any]) -> Void
    let delete: () -> Void
    @State private var reply = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Button(thread.place) { act(["action": "show", "id": thread.id]) }.buttonStyle(.link).font(.callout).lineLimit(1)
                if thread.status != "open" { Text("Resolved").font(.caption).foregroundStyle(.secondary) }
                Spacer()
                Menu { Button("Delete Thread…", role: .destructive, action: delete) } label: { Image(systemName: "ellipsis") }.menuStyle(.button).buttonStyle(.borderless).menuIndicator(.hidden).fixedSize().accessibilityLabel("More")
            }
            Quote(text: thread.quote)
            ForEach(Array(thread.messages.enumerated()), id: \.offset) { _, m in
                VStack(alignment: .leading, spacing: 1) {
                    HStack { Text(m.who).fontWeight(.medium); Text(age(m.when)).foregroundStyle(.secondary) }.font(.caption)
                    Text(m.text).textSelection(.enabled)
                }
            }
            HStack {
                TextField("Reply", text: $reply).textFieldStyle(.roundedBorder).onSubmit {
                    let text = reply.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty { act(["action": "reply", "id": thread.id, "text": text]) }
                    reply = ""
                }
                Button(thread.status == "open" ? "Resolve" : "Reopen") { act(["action": thread.status == "open" ? "resolve" : "reopen", "id": thread.id]) }
            }
            .controlSize(.small)
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(isActive ? AnyShapeStyle(.tint.opacity(0.12)) : AnyShapeStyle(.quaternary.opacity(0.4)), in: .rect(cornerRadius: 10))
    }
}
