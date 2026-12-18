// Documents as the server lists them, and the calls behind the home screen, history, boards
// and exports (the matching parts of src/main/api.ts and src/main/main.ts).

import Foundation

/// DocumentInfo in src/shared/types.ts.
struct DocumentInfo: Decodable, Identifiable, Equatable, Sendable {
    struct Build: Decodable, Equatable, Sendable {
        var commit: String
        var status: String
        var started_at: String
    }
    var id: String
    var slug: String
    var title: String
    var tags: [String]
    var engine: String
    var main: String
    var head: String?
    var updated_at: String
    var archived: Bool
    var last_editor: String?
    var last_build: Build?
    var last_good_build: Build?
    var packages: [String]
    var shell_escape: JSON?
    var ssh: String?
    /// "snippets", "class", or "document" (which older servers leave out).
    var kind: String?

    var engineName: String { ["lualatex": "LuaLaTeX", "xelatex": "XeLaTeX", "pdflatex": "pdfLaTeX"][engine] ?? engine }
}

/// A commit in a document's history: Version in src/shared/types.ts.
struct Version: Decodable, Equatable, Sendable, Identifiable {
    var commit: String
    var parents: [String]
    var author: String
    var agent: String?
    var message: String
    var time: String
    var tags: [String]
    /// It only changed snippet boards.
    var boards_only: Bool?
    var id: String { commit }
    /// The message's first line. One about Claude's turn may open with the marked-up selection
    /// that went along with the prompt, cut off at some length.
    var title: String {
        let line = message.split(separator: "\n").first.map(String.init) ?? ""
        guard let mark = line.range(of: "<editor_selection") else { return line }
        let end = message.range(of: "</preview_text>") ?? message.range(of: "</editor_selection>")
        let rest = end.map { message[$0.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        return line[..<mark.lowerBound] + (rest.split(separator: "\n").first.map(String.init) ?? "about a selection")
    }
    var who: String { agent.map { "\(author) · \($0)" } ?? author }
}

/// A row of the history list: runs of commits that only touched snippet boards fold into one
/// (foldHistory in src/shared/history.ts).
enum HistoryRow: Equatable, Identifiable {
    case commit(Version), boards([Version])

    var id: String {
        switch self {
        case .commit(let v): v.commit
        case .boards(let list): "boards " + list[0].commit
        }
    }

    static func fold(_ versions: [Version]) -> [HistoryRow] {
        var out: [HistoryRow] = [], run: [Version] = []
        func flush() {
            out += run.count >= 2 ? [.boards(run)] : run.map(HistoryRow.commit)
            run = []
        }
        for v in versions {
            if v.boards_only == true, v.tags.isEmpty { run.append(v); continue }
            flush()
            out.append(.commit(v))
        }
        flush()
        return out
    }

    /// The boards a folded run touched, from its messages ("Edit board lab-sweep").
    static func boards(in list: [Version]) -> [String] {
        list.reduce(into: []) { names, v in
            if let m = v.message.firstMatch(of: /\bboard ([a-z0-9-]+)/), !names.contains(String(m.1)) { names.append(String(m.1)) }
        }
    }
}

/// A session waiting on the home screen: work an agent has not handed in yet.
struct WaitingSession: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var document: String
    var slug: String
    var identity: String
    var branch: String
    var status: String
    var last_active_at: String

    /// The newest of each document and status. The server keeps a session active long after its
    /// agent has gone, so one that did nothing for half an hour is not working any more.
    static func current(_ all: [Self], now: Date = .now) -> [Self] {
        var seen = Set<[String]>()
        return all.sorted { $0.last_active_at > $1.last_active_at }
            .filter { $0.status == "review" || date($0.last_active_at).map { now.timeIntervalSince($0) < 1800 } ?? false }
            .filter { seen.insert([$0.document, $0.identity, $0.status]).inserted }
    }
}

/// Names for what leaves the app, as src/shared/names.ts has them.
enum Names {
    /// The friendly name without characters file systems refuse, or the slug.
    static func pdf(title: String, slug: String) -> String {
        var out = ""
        for c in title {
            switch c {
            case ":": out += " -"
            case "/", "\\", "|": out += "-"
            case "*", "?", "\"", "<", ">": break
            case let c where c.unicodeScalars.allSatisfy { $0.value < 32 || $0.value == 127 }: out += " "
            default: out.append(c)
            }
        }
        let trimmed = out.split(whereSeparator: \.isWhitespace).joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let name = String(trimmed.prefix(120)).trimmingCharacters(in: .whitespaces)
        return (name.isEmpty ? slug : name) + ".pdf"
    }

    static func isSlug(_ s: String) -> Bool { s.count <= 40 && s.wholeMatch(of: /[a-z0-9]([a-z0-9-]*[a-z0-9])?/) != nil }

    /// A server path made safe to join under a folder: no absolute paths, no "..".
    static func safe(_ path: String) -> String? {
        let parts = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).filter { $0 != "." }
        return parts.isEmpty || parts.contains("..") ? nil : parts.joined(separator: "/")
    }
}

extension Server {
    private func decode<T: Decodable>(_ data: Data) throws -> T { try JSONDecoder().decode(T.self, from: data) }
    private static func path(_ id: String) -> String { "/documents/\(API.escape(id))" }

    func documents(archived: Bool = false) async throws -> [DocumentInfo] {
        let all: [DocumentInfo] = try decode(await listDocuments(archived: archived))
        return all.sorted { $0.updated_at > $1.updated_at }
    }
    func document(_ id: String) async throws -> DocumentInfo { try decode(await need().document(id)) }

    func create(title: String, slug: String, template: String, engine: String) async throws -> DocumentInfo {
        var body: [String: any Sendable] = ["title": title, "template": template, "engine": engine]
        if !slug.isEmpty { body["slug"] = slug }
        return try await post("/documents", body)
    }
    @discardableResult func update(_ id: String, _ patch: [String: any Sendable]) async throws -> DocumentInfo {
        try decode(await send(Self.path(id), patch, method: "PATCH"))
    }
    func waiting(_ status: String) async throws -> [WaitingSession] { try await get("/sessions?status=\(status)") }
    func versions(_ id: String) async throws -> [Version] { try await get("\(Self.path(id))/versions?limit=50") }

    /// A new document with a local folder's files.
    func create(title: String, slug: String, engine: String, from folder: URL, main: String?) async throws -> DocumentInfo {
        let scan = try FolderScan(folder) // again: the folder may have changed since the form read it
        guard !scan.files.isEmpty else { throw ServerError(status: 0, message: "That folder has no files to copy") }
        let files = try scan.files.map { TarEntry(path: $0.path, data: try Data(contentsOf: folder.appending(path: $0.path))) }
        let doc = try await create(title: title, slug: slug, template: "empty", engine: engine)
        let (commit, entries) = try await need().archive(doc.id)
        let keep = Set(files.map(\.path))
        let gone = entries.map(\.path).filter { !keep.contains($0) && !$0.hasPrefix(".texdojo/") }
        _ = try await need().putFiles(doc.id, base: commit ?? doc.head ?? "", files: files, deleted: gone, message: "Copy of the local folder \(folder.lastPathComponent)")
        if let main, main != doc.main { try await update(doc.id, ["main": main]) }
        return try await document(doc.id)
    }

    /// The document's files as the server has them, with `unsaved` text on top, for an export.
    func source(_ id: String, unsaved: [String: String]) async throws -> [TarEntry] {
        var files = Dictionary(try await need().archive(id).entries.map { ($0.path, $0.data) }, uniquingKeysWith: { $1 })
        for (path, text) in unsaved { files[path] = Data(text.utf8) }
        return files.compactMap { path, data in path.hasPrefix(".texdojo/") ? nil : Names.safe(path).map { TarEntry(path: $0, data: data) } }.sorted { $0.path < $1.path }
    }

    /// Adds local files to a document as one commit, or to a chat's own working copy.
    func add(_ files: [TarEntry], to id: String, session: String?) async throws {
        if let session {
            _ = try await need().request("/sessions/\(API.escape(session))/files", method: "PUT", type: "application/gzip", body: Gzip.pack(Tar.write(files)))
            return
        }
        let head = try await document(id).head ?? ""
        _ = try await need().putFiles(id, base: head, files: files, message: files.count == 1 ? "Add \(files[0].path)" : "Add \(files.count) files")
    }

    /// Appends to a file of another document, as one commit on its head.
    func append(_ id: String, path: String, text: String) async throws -> Data {
        guard let path = Names.safe(path) else { throw ServerError(status: 0, message: "\(path) is not a file name in a document") }
        let (commit, entries) = try await need().archive(id)
        let now = entries.first { $0.path == path }.map { String(decoding: $0.data, as: UTF8.self) } ?? ""
        return try await need().putFiles(id, base: commit ?? "", files: [TarEntry(path: path, data: Data(Self.appended(text, to: now).utf8))], message: "Add a snippet to \(path)")
    }
    /// One blank line between what is there and what comes after it.
    static func appended(_ text: String, to now: String) -> String {
        let gap = now.isEmpty || now.hasSuffix("\n\n") ? "" : now.hasSuffix("\n") ? "\n" : "\n\n"
        return now + gap + text.replacing(/\s+$/, with: "") + "\n"
    }

    // ------------------------------------------------------------------ pages

    /// The newest PDF, for a thumbnail or an export.
    /// The PDF of the newest version, or of the last one that built: an edit since has none.
    func pdf(_ doc: DocumentInfo) async throws -> Data? {
        if let now = try await found("\(Self.path(doc.id))/pdf") { return now }
        guard let built = doc.last_good_build?.commit else { return nil }
        return try await found("\(Self.path(doc.id))/pdf?rev=\(API.escape(built))")
    }

    /// One snippet's cropped page, of a board's last build when one is named.
    func snippetPDF(_ id: String, page: Int, board: String?) async throws -> Data {
        try await raw(Self.path(id) + (board.map { "/boards/\(API.escape($0))" } ?? "/snippets") + "/pdf?page=\(page)")
    }

    /// A board's last build, or nil when it has none.
    func boardOutputs(_ id: String, _ name: String) async throws -> BuildOutputs? {
        struct Build: Decodable { var commit: String }
        let base = "\(Self.path(id))/boards/\(API.escape(name))"
        guard let snippets = try await found("\(base)/build") else { return nil }
        let rev = "?rev=\(API.escape((try decode(snippets) as Build).commit))"
        async let pdf = found("\(base)/pdf\(rev)")
        async let synctex = found("\(base)/synctex\(rev)")
        return try await BuildOutputs(pdf: pdf, synctex: synctex.map { (try? Gzip.unpack($0)) ?? $0 }, snippets: snippets)
    }
}

/// What a snippet build says about its pages: SnippetBuild in src/shared/types.ts.
struct SnippetReport: Decodable, Equatable {
    struct Problem: Decodable, Equatable {
        var file: String
        var line: Int
        var message: String
    }
    struct Snippet: Decodable, Equatable { var errors: [Problem] }
    var snippets: [Snippet]
    var errors: [Problem]

    init?(_ data: Data?) {
        guard let data, let read = try? JSONDecoder().decode(Self.self, from: data) else { return nil }
        self = read
    }
    /// "2 variants have errors", or nil when all is well.
    func trouble(_ noun: String) -> String? {
        let bad = snippets.count { !$0.errors.isEmpty }
        if bad > 0 { return "\(bad) \(noun)\(bad > 1 ? "s have" : " has") errors (shown under \(bad > 1 ? "them" : "it"))" }
        return errors.isEmpty ? nil : "the setup has errors (shown above the first one)"
    }
}
