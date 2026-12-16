// The chats of the document on screen: listing, following, sending, and what can be done with
// a turn. What the chat pane shows of it is in ChatView.swift.

import Foundation

@MainActor protocol ChatHost: AnyObject {
    func say(_ text: String, _ isError: Bool)
    /// Saves unsaved edits, so Claude starts from what is on screen.
    func saveForClaude() async
    /// The editor's visual selection, which a message takes along.
    func sourceSelection() async -> SourceSelection?
    func showDiff(_ title: String, _ diff: Diff, actions: [(title: String, destructive: Bool, run: @MainActor () -> Void)])
    func confirm(_ question: String, _ detail: String, button: String) async -> Bool
    func claudeFinished(_ chat: Chat, _ run: AgentRun)
}

/// The server's side of it (src/main/api.ts).
extension Server {
    enum AgentStatus: Equatable, Sendable { case loading, ready, noCredential, unavailable(String?) }

    func agentStatus() async -> AgentStatus {
        struct Credential: Decodable { var configured: Bool }
        do {
            let c: Credential = try await get("/agent/credentials")
            return c.configured ? .ready : .noCredential
        } catch let e as ServerError where e.status == 403 {
            return .ready // an agent's token can't read the credential but may still run Claude
        } catch let e as ServerError where e.status == 404 || e.status == 405 {
            return .unavailable(nil)
        } catch { return .unavailable(error.localizedDescription) }
    }
    func runs(_ doc: String) async throws -> [AgentRun] { try await get("/agent/runs?document=\(API.escape(doc))&limit=200") }
    func run(_ id: String) async throws -> AgentRun { try await get("/agent/runs/\(API.escape(id))") }
    func startRun(_ doc: String, prompt: String, options: ChatOptions, session: String) async throws -> AgentRun {
        var body: [String: any Sendable] = ["prompt": prompt, "accept": options.accept, "session": session]
        if !options.model.isEmpty { body["model"] = options.model }
        if !options.effort.isEmpty { body["effort"] = options.effort }
        return try await post("/documents/\(API.escape(doc))/agent/runs", body)
    }
    /// A run's events from after `after`, then live until it ends or the task is cancelled.
    func followRun(_ id: String, after: Int, _ event: @Sendable (JSON) async -> Void) async throws {
        // a chat that waits for its owner is quiet for as long as it waits
        try await need().lines("/agent/runs/\(API.escape(id))/events?after=\(after)", silence: 3600) { line in
            if let e = try? JSONDecoder().decode(JSON.self, from: line) { await event(e) }
        }
    }
    func tellRun(_ id: String, _ what: String, _ body: [String: any Sendable] = [:]) async throws {
        _ = try await send("/agent/runs/\(API.escape(id))/\(what)", body)
    }
    func setAccept(_ id: String, auto: Bool) async throws { try await tellRun(id, "accept", ["mode": auto ? "auto" : "manual"]) }
    func turns(_ id: String) async throws -> [RunTurn] { try await get("/agent/runs/\(API.escape(id))/turns") }
    func diff(_ doc: String, _ from: String, _ to: String) async throws -> Diff {
        let data = try await need().request("/documents/\(API.escape(doc))/diff?from=\(API.escape(from))&to=\(API.escape(to))").0
        return Diff(String(decoding: data, as: UTF8.self))
    }
    func sessions(_ doc: String) async throws -> [AgentSession] { try await get("/documents/\(API.escape(doc))/sessions") }
    /// merge, end (which merges too) or discard.
    func endSession(_ id: String, _ how: String) async throws { _ = try await send("/sessions/\(API.escape(id))/\(how)") }
}

@MainActor @Observable final class Chats {
    private(set) var chats: [Chat] = []
    /// The chat on screen; nil is a new one, before its first message.
    private(set) var current: Chat?
    private(set) var status = Server.AgentStatus.loading
    /// Settings for the next new chat.
    private var draft = ChatOptions()
    /// Sessions other agents opened, which are no chats.
    private(set) var others: [AgentSession] = []
    /// A turn's changes, by commit, once they were asked for.
    private(set) var diffs: [String: Diff] = [:]
    /// Turns whose buttons were answered with Keep.
    private(set) var kept: Set<String> = []
    @ObservationIgnored weak var host: ChatHost?
    @ObservationIgnored private var doc: String?
    /// One reader for each chat that is open or has a live run; it takes the runs in order.
    @ObservationIgnored private var readers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var read: Set<String> = []

    var options: ChatOptions { current?.options ?? draft }
    var isReady: Bool { status == .ready && doc != nil }
    var isWorking: Bool { chats.contains(where: \.busy) }
    /// Files the turns in progress are writing to.
    var touched: Set<String> { chats.filter(\.busy).reduce(into: []) { $0.formUnion($1.touched) } }

    private func say(_ text: String, error: Bool = false) { host?.say(text, error) }
    /// Runs `work` and says what went wrong, if anything did.
    private func attempt(_ what: String, _ work: () async throws -> Void) async {
        do { try await work() } catch { say("\(what): \(error.localizedDescription)", error: true) }
    }

    // ------------------------------------------------------------------ the list

    func show(_ next: String?) {
        guard next != doc else { return }
        readers.values.forEach { $0.cancel() }
        readers = [:]
        (chats, others, diffs, read, current, doc) = ([], [], [:], [], nil, next)
        if next != nil { Task { await load() } }
    }

    func load() async {
        guard let doc else { return }
        status = await Server.shared.agentStatus()
        do {
            // answers on every server; it has the other agents' sessions also where Claude can't run
            let sessions = try await Server.shared.sessions(doc)
            let runs = status == .unavailable(nil) ? [] : try await Server.shared.runs(doc)
            guard self.doc == doc else { return }
            for (session, list) in Dictionary(grouping: runs.reversed(), by: \.session) {
                if let chat = chats.first(where: { $0.id == session }) {
                    chat.runs = list
                    chat.options.auto = list.last?.accept != "manual"
                } else { chats.append(Chat(session: session, runs: list)) }
            }
            chats.sort { $0.last?.started_at ?? "" > $1.last?.started_at ?? "" }
            let mine = Set(chats.map(\.id))
            others = sessions.filter { !mine.contains($0.id) && ["active", "review"].contains($0.status) }
            for c in chats where c.live != nil { follow(c) }
        } catch { if self.doc == doc { say("Could not list the chats: \(error.localizedDescription)", error: true) } }
    }

    func open(_ chat: Chat) {
        current = chat
        follow(chat)
    }

    func newChat() {
        if let current { draft = current.options }
        current = nil
    }

    func chat(session: String?) -> Chat? { session.flatMap { s in chats.first { $0.id == s } } }

    // ------------------------------------------------------------------ following

    private func follow(_ chat: Chat) {
        guard readers[chat.id] == nil else { return }
        readers[chat.id] = Task {
            while !Task.isCancelled, let run = chat.runs.first(where: { !read.contains($0.id) }) {
                // a reader cancelled on its last steps must not mark the run read for the next one
                guard await read(run, of: chat), !Task.isCancelled else { break }
                read.insert(run.id)
            }
            if !Task.isCancelled { readers[chat.id] = nil }
        }
    }

    /// Reads a run to its end, through lost connections. False when it can't be read.
    private func read(_ run: AgentRun, of chat: Chat) async -> Bool {
        let live = run.isLive
        let heard: @Sendable (JSON) async -> Void = { [weak self] in await self?.heard($0, run.id, chat, live: live) }
        var failures = 0
        while !Task.isCancelled {
            var problem: String?
            do { try await Server.shared.followRun(run.id, after: chat.seen[run.id] ?? 0, heard) } catch { problem = error.localizedDescription }
            if Task.isCancelled { return false }
            // the stream is over: the server has the run's final state
            if let now = try? await Server.shared.run(run.id), problem == nil || !now.isLive && live {
                if let i = chat.runs.firstIndex(where: { $0.id == run.id }) { chat.runs[i] = now }
                if !now.isLive {
                    if problem == nil {
                        // what was merged, undone or reviewed after the run ended is not among its events
                        if chat.turns.contains(where: { $0.run == run.id }), let turns = try? await Server.shared.turns(run.id) { chat.take(turns, of: run.id) }
                        if live { host?.claudeFinished(chat, now) }
                        return true
                    }
                } else { failures = 0 }
            }
            failures += 1
            if failures == 6 {
                say("Claude: \(problem ?? "the chat's connection closes again and again")", error: true)
                return false
            }
            try? await Task.sleep(for: .seconds(min(failures * 2, 15)))
        }
        return false
    }

    private func heard(_ e: JSON, _ run: String, _ chat: Chat, live: Bool) {
        if let n = e["seq"].int {
            guard n > chat.seen[run] ?? 0 else { return }
            chat.seen[run] = n
        }
        let effect = chat.apply(e, run: run)
        if let i = chat.runs.firstIndex(where: { $0.id == run }) {
            if e["type"].string == "status", let s = e["status"].string { chat.runs[i].status = s }
            if effect == .done { chat.runs[i].status = e["status"].string ?? "done" }
        }
        guard live else { return }
        switch e["type"].string {
        case "turn_end" where e["idle"].bool != false:
            // as the CLI does: a run ends when Claude's turn is over and nothing waits, which frees
            // its slot; the chat's next message starts a run that resumes the conversation
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                if !chat.busy, chat.live?.id == run { try? await Server.shared.tellRun(run, "stop") }
            }
        case "resolve":
            // the clashing run hands over to a resolve run in this chat
            if e["status"].string == "started", let next = e["run"].string { Task { await adopt(next, chat) } }
        default: break
        }
        if effect == .resolved, let paths = chat.turns.last(where: { $0.resolve != nil })?.resolve?.paths {
            Task {
                // after the reload, whose own message would cover this one
                try? await Task.sleep(for: .seconds(2))
                say("Claude merged your edits with its turn in \(paths.joined(separator: ", ")): ␣R reviews it, :UndoResolve puts your text back")
            }
        }
    }

    private func adopt(_ id: String, _ chat: Chat) async {
        guard let run = try? await Server.shared.run(id), !chat.runs.contains(where: { $0.id == id }) else { return }
        chat.runs.append(run)
        chat.busy = true
        follow(chat)
    }

    // ------------------------------------------------------------------ talking

    /// Sends what was typed, with the editor's selection ahead of it.
    func send(_ typed: String) async {
        let selection = await host?.sourceSelection()
        await sendAsIs(selection?.ahead(of: typed) ?? typed)
    }

    /// To a live run as a message, else as a new run in this chat, or in a new one.
    func sendAsIs(_ text: String) async {
        guard let doc, status == .ready else { return say("Claude isn't available on this server", error: true) }
        await host?.saveForClaude()
        let chat = current
        if let live = chat?.live {
            // when it just ended, the next run starts below
            if (try? await Server.shared.tellRun(live.id, "messages", ["text": text])) != nil { return }
        }
        await attempt("Claude") {
            let options = self.options
            do {
                let run = try await Server.shared.startRun(doc, prompt: text, options: options, session: chat?.id ?? "new")
                if let chat { began(run, in: chat) } else { begin(run, options) }
            } catch let e as ServerError where chat != nil && e.message.contains(/not an open agent session|no such session|has ended/) {
                // that chat's session ended (merged, reviewed or closed): carry on in a new chat
                begin(try await Server.shared.startRun(doc, prompt: text, options: options, session: "new"), options)
                say("That chat's session has ended, so this went to a new chat")
            }
        }
    }

    private func begin(_ run: AgentRun, _ options: ChatOptions) {
        guard run.session != current?.id else { return }
        let chat = Chat(session: run.session, runs: [], options: options)
        chats.insert(chat, at: 0)
        current = chat
        began(run, in: chat)
    }

    private func began(_ run: AgentRun, in chat: Chat) {
        chat.runs.append(run)
        chat.busy = true
        chats.sort { $0.last?.started_at ?? "" > $1.last?.started_at ?? "" }
        follow(chat)
    }

    func interrupt() async {
        guard let run = current?.live else { return say("Claude isn't working in this chat") }
        await attempt("Interrupt failed") {
            try await Server.shared.tellRun(run.id, "interrupt")
            say("Interrupted Claude's turn")
        }
    }

    /// "Fix it" under a failed build.
    func fix(_ item: ChatItem, in chat: Chat) async {
        guard case .note(_, _, let text?) = item.kind else { return }
        chat.dropFix(item.id)
        await fix(text, in: chat)
    }
    func fix(_ text: String, in chat: Chat) async {
        if current !== chat { open(chat) }
        await sendAsIs(text)
    }

    // ------------------------------------------------------------------ settings of a chat

    func set(model: String? = nil, effort: String? = nil) async {
        guard let chat = current else {
            if let model { draft.model = model }
            if let effort { draft.effort = effort }
            return
        }
        if let model { chat.options.model = model }
        if let effort { chat.options.effort = effort }
        var body: [String: any Sendable] = [:]
        if let model, !model.isEmpty { body["model"] = model }
        if let effort, !effort.isEmpty { body["effort"] = effort }
        guard let run = chat.live, !body.isEmpty else { return }
        await attempt("Could not switch") { try await Server.shared.tellRun(run.id, "model", body) }
    }

    /// Accept edits or manual. Switching to accept edits merges the turns that wait.
    func toggleAccept() async {
        let auto = !options.auto
        if let chat = current {
            guard await accept(auto, chat) else { return }
            chat.options.auto = auto
        } else { draft.auto = auto }
        say(auto ? "Accept edits: each turn merges into main" : "Manual: turns stay on the chat's branch for review")
    }

    private func accept(_ auto: Bool, _ chat: Chat) async -> Bool {
        guard let run = chat.last else { return true }
        do {
            if auto { await host?.saveForClaude() }
            try await Server.shared.setAccept(run.id, auto: auto)
            if auto {
                for r in chat.runs { chat.take(try await Server.shared.turns(r.id), of: r.id) }
                await load() // a clash with main starts a resolve run in this chat
                follow(chat)
            }
            return true
        } catch {
            say("Could not switch: \(error.localizedDescription)", error: true)
            return false
        }
    }

    func rename(_ title: String) async {
        guard let chat = current, let run = chat.last else { return say("No chat to rename: send a message first") }
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        await attempt("Rename failed") {
            try await Server.shared.tellRun(run.id, "title", ["title": title])
            for i in chat.runs.indices { chat.runs[i].title = title }
        }
    }

    // ------------------------------------------------------------------ turns

    func loadDiff(_ turn: ChatItem.Turn) async {
        guard let doc, diffs[turn.commit] == nil else { return }
        diffs[turn.commit] = try? await Server.shared.diff(doc, turn.commit + "^", turn.commit)
    }

    /// Keep: nothing waits with accept edits on. In manual mode the turns on the branch merge,
    /// and the chat stays manual.
    func keep(_ turn: ChatItem.Turn, in chat: Chat) async {
        if turn.status == .branch {
            let manual = !chat.options.auto // the reload after merging reads it from the server
            guard await accept(true, chat) else { return }
            if manual, let run = chat.last {
                await attempt("Merged, but the chat now accepts edits") {
                    try await Server.shared.setAccept(run.id, auto: false)
                    chat.options.auto = false
                }
            }
            say("Merged this chat's turns into main")
        }
        kept.insert(turn.commit)
    }

    func undo(_ turn: ChatItem.Turn, in chat: Chat) async {
        await attempt("Undo failed") {
            try await Server.shared.tellRun(turn.run, "turns/\(turn.turn)/revert")
            chat.update({ $0.commit == turn.commit }) { $0.status = .reverted; $0.resolve?.reviewed = true }
            say(turn.resolve.map { "Your text is back in \($0.paths.joined(separator: ", ")); Claude's clashing turn is undone too" } ?? "Undid turn \(turn.number) on main")
        }
    }

    func showDiff(_ turn: ChatItem.Turn) async {
        guard let doc else { return }
        await attempt("Diff failed") {
            let diff = if let d = diffs[turn.commit] { d } else { try await Server.shared.diff(doc, turn.commit + "^", turn.commit) }
            host?.showDiff("Turn \(turn.number)", diff, actions: [])
        }
    }

    /// The newest merged resolution, one not looked at first; from the chat on screen if it has one.
    private var latestResolution: (Chat, ChatItem.Turn)? {
        let all = ([current].compactMap(\.self) + chats.filter { $0 !== current }).flatMap { c in c.turns.reversed().filter { $0.resolve != nil && $0.status == .merged }.map { (c, $0) } }
        return all.first { $0.1.resolve?.reviewed == false } ?? all.first
    }

    func reviewResolution(_ turn: ChatItem.Turn? = nil, in chat: Chat? = nil) async {
        guard let doc, let (chat, turn) = turn.flatMap({ t in chat.map { ($0, t) } }) ?? latestResolution, let r = turn.resolve else {
            return say("No resolution to review: Claude hasn't had to merge its work with your edits")
        }
        await attempt("Review failed") {
            let diff = try await Server.shared.diff(doc, r.main, turn.commit)
            host?.showDiff("What Claude's merge changed in your text of \(r.paths.joined(separator: ", "))", diff, actions: [
                ("Show Claude's Version", false, { [weak self] in Task { await self?.showClashing(r) } }),
                ("Undo", true, { [weak self] in Task { await self?.undo(turn, in: chat) } }),
            ])
            if !r.reviewed {
                chat.update({ $0.commit == turn.commit }) { $0.resolve?.reviewed = true }
                try await Server.shared.tellRun(turn.run, "turns/\(turn.turn)/reviewed")
            }
        }
    }

    /// Claude's clashing version against your text, before the resolution.
    private func showClashing(_ r: ChatItem.Resolution) async {
        guard let doc else { return }
        await attempt("Diff failed") {
            host?.showDiff("Claude's clashing version of \(r.paths.joined(separator: ", ")), against your text", try await Server.shared.diff(doc, r.main, r.tip), actions: [])
        }
    }

    func undoResolution() async {
        guard let (chat, turn) = latestResolution else { return say("No resolution to undo") }
        await undo(turn, in: chat)
    }

    /// A chat whose turn clashes with main, or another agent's session: its whole diff, to merge or drop.
    func review(session id: String) async {
        guard let doc else { return }
        await attempt("Review failed") {
            guard let s = try await Server.shared.sessions(doc).first(where: { $0.id == id }), let tip = s.last_commit else { return say("Nothing committed in that session yet") }
            func act(_ how: String) -> @MainActor () -> Void { { [weak self] in Task { @MainActor in await self?.end(s, how) } } }
            host?.showDiff("\(s.identity) · \(s.branch)", try await Server.shared.diff(doc, s.base, tip), actions: [
                ("Merge", false, act(s.status == "review" ? "merge" : "end")), ("Discard", true, act("discard")),
            ])
        }
    }

    private func end(_ s: AgentSession, _ how: String) async {
        if how == "discard", await host?.confirm("Discard \(s.branch)?", "Its changes are lost.", button: "Discard") != true { return }
        await attempt(how == "discard" ? "Discard failed" : "Merge failed") {
            try await Server.shared.endSession(s.id, how)
            say(how == "discard" ? "Dropped \(s.branch)" : "Merged \(s.branch)")
        }
        await load()
    }
}
