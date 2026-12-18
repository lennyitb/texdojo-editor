// The chat pane: the transcript with a box for each turn's changes, and the composer around
// the vim input page.

import SwiftUI
import WebKit

/// What the pane's buttons do, beyond the chats themselves.
@MainActor struct ChatActions {
    /// Sends what is in the box.
    var send: () -> Void
    /// Shows a place in the PDF.
    var showInPDF: (_ file: String, _ line: Int) -> Void
    var showVersion: (_ commit: String, _ label: String) -> Void
    /// The page a source line is on in the PDF shown.
    var pageOf: (_ file: String, _ line: Int) async -> Int?
    /// Puts the keys in the box.
    var focusBox: () -> Void = {}
}

struct ChatPane: View {
    let model: WindowModel
    let chats: Chats
    let input: WKWebView
    let actions: ChatActions

    var body: some View {
        VStack(spacing: 0) {
            if chats.status == .ready, let chat = chats.current {
                Transcript(model: model, chats: chats, chat: chat, actions: actions).id(chat.id)
            } else { start }
            Composer(model: model, chats: chats, input: input, send: actions.send, focusBox: actions.focusBox)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var start: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                switch chats.status {
                case .loading: if model.page.doc != nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
                case .ready: Text("Ask Claude for a change. Each chat works on its own branch of the document.").foregroundStyle(.secondary)
                case .noCredential: Text("The server has no Claude credential. Run `texdojo agent login` once, then open the document again.").foregroundStyle(.secondary)
                case .unavailable(let why): Text(why.map { "Can't reach Claude: \($0)" } ?? "This server doesn't run Claude yet.").foregroundStyle(.secondary)
                }
                if chats.status == .ready, !chats.chats.isEmpty {
                    section("Past chats") { ForEach(chats.chats.prefix(8)) { chat in ChatRow(chat: chat) { chats.open(chat) } } }
                }
                if !chats.others.isEmpty {
                    section("Other agents' sessions") {
                        ForEach(chats.others) { s in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text("\(s.identity) · \(s.branch)").lineLimit(1)
                                    Text((s.status == "review" ? "Ready for review" : "Working") + " · " + age(s.last_active_at)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Review…") { Task { await chats.review(session: s.id) } }.controlSize(.small)
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func section(_ title: String, @ViewBuilder _ rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.bottom, 4)
            rows()
        }
    }
}

/// The chat's title in the toolbar, over the pane, with what can be done to the chat.
struct ChatTitle: View {
    let model: WindowModel
    let chats: Chats
    let run: (String) -> Void

    var body: some View {
        if model.side == .comments {
            let open = model.threads.count { $0.status == "open" }
            Text("Comments" + (open > 0 ? " (\(open))" : "")).fontWeight(.semibold).padding(.horizontal, 6)
        } else if let chat = chats.current {
            Menu {
                Button("Rename…") { run("rename-chat") }
                Button(chat.options.auto ? "Switch to Manual" : "Accept Edits") { run("accept") }
                Divider()
                Button("Past Chats…") { run("chats") }
            } label: { Text(chat.title).fontWeight(.semibold).lineLimit(1) }
                .menuStyle(.button).buttonStyle(.borderless)
                // shrinks (truncating) before the toolbar would push New Chat or Past Chats into
                // its overflow menu
                .frame(minWidth: 48, maxWidth: 230)
        } else { Text("New Chat").fontWeight(.semibold).padding(.horizontal, 6) }
    }
}

/// A past chat: its state, title and age.
struct ChatRow: View {
    let chat: Chat
    var selected = false
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                Circle().fill(chat.state.warns ? .red : chat.isWorking ? .orange : chat.live != nil ? .green : Color.secondary.opacity(0.35)).frame(width: 7, height: 7)
                Text(chat.title).lineLimit(1)
                Spacer(minLength: 12)
                Text(chat.last.map { age($0.ended_at ?? $0.started_at) } ?? "").font(.caption).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(selected ? AnyShapeStyle(.tint.opacity(0.18)) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(chat.state.text)
        .accessibilityValue(chat.state.text)
    }
}

/// The clock's popover: this document's chats, narrowed by typing.
struct PastChats: View {
    let chats: Chats
    let pick: (Chat?) -> Void
    @State private var query = ""
    @State private var at = 0
    @FocusState private var searching: Bool

    private var shown: [Chat] { query.isEmpty ? chats.chats : chats.chats.filter { $0.title.localizedStandardContains(query) } }

    var body: some View {
        VStack(spacing: 8) {
            TextField("Find a chat", text: $query)
                .textFieldStyle(.roundedBorder)
                .focused($searching)
                .onSubmit { if shown.indices.contains(at) { pick(shown[at]) } }
                .onKeyPress(.downArrow) { at = min(at + 1, max(shown.count - 1, 0)); return .handled }
                .onKeyPress(.upArrow) { at = max(at - 1, 0); return .handled }
                .onKeyPress(.escape) { pick(nil); return .handled }
                .onChange(of: query) { at = 0 }
            ScrollViewReader { scroller in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(Array(shown.enumerated()), id: \.element.id) { i, chat in ChatRow(chat: chat, selected: i == at) { pick(chat) } }
                    }
                }
                .onChange(of: at) { if shown.indices.contains(at) { scroller.scrollTo(shown[at].id) } }
            }
            .overlay { if shown.isEmpty { Text(chats.chats.isEmpty ? "No chats yet" : "No chat matches").foregroundStyle(.secondary) } }
        }
        .padding(12)
        .frame(width: 340, height: 320)
        .onAppear { searching = true }
    }
}

// ------------------------------------------------------------------ the transcript

private struct Transcript: View {
    let model: WindowModel
    let chats: Chats
    let chat: Chat
    let actions: ChatActions
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var atEnd = true

    private struct Extent: Equatable {
        var height, gap, shown: CGFloat
    }

    var body: some View {
        let lastTurn = chat.items.last { $0.turn != nil }?.id
        ScrollView {
            // not lazy: estimated heights would lose the end of the chat as it grows
            VStack(alignment: .leading, spacing: 14) {
                if !chat.options.auto { Text("Manual: Claude's turns wait on this chat's branch").font(.callout).foregroundStyle(.orange) }
                ForEach(chat.items) { item in
                    switch item.kind {
                    case .user(let text): UserBubble(message: text)
                    case .text(let text): MarkdownView(text)
                    case .tools(let tools): ToolsRow(tools: tools)
                    case .note(let text, let isError, let fix):
                        VStack(alignment: .leading, spacing: 6) {
                            Text(text).font(.callout).foregroundStyle(isError ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)).textSelection(.enabled)
                            if fix != nil { Button("Fix It") { Task { await chats.fix(item, in: chat) } }.controlSize(.small) }
                        }
                    case .turn(let turn): TurnBox(model: model, chats: chats, chat: chat, turn: turn, isLast: item.id == lastTurn, actions: actions)
                    }
                }
                if chat.isWorking {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(working).foregroundStyle(.secondary).lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .defaultScrollAnchor(.bottom)
        .defaultScrollAnchor(.top, for: .alignment)
        .scrollPosition($position)
        // the end stays in view while it grows, until you scroll up; your own message brings it back
        .onScrollGeometryChange(for: Extent.self) { g in
            Extent(height: g.contentSize.height, gap: g.contentSize.height + g.contentInsets.bottom - g.visibleRect.maxY, shown: g.containerSize.height)
        } action: { old, new in
            if new.height != old.height || new.shown != old.shown { if atEnd { position.scrollTo(edge: .bottom) } } else { atEnd = new.gap < 40 }
        }
        .onChange(of: chat.items.count) {
            if case .user? = chat.items.last?.kind {
                atEnd = true
                position.scrollTo(edge: .bottom)
            }
        }
    }

    /// What Claude does right now, from the tool call that has no result yet.
    private var working: String {
        if chat.live?.status == "queued" { return "Queued: other chats are working" }
        if case .tools(let tools)? = chat.items.last?.kind, let t = tools.last, t.result == nil {
            let name = (t.summary as NSString).lastPathComponent
            switch t.name {
            case "Edit", "MultiEdit", "Write": return "Editing \(name)…"
            case "Read": return "Reading \(name)…"
            case "Bash": return "Running \(t.summary)"
            case "Grep", "Glob": return "Searching…"
            default: break
            }
        }
        return "Working…"
    }
}

private struct UserBubble: View {
    let message: String

    var body: some View {
        let (selection, text) = SourceSelection.split(message)
        VStack(alignment: .trailing, spacing: 4) {
            if let s = selection { Text(SourceSelection.label(s.file, s.from, s.to, approximate: s.approximate == true)).font(.caption.monospaced()).foregroundStyle(.secondary).help(s.text) }
            Text(text)
                .textSelection(.enabled)
                .foregroundStyle(.white)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Color(red: 0.04, green: 0.39, blue: 0.85), in: UnevenRoundedRectangle(topLeadingRadius: 16, bottomLeadingRadius: 16, bottomTrailingRadius: 4, topTrailingRadius: 16))
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }
}

/// The tool calls between two pieces of text, in one line that unfolds.
private struct ToolsRow: View {
    let tools: [ChatItem.Tool]
    @State private var open = false
    @State private var shown: Set<String> = []

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(tools) { t in
                    DisclosureGroup(isExpanded: Binding { shown.contains(t.id) } set: { if $0 { shown.insert(t.id) } else { shown.remove(t.id) } }) {
                        VStack(alignment: .leading, spacing: 4) {
                            block(t.input["command"].string ?? t.input.text)
                            if let r = t.result, !r.isEmpty { block(r.count > 6000 ? r.prefix(6000) + "\n…" : r) }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text("\(Text(t.name).fontWeight(.semibold)) \(t.summary)").font(.caption.monospaced()).lineLimit(1).foregroundStyle(.secondary)
                            if t.failed { FailedMark(help: "This call reported an error") }
                        }
                    }
                }
            }
            .padding(.top, 4)
        } label: {
            // A failed command is routine for an agent (a grep with no match, a probe), so it gets a
            // quiet mark, not a red line; the web version mutes it the same way.
            HStack(spacing: 5) {
                Text(activitySummary(tools)).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                if tools.contains(where: \.failed) { FailedMark(help: "A call in here reported an error; Claude usually carries on") }
            }
        }
    }

    private func block(_ text: String) -> some View {
        ScrollView(.horizontal) { Text(text).font(.system(size: 11, design: .monospaced)).textSelection(.enabled).padding(8) }
            .frame(maxWidth: .infinity, maxHeight: 240, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .background(.primary.opacity(0.05), in: .rect(cornerRadius: 6))
    }
}

/// The small, quiet sign on a tool call that exited with an error.
private struct FailedMark: View {
    let help: String
    var body: some View {
        Image(systemName: "exclamationmark.circle")
            .font(.caption2.weight(.medium))
            .foregroundStyle(.tertiary)
            .help(help)
            .accessibilityLabel("Reported an error")
    }
}

/// "Changes in this turn": the files, the build and what to do with them.
private struct TurnBox: View {
    let model: WindowModel
    let chats: Chats
    let chat: Chat
    let turn: ChatItem.Turn
    let isLast: Bool
    let actions: ChatActions
    @State private var page: Int?

    private var diff: Diff? { chats.diffs[turn.commit] }
    /// The document's PDF and problems are this turn's: its numbers can go in the box.
    private var isOnScreen: Bool { isLast && turn.status == .merged && turn.build == "ok" && model.version == nil && model.build == .ok }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Text(turn.resolve == nil ? "Changes in this turn" : "Claude's merge with your edits").fontWeight(.semibold)
                    Spacer()
                    if let diff { DiffCount(added: diff.added, removed: diff.removed) }
                    if !showsButtons { more }
                }
                .padding(.horizontal, 12).padding(.vertical, 9)
                ForEach(diff?.files.prefix(6) ?? []) { file in
                    Divider()
                    Button { if let at = file.range { actions.showInPDF(file.path, at.lowerBound) } } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "doc").foregroundStyle(.secondary)
                            Text(file.path).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle)
                            Spacer()
                            Text(file.range.map { $0.count == 1 ? "line \($0.lowerBound)" : "lines \($0.lowerBound)–\($0.upperBound)" } ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                }
                if let n = diff?.files.count, n > 6 { Text("and \(n - 6) more files").font(.caption).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.bottom, 8) }
                Divider()
                HStack(spacing: 6) {
                    build
                    Spacer()
                    if let page, isOnScreen, let place { Button("Page \(page)") { actions.showInPDF(place.file, place.line) }.buttonStyle(.link) }
                    else if turn.build == "ok", !isOnScreen { Button("PDF") { actions.showVersion(turn.commit, "Turn \(turn.number)") }.buttonStyle(.link).help("This turn's PDF") }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
            }
            .background(.background, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(.separator) }
            .opacity(turn.status == .reverted ? 0.6 : 1)
            if showsButtons { buttons }
        }
        .task { await chats.loadDiff(turn) }
        .task(id: [isOnScreen ? 1 : 0, model.pdfPages, diff?.added ?? -1]) {
            page = if isOnScreen, let place { await actions.pageOf(place.file, place.line) } else { nil }
        }
    }

    private var place: (file: String, line: Int)? { diff?.files.lazy.compactMap { f in f.range.map { (f.path, $0.lowerBound) } }.first }

    @ViewBuilder private var build: some View {
        let status = switch turn.status {
        case .merged: ""
        case .branch: " · on the branch"
        case .conflict: " · clashes with your edits"
        case .reverted: " · undone"
        case .deferred: " · merges after the turn"
        }
        switch turn.build {
        case nil where chat.live != nil: ProgressView().controlSize(.mini); Text("Building…\(status)").foregroundStyle(.secondary)
        case nil, "skipped": Text("Not built\(status)").foregroundStyle(.secondary)
        case "ok": Text("\(Text("Built").foregroundStyle(.primary))\(isOnScreen ? onScreenNumbers : "")\(status)").foregroundStyle(.secondary)
        default: Text("\(Text("Build failed").foregroundStyle(.red))\(status)").foregroundStyle(.secondary)
        }
    }

    private var onScreenNumbers: String {
        let pages = model.pdfPages, warnings = model.problems.count
        guard pages > 0 else { return "" }
        return " · \(pages) page\(pages == 1 ? "" : "s") · \(warnings == 0 ? "no" : "\(warnings)") warning\(warnings == 1 ? "" : "s")"
    }

    private var canKeep: Bool { turn.status == .merged || turn.status == .branch && !chat.isWorking }
    private var showsButtons: Bool { isLast && !chats.kept.contains(turn.commit) && turn.status != .reverted || turn.resolve?.reviewed == false || turn.status == .conflict }

    private var buttons: some View {
        HStack(spacing: 8) {
            if turn.status == .conflict {
                Button("Review…") { Task { await chats.review(session: chat.id) } }.buttonStyle(.borderedProminent)
            } else {
                Button("Keep") { Task { await chats.keep(turn, in: chat) } }.buttonStyle(DarkPill(enabled: canKeep)).disabled(!canKeep)
                    .help(turn.status == .branch ? "Merge this chat's waiting turns into main" : "It is in the document already")
                if turn.status == .merged { Button("Undo Turn") { Task { await chats.undo(turn, in: chat) } } }
            }
            Button(turn.resolve == nil ? "Show Diff" : "Review") { showDiff() }
        }
        .buttonBorderShape(.capsule)
    }

    private func showDiff() { Task { if turn.resolve == nil { await chats.showDiff(turn) } else { await chats.reviewResolution(turn, in: chat) } } }

    private var more: some View {
        Menu {
            Button("Show Diff", action: showDiff)
            if turn.build == "ok" { Button("Show This Turn's PDF") { actions.showVersion(turn.commit, "Turn \(turn.number)") } }
            if turn.status == .merged { Button("Undo Turn") { Task { await chats.undo(turn, in: chat) } } }
        } label: { Image(systemName: "ellipsis") }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("Turn \(turn.number)")
    }
}

/// Dark on light and light on dark, which a tinted system button gets wrong for its label.
private struct DarkPill: ButtonStyle {
    let enabled: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Color(nsColor: .textBackgroundColor))
            .padding(.horizontal, 12).padding(.vertical, 3)
            .background(Color(nsColor: .labelColor).opacity(!enabled ? 0.3 : configuration.isPressed ? 0.7 : 1), in: .capsule)
    }
}

// ------------------------------------------------------------------ the composer

private struct Composer: View {
    let model: WindowModel
    let chats: Chats
    let input: WKWebView
    let send: () -> Void
    let focusBox: () -> Void

    var body: some View {
        let working = chats.current?.isWorking == true
        VStack(alignment: .leading, spacing: 8) {
            if let s = model.page.selection {
                Text("Selection: \(SourceSelection.label(s.file, s.from, s.to, approximate: s.approximate == true))")
                    .font(.caption).lineLimit(1).truncationMode(.middle)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .foregroundStyle(.tint)
                    .background(.tint.opacity(0.12), in: .capsule)
                    .help("Goes along with your next message. Esc in the editor drops it.")
            }
            VStack(alignment: .leading, spacing: 8) {
                WebBox(view: input).frame(height: min(max(model.chatBox.height, 36), 200))
                HStack(spacing: 6) {
                    // the mode keeps its whole name; a long : line gives way from its start
                    ModeBadge(mode: model.chatBox.mode, text: model.chatBox.cmdline.isEmpty ? nil : model.chatBox.cmdline, active: model.chatBoxActive)
                        .lineLimit(1).truncationMode(.head)
                        .fixedSize(horizontal: model.chatBox.cmdline.isEmpty, vertical: false)
                        .layoutPriority(2)
                    // both in one menu, as sections: one click picks either
                    Menu("\(models.first { $0.id == chats.options.model }?.label ?? chats.options.model) · \(Self.name(chats.options.effort))") {
                        Picker("Model", selection: Binding { chats.options.model } set: { v in Task { await chats.set(model: v) } }) {
                            ForEach(models, id: \.id) { Text($0.label).tag($0.id) }
                        }
                        .pickerStyle(.inline)
                        Picker("Effort", selection: Binding { chats.options.effort } set: { v in Task { await chats.set(effort: v) } }) {
                            ForEach(Layout.shared.chat.efforts, id: \.self) { Text(Self.name($0)).tag($0) }
                        }
                        .pickerStyle(.inline)
                    }
                    .help("Model and effort for this chat")
                    .lineLimit(1)
                    // this one gives way in a narrow pane: its name shortens, the others keep theirs
                    .layoutPriority(-1)
                    Button(chats.options.auto ? "Accept" : "Manual") { Task { await chats.toggleAccept() } }
                        .help(chats.options.auto ? "Each turn merges into main (␣a for manual)" : "Turns wait on the chat's branch (␣a to accept edits)")
                        .foregroundStyle(chats.options.auto ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                        .fixedSize()
                    Spacer(minLength: 0)
                    if let u = chats.current?.last?.usage, u.calls > 0 {
                        // gives way in a narrow pane
                        ViewThatFits(in: .horizontal) {
                            Text(Self.tokens(u.input_tokens + u.cache_write_tokens + u.output_tokens)).font(.caption).foregroundStyle(.secondary).fixedSize()
                                .help("\(u.calls) calls · \(Self.tokens(u.input_tokens)) in · \(Self.tokens(u.output_tokens)) out · \(Self.tokens(u.cache_read_tokens)) read from cache · about $\(u.cost_usd.formatted(.number.precision(.fractionLength(2)))) at API prices")
                            Color.clear.frame(width: 0, height: 0)
                        }
                    }
                    if working {
                        // what is typed while Claude works joins its turn
                        Button { Task { await chats.interrupt() } } label: { Image(systemName: "stop.fill") }
                            .help("Stop Claude's turn (⌘.)").accessibilityLabel("Stop")
                    }
                    if !working || !model.chatBox.empty {
                        Button(action: send) { Image(systemName: "arrow.up").fontWeight(.semibold) }
                            .buttonStyle(.borderedProminent)
                            .disabled(model.chatBox.empty || !chats.isReady)
                            .help("Send (⏎ or ⌘⏎)").accessibilityLabel("Send")
                    }
                }
                .buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small)
                .disabled(!chats.isReady)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            // the whole frame is the box: a click between its controls puts the keys in it
            .background { Color.clear.contentShape(.rect).onTapGesture(perform: focusBox) }
            .background(.background, in: .rect(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(.separator) }
        }
        .padding(12)
    }

    private var models: [Layout.Chat.Model] {
        let known = Layout.shared.chat.models, now = chats.options.model
        return known.contains { $0.id == now } ? known : known + [.init(id: now, label: now)]
    }
    private static func name(_ effort: String) -> String { effort.isEmpty ? "Default" : effort == "xhigh" ? "Extra high" : effort.capitalized }
    private static func tokens(_ n: Int) -> String { n >= 1_000_000 ? String(format: "%.1fM", Double(n) / 1e6) : n >= 1000 ? "\(Int((Double(n) / 1000).rounded()))k" : "\(n)" }
}

private struct WebBox: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> WKWebView { view }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
