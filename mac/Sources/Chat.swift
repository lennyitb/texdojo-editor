// Claude's chats: the server's runs and their events, folded into what the transcript shows.
// A port of src/renderer/chat.ts. A chat is one session on the server (its own branch) and
// one or more runs in it; every live run is followed, also one that is not on screen.

import Foundation

/// Any JSON value: run events carry Agent SDK messages as they came.
enum JSON: Decodable, Equatable, Sendable {
    case null, bool(Bool), number(Double), string(String), array([JSON]), object([String: JSON])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([JSON].self) { self = .array(v) }
        else { self = .object(try c.decode([String: JSON].self)) }
    }

    subscript(_ key: String) -> JSON { if case .object(let o) = self { o[key] ?? .null } else { .null } }
    var string: String? { if case .string(let s) = self { s } else { nil } }
    var int: Int? { if case .number(let n) = self { Int(exactly: n) } else { nil } }
    var bool: Bool? { if case .bool(let b) = self { b } else { nil } }
    var array: [JSON]? { if case .array(let a) = self { a } else { nil } }
    var strings: [String] { array?.compactMap(\.string) ?? [] }

    /// As JSON text again, for a tool call's input.
    var text: String {
        func plain(_ v: JSON) -> Any {
            switch v {
            case .null: NSNull()
            case .bool(let b): b
            case .number(let n): Int(exactly: n) ?? n as Any
            case .string(let s): s
            case .array(let a): a.map(plain)
            case .object(let o): o.mapValues(plain)
            }
        }
        let data = try? JSONSerialization.data(withJSONObject: plain(self), options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes])
        return data.map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
}

/// AgentRun in src/shared/types.ts.
struct AgentRun: Decodable, Equatable, Sendable, Identifiable {
    struct Usage: Decodable, Equatable, Sendable {
        var calls: Int
        var input_tokens: Int
        var output_tokens: Int
        var cache_read_tokens: Int
        var cache_write_tokens: Int
        var cost_usd: Double
    }
    var id: String
    var session: String
    var model: String
    var effort: String?
    var accept: String
    var status: String
    var prompt: String
    var title: String?
    var usage: Usage?
    var started_at: String
    var ended_at: String?

    var isLive: Bool { ["queued", "starting", "running"].contains(status) }
}

struct RunTurn: Decodable, Sendable {
    var turn: Int
    var commit: String
    var status: String
    var reviewed: Bool?
}

/// A session of the document (Session in src/shared/types.ts): a chat's, or another agent's.
struct AgentSession: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var identity: String
    var branch: String
    var base: String
    var last_commit: String?
    var status: String
    var last_active_at: String
    var note: String?
}

struct ChatItem: Identifiable, Equatable {
    enum TurnStatus: String { case branch, merged, conflict, reverted, deferred }
    struct Tool: Equatable, Identifiable {
        var id: String
        var name: String
        var summary: String
        var input: JSON
        var result: String?
        var failed = false
    }
    /// Claude merged your edits with its clashing turn: your main line, and its version before.
    struct Resolution: Equatable {
        var main: String
        var tip: String
        var paths: [String]
        var reviewed = false
    }
    struct Turn: Equatable {
        var run: String
        /// Counted in its run, as the server does, and across the chat.
        var turn: Int
        var number: Int
        var commit: String
        var build: String?
        var status = TurnStatus.branch
        var paths: [String] = []
        var resolve: Resolution?
    }
    enum Kind: Equatable {
        case user(String)
        case text(String)
        /// The tool calls between two pieces of text.
        case tools([Tool])
        case turn(Turn)
        /// `fix` is what "Fix it" sends, for a failed build Claude was not told about.
        case note(String, isError: Bool, fix: String?)
    }
    let id: Int
    var kind: Kind

    var turn: Turn? { if case .turn(let t) = kind { t } else { nil } }
}

/// What a run's event asks of the app, beyond the transcript.
enum ChatEffect: Equatable { case resolved, done }

@MainActor @Observable final class Chat: Identifiable {
    nonisolated let id: String
    var runs: [AgentRun]
    private(set) var items: [ChatItem] = []
    /// Claude is in a turn.
    var busy = false
    var options: ChatOptions
    /// Last event seen, by run.
    @ObservationIgnored var seen: [String: Int] = [:]
    @ObservationIgnored private var turnsSeen: [String: Int] = [:]
    @ObservationIgnored private var resolving: ChatItem.Resolution?
    /// Files the turn in progress has written to.
    private(set) var touched: Set<String> = []

    init(session: String, runs: [AgentRun], options: ChatOptions? = nil) {
        id = session
        self.runs = runs
        let last = runs.last
        self.options = options ?? ChatOptions(model: last?.model ?? "", effort: last?.effort ?? "", auto: last?.accept != "manual")
    }

    var last: AgentRun? { runs.last }
    var live: AgentRun? { runs.last.flatMap { $0.isLive ? $0 : nil } }
    var isWorking: Bool { busy || live.map { $0.status != "running" } == true }
    /// Claude's title (or the one it was renamed to), else the first line of the first prompt.
    var title: String { runs.lazy.compactMap(\.title).first ?? firstLine(runs.first?.prompt ?? "New chat") }
    var turns: [ChatItem.Turn] { items.compactMap(\.turn) }
    func turns(in run: String) -> Int { turnsSeen[run] ?? 0 }

    /// The chat's state in words, and whether it needs a look.
    var state: (text: String, warns: Bool) {
        guard let last else { return ("new", false) }
        if last.isLive { return (last.status == "queued" ? "queued" : isWorking ? "working" : "waiting for you", false) }
        if turns.contains(where: { $0.status == .conflict }) { return ("conflict, needs review", true) }
        switch last.status {
        case "limit": return ("hit a limit", true)
        case "failed": return ("failed", true)
        case let s: return (s, false)
        }
    }

    private func add(_ kind: ChatItem.Kind) { items.append(ChatItem(id: items.count, kind: kind)) }
    private func note(_ text: String, error: Bool = false, fix: String? = nil) { add(.note(text, isError: error, fix: fix)) }

    /// Changes the newest turn that matches.
    func update(_ which: (ChatItem.Turn) -> Bool, _ change: (inout ChatItem.Turn) -> Void) {
        guard let i = items.lastIndex(where: { $0.turn.map(which) == true }), case .turn(var t) = items[i].kind else { return }
        change(&t)
        items[i].kind = .turn(t)
    }
    private func updateAll(_ which: (ChatItem.Turn) -> Bool, _ change: (inout ChatItem.Turn) -> Void) {
        for i in items.indices {
            guard case .turn(var t) = items[i].kind, which(t) else { continue }
            change(&t)
            items[i].kind = .turn(t)
        }
    }

    /// Takes the "Fix it" off a note once it was sent.
    func dropFix(_ id: Int) {
        if case .note(let text, let isError, _) = items[id].kind { items[id].kind = .note(text, isError: isError, fix: nil) }
    }

    func take(_ turns: [RunTurn], of run: String) {
        for t in turns {
            update({ $0.run == run && $0.turn == t.turn }) {
                $0.status = ChatItem.TurnStatus(rawValue: t.status) ?? $0.status
                if let reviewed = t.reviewed { $0.resolve?.reviewed = reviewed }
            }
        }
    }

    /// Folds one event in, as applyEvent in src/renderer/chat.ts does.
    @discardableResult func apply(_ e: JSON, run: String) -> ChatEffect? {
        switch e["type"].string {
        case "user":
            add(.user(e["text"].string ?? ""))
            busy = true
        case "sdk":
            message(e["message"])
        case "notice":
            guard e["kind"].string == "build_failed" else { return nil }
            let text = e["text"].string ?? "A build failed"
            let told = e["told_claude"].bool == true
            note(told ? "\(text) (Claude was told)" : text, error: true, fix: told ? nil : "\(text) Please fix it and build again.")
        case "turn_end":
            busy = false
            touched = []
            if e["interrupted"].bool == true { note("Interrupted") }
        case "commit":
            let n = (turnsSeen[run] ?? 0) + 1
            turnsSeen[run] = n
            add(.turn(.init(run: run, turn: n, number: turns.count + 1, commit: e["commit"].string ?? "", resolve: resolving)))
            resolving = nil
        case "build":
            let commit = e["commit"].string, status = e["status"].string
            if status != "started" { update({ $0.commit == commit }) { $0.build = status } }
        case "merge": merged(e, run)
        case "resolve": return resolve(e)
        case "revert":
            let n = e["turn"].int
            update({ $0.run == run && $0.turn == n }) { $0.status = .reverted }
        case "limit": note("Stopped at the run's \(e["limit"].string ?? "") limit", error: true)
        case "title":
            let title = e["title"].string
            for i in runs.indices { runs[i].title = title?.isEmpty == false ? title : nil }
        case "error": note(e["message"].string ?? "error", error: true)
        case "done":
            busy = false
            if let s = e["status"].string, s != "done" { note("Run \(s)", error: s == "failed") }
            return .done
        default: break
        }
        return nil
    }

    /// An Agent SDK message: Claude's text and tool calls, or the tools' results. Thinking stays hidden.
    private func message(_ m: JSON) {
        for b in m["message"]["content"].array ?? [] {
            switch (m["type"].string, b["type"].string) {
            case ("assistant", "text"):
                if let t = b["text"].string, !t.allSatisfy(\.isWhitespace) { add(.text(t)) }
            case ("assistant", "tool_use"):
                let name = b["name"].string ?? "", input = b["input"]
                let tool = ChatItem.Tool(id: b["id"].string ?? "", name: name, summary: toolSummary(name, input), input: input)
                if let i = items.indices.last, case .tools(let list) = items[i].kind { items[i].kind = .tools(list + [tool]) } else { add(.tools([tool])) }
                if writingTools.contains(name), let path = input["file_path"].string { touched.insert(inDocument(path)) }
            case ("user", "tool_result"):
                let id = b["tool_use_id"].string
                for i in items.indices.reversed() {
                    guard case .tools(var list) = items[i].kind, let j = list.firstIndex(where: { $0.id == id }) else { continue }
                    list[j].result = b["content"].string ?? b["content"].array?.compactMap { $0["text"].string }.joined() ?? ""
                    list[j].failed = b["is_error"].bool == true
                    items[i].kind = .tools(list)
                    break
                }
            default: break
            }
        }
    }

    private func merged(_ e: JSON, _ run: String) {
        switch e["status"].string {
        case "merged":
            let numbers = e["turns"].array?.compactMap(\.int) ?? []
            updateAll({ $0.run == run && (numbers.isEmpty ? $0.status != .reverted : numbers.contains($0.turn)) }) { $0.status = .merged }
        case "conflict": update({ $0.run == run }) { $0.status = .conflict; $0.paths = e["paths"].strings }
        case "deferred": update({ $0.run == run }) { $0.status = .deferred }
        case "error": note("Could not merge: \(e["message"].string ?? "")", error: true)
        default: break
        }
    }

    private func resolve(_ e: JSON) -> ChatEffect? {
        let paths = e["paths"].strings.joined(separator: ", ")
        switch e["status"].string {
        case "queued": note("You changed the same lines of \(paths) during this turn. Claude resolves the clash next, keeping your text where the two disagree.")
        case "started":
            // on the resolve run itself; the clashing run names it with `run` instead
            guard e["run"] == .null else { return nil }
            resolving = .init(main: e["main"].string ?? "", tip: e["tip"].string ?? "", paths: e["paths"].strings)
            busy = true
            note("Resolving the clash with your edits in \(paths)\((e["attempt"].int ?? 1) > 1 ? " (second try)" : "")…")
        case "merged":
            // the clashing turns went into main with the resolution
            updateAll({ $0.status == .conflict }) { $0.status = .merged }
            return .resolved
        case "failed":
            resolving = nil
            note("Claude left conflict markers in \(paths)", error: true)
        case "gave_up": note("Claude couldn't resolve the clash in \(paths) after two tries: the turn waits for review", error: true)
        case "error": note("Could not start resolving the clash: \(e["message"].string ?? "")", error: true)
        default: break
        }
        return nil
    }
}

struct ChatOptions: Equatable {
    var model = ""
    var effort = ""
    /// Accept edits: each turn merges into main. Otherwise turns wait on the chat's branch.
    var auto = true
    var accept: String { auto ? "auto" : "manual" }
}

// ------------------------------------------------------------------ words

/// Tools that write a file, whose path shows which files a running turn touches.
private let writingTools: Set = ["Write", "Edit", "MultiEdit", "NotebookEdit"]
private func inDocument(_ path: String) -> String { path.hasPrefix("/work/") ? String(path.dropFirst(6)) : path }
private func count(_ n: Int, _ one: String) -> String { "\(n) \(one)\(n == 1 ? "" : "s")" }

/// One line saying what a tool call does.
func toolSummary(_ name: String, _ input: JSON) -> String {
    func s(_ k: String) -> String { input[k].string ?? "" }
    let what = switch name {
    case "Bash": String(s("command").prefix { $0 != "\n" })
    case "Read", "Write", "Edit", "MultiEdit", "NotebookEdit": s("file_path").isEmpty ? s("notebook_path") : s("file_path")
    case "Grep", "Glob": s("pattern") + (s("path").isEmpty ? "" : " in \(s("path"))")
    case "WebSearch": s("query")
    case "TodoWrite": count(input["todos"].array?.count ?? 0, "item")
    case "Task", "Agent": s("description")
    default: input == .null || input == .object([:]) ? "" : input.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
    let short = inDocument(what)
    return short.count > 140 ? short.prefix(139) + "…" : short
}

/// Several tool calls in one line: "Read 3 files, edited main.tex, ran 2 commands".
func activitySummary(_ tools: [ChatItem.Tool]) -> String {
    func files(_ names: Set<String>) -> [String] {
        Set(tools.filter { names.contains($0.name) }.map { ($0.summary as NSString).lastPathComponent }).sorted()
    }
    func calls(_ names: Set<String>) -> Int { tools.count { names.contains($0.name) } }
    let read = files(["Read"]), edited = files(writingTools)
    let ran = calls(["Bash"]), searched = calls(["Grep", "Glob"]), web = calls(["WebSearch", "WebFetch"])
    let other = tools.count - calls(writingTools.union(["Read", "Bash", "Grep", "Glob", "WebSearch", "WebFetch"]))
    var parts: [String] = []
    if !read.isEmpty { parts.append("read " + (read.count == 1 ? read[0] : count(read.count, "file"))) }
    if !edited.isEmpty { parts.append("edited " + (edited.count <= 2 ? edited.joined(separator: ", ") : count(edited.count, "file"))) }
    if ran > 0 { parts.append("ran " + count(ran, "command")) }
    if searched > 0 { parts.append("searched " + count(searched, "time")) }
    if web > 0 { parts.append("looked up " + count(web, "page")) }
    if other > 0 { parts.append(count(other, "other step")) }
    let s = parts.joined(separator: ", ")
    return s.prefix(1).uppercased() + s.dropFirst()
}

func firstLine(_ message: String) -> String {
    let text = SourceSelection.split(message).text
    let line = text.split(separator: "\n").lazy.map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
    return line.count > 80 ? line.prefix(79) + "…" : line
}

func date(_ iso: String) -> Date? { (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)) ?? (try? Date.ISO8601FormatStyle().parse(iso)) }

/// "3 min", "2 h", or a date.
func age(_ iso: String) -> String {
    guard let date = date(iso) else { return "" }
    let s = -date.timeIntervalSinceNow
    if s < 45 { return "just now" }
    if s < 3600 { return "\(Int((s / 60).rounded())) min" }
    if s < 86400 { return "\(Int((s / 3600).rounded())) h" }
    return date.formatted(.dateTime.month(.abbreviated).day())
}

/// The editor's visual selection, which goes ahead of a message in an <editor_selection> block
/// (withSelection and splitSelection in src/renderer/chat.ts). Lines are 1-based. A range picked
/// in the PDF and placed only approximately says approximate="true", and a <preview_text> block
/// after it carries the text selected in the PDF.
struct SourceSelection: Decodable, Equatable {
    var file: String
    var from: Int
    var to: Int
    var text: String
    var unsaved: Bool
    var approximate: Bool? = nil
    var pdfText: String? = nil

    static func label(_ file: String, _ from: Int, _ to: Int, approximate: Bool = false) -> String {
        (to > from ? "\(file) · lines \(from)–\(to)" : "\(file) · line \(from)") + (approximate ? " (approximate)" : "")
    }

    private static let close = "\n</editor_selection>\n\n"
    private static let pdfOpen = "<preview_text>\n"
    private static let pdfClose = "\n</preview_text>\n\n"

    func ahead(of message: String) -> String {
        let name = file.reduce(into: "") { out, c in
            if "&\"<>".contains(c), let v = c.asciiValue { out += "&#\(v);" } else { out.append(c) }
        }
        let rough = approximate == true
        let trim = { (t: String) in t.hasSuffix("\n") ? String(t.dropLast()) : t }
        let pdf = rough && !(pdfText ?? "").isEmpty ? Self.pdfOpen + trim(pdfText!) + Self.pdfClose : ""
        return "<editor_selection file=\"\(name)\" lines=\"\(from)-\(to)\"\(unsaved ? " unsaved=\"true\"" : "")\(rough ? " approximate=\"true\"" : "")>\n\(trim(text))\(Self.close)\(pdf)\(message)"
    }

    static func split(_ message: String) -> (selection: SourceSelection?, text: String) {
        guard let open = message.prefixMatch(of: /<editor_selection file="([^"]*)" lines="(\d+)-(\d+)"( unsaved="true")?( approximate="true")?>\n/),
              let end = message.range(of: close, range: message.index(before: open.range.upperBound)..<message.endIndex) else { return (nil, message) }
        let file = String(open.1).replacing(/&#(\d+);/) { UInt32($0.1).flatMap(Unicode.Scalar.init).map(String.init) ?? "" }
        let body = end.lowerBound < open.range.upperBound ? "" : String(message[open.range.upperBound..<end.lowerBound])
        var sel = SourceSelection(file: file, from: Int(open.2) ?? 0, to: Int(open.3) ?? 0, text: body, unsaved: open.4 != nil)
        var rest = String(message[end.upperBound...])
        if open.5 != nil {
            sel.approximate = true
            if rest.hasPrefix(pdfOpen), let e = rest.range(of: pdfClose, range: rest.index(rest.startIndex, offsetBy: pdfOpen.count - 1)..<rest.endIndex) {
                let start = rest.index(rest.startIndex, offsetBy: pdfOpen.count)
                sel.pdfText = e.lowerBound < start ? "" : String(rest[start..<e.lowerBound])
                rest = String(rest[e.upperBound...])
            }
        }
        return (sel, rest)
    }
}
