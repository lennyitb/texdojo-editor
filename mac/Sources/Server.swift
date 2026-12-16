// The TeX dojo server: the HTTP API (a port of src/main/api.ts) and the open documents'
// files (openDoc and save in src/main/main.ts). The token stays here; the web view never sees it.

import Foundation
import Synchronization

struct ServerError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
}

/// A build's stream (StreamEvent in src/shared/types.ts).
enum BuildEvent: Decodable, Equatable, Sendable {
    case log(String), done(exit: Int?), error(String), other

    private enum Keys: CodingKey { case type, text, exit_code, message }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "log": self = .log(try c.decode(String.self, forKey: .text))
        case "done": self = .done(exit: try c.decodeIfPresent(Int.self, forKey: .exit_code))
        case "error": self = .error(try c.decode(String.self, forKey: .message))
        default: self = .other
        }
    }
}

/// A document's change feed (DocEvent in src/shared/types.ts).
enum DocEvent: Decodable, Equatable, Sendable {
    struct By: Decodable, Equatable, Sendable {
        var name: String?
        var agent: Bool?
        /// The chat it came from.
        var session: String?
    }
    struct Build: Decodable, Equatable, Sendable {
        var build_id: String
        var commit: String
        var status: String
        var by: By?
        /// False for a chat's turn that is still on its own branch.
        var on_main: Bool?
        /// The first TeX error of a build that did not pass.
        var error: String?
    }
    case head(commit: String?, editor: String?)
    case build(Build)
    /// Someone built a snippet board.
    case board(name: String)
    case view(page: Int?, board: String?, by: By)
    case other

    private enum Keys: CodingKey { case type, commit, editor, by, page, board, name }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "head": self = .head(commit: try c.decodeIfPresent(String.self, forKey: .commit), editor: try c.decodeIfPresent(String.self, forKey: .editor))
        case "build": self = .build(try Build(from: decoder))
        case "view": self = .view(page: try c.decodeIfPresent(Int.self, forKey: .page), board: try c.decodeIfPresent(String.self, forKey: .board), by: try c.decode(By.self, forKey: .by))
        case "board": self = .board(name: try c.decode(String.self, forKey: .name))
        default: self = .other
        }
    }
}

/// The latest build's files, as the PDF page and the log view use them.
struct BuildOutputs: Sendable {
    var pdf: Data?
    var synctex: Data?
    var log: String?
    var snippets: Data?
}

/// Plain HTTP calls.
struct API: Sendable {
    let base: String
    private let token: String
    private let session: URLSession

    init(_ login: Login) {
        base = login.url.replacing(/\/+$/, with: "")
        token = login.token
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        session = URLSession(configuration: config)
    }

    static func escape(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? s
    }

    func request(_ path: String, method: String = "GET", type: String? = nil, body: Data? = nil, timeout: TimeInterval = 60) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: base + path) else { throw ServerError(status: 0, message: "Not a server address: \(base)") }
        var r = URLRequest(url: url, timeoutInterval: timeout)
        r.httpMethod = method
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let type { r.setValue(type, forHTTPHeaderField: "Content-Type") }
        r.httpBody = body
        let (data, response) = try await session.data(for: r)
        guard let http = response as? HTTPURLResponse else { throw ServerError(status: 0, message: "Not an HTTP answer") }
        guard 200..<300 ~= http.statusCode else {
            let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let message = said?["error"] as? String ?? "\(http.statusCode) \(HTTPURLResponse.localizedString(forStatusCode: http.statusCode))"
            throw ServerError(status: http.statusCode, message: message)
        }
        return (data, http)
    }

    /// A streamed answer's lines (ndjson). Throws after `silence` seconds with nothing.
    func lines(_ path: String, post body: Data? = nil, silence: TimeInterval, _ line: @Sendable (Data) async throws -> Void) async throws {
        guard let url = URL(string: base + path) else { throw ServerError(status: 0, message: "Not a server address: \(base)") }
        var r = URLRequest(url: url, timeoutInterval: silence)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = body
        }
        let (bytes, response) = try await session.bytes(for: r)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard 200..<300 ~= status else {
            var data = Data()
            for try await b in bytes.prefix(4096) { data.append(b) }
            let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw ServerError(status: status, message: said?["error"] as? String ?? "\(status) \(HTTPURLResponse.localizedString(forStatusCode: status))")
        }
        for try await text in bytes.lines { try await line(Data(text.utf8)) }
    }

    /// A file of the latest build, or nil when it has none.
    func output(_ id: String, _ path: String) async throws -> Data? {
        do { return try await request("/documents/\(Self.escape(id))/output/\(path.split(separator: "/").map { Self.escape(String($0)) }.joined(separator: "/"))").0 } catch let e as ServerError where e.status == 404 { return nil }
    }

    func whoami() async throws -> String {
        struct Me: Decodable { var name: String }
        return try JSONDecoder().decode(Me.self, from: await request("/whoami").0).name
    }

    func listDocuments(query: String? = nil, archived: Bool = false) async throws -> Data {
        var items: [String] = []
        if let query, !query.isEmpty { items.append("q=\(Self.escape(query))") }
        if archived { items.append("archived=true") }
        return try await request("/documents" + (items.isEmpty ? "" : "?" + items.joined(separator: "&"))).0
    }

    func document(_ id: String) async throws -> Data {
        try await request("/documents/\(Self.escape(id))").0
    }

    func archive(_ id: String) async throws -> (commit: String?, entries: [TarEntry]) {
        try await archive(at: "/documents/\(Self.escape(id))/archive")
    }
    func archive(at path: String) async throws -> (commit: String?, entries: [TarEntry]) {
        let (data, http) = try await request(path)
        return (http.value(forHTTPHeaderField: "x-texdojo-commit"), try Tar.read(Gzip.unpack(data)))
    }

    /// One commit on main. `merge` lets the server merge a save from an older version.
    func putFiles(_ id: String, base: String, files: [TarEntry], deleted: [String] = [], message: String?, autosave: Bool = false) async throws -> Data {
        var sync: [String: Any] = ["base": base, "delete": deleted, "autosave": autosave, "merge": true]
        if let message { sync["message"] = message }
        let first = TarEntry(path: ".texdojo/sync.json", data: try JSONSerialization.data(withJSONObject: sync))
        let body = try Gzip.pack(Tar.write([first] + files))
        return try await request("/documents/\(Self.escape(id))/files", method: "PUT", type: "application/gzip", body: body).0
    }
}

/// The connection and the open documents. Answers are JSON, in the shapes of src/shared/types.ts.
actor Server {
    static let shared = Server()

    private var api: API?
    private var connection: [String: any Sendable] = ["url": "", "connected": false]
    private var connecting: Task<Void, Never>?
    /// Per open document: the commit its files came from, and their bytes at that commit.
    private var opened: [String: (base: String, files: [String: Data])] = [:]

    init(_ api: API? = nil) { self.api = api }

    /// Connects once; later callers wait for the same attempt. A failed one is tried again.
    private func connect() async {
        if api != nil { return }
        if connecting == nil { connecting = Task { await self.attempt() } }
        await connecting?.value
        connecting = nil
    }

    /// Where the login in use came from.
    private(set) var source: Login.Source?

    private func attempt() async {
        guard let (login, source) = Login.find() else {
            connection = ["url": "", "connected": false, "error": "Not signed in"]
            return
        }
        self.source = source
        let a = API(login)
        do {
            let name = try await a.whoami()
            api = a
            connection = ["url": a.base, "connected": true, "name": name]
        } catch {
            connection = ["url": a.base, "connected": false, "error": error.localizedDescription]
        }
    }

    func need() async throws -> API {
        await connect()
        if let api { return api }
        throw ServerError(status: 0, message: connection["error"] as? String ?? "Not connected to a TeX dojo server")
    }

    /// A JSON call by path, for the features that keep their own endpoints in an extension.
    func get<T: Decodable & Sendable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: await need().request(path).0)
    }
    func post<T: Decodable & Sendable>(_ path: String, _ body: [String: any Sendable] = [:]) async throws -> T {
        try JSONDecoder().decode(T.self, from: await send(path, body))
    }
    func send(_ path: String, _ body: [String: any Sendable] = [:], method: String = "POST") async throws -> Data {
        try await send(path, json: JSONSerialization.data(withJSONObject: body), method: method)
    }
    func send(_ path: String, json: Data? = nil, method: String = "POST") async throws -> Data {
        try await need().request(path, method: method, type: json == nil ? nil : "application/json", body: json).0
    }
    func raw(_ path: String) async throws -> Data { try await need().request(path).0 }
    /// nil where the server has nothing there (yet).
    func found(_ path: String) async throws -> Data? {
        do { return try await raw(path) } catch let e as ServerError where e.status == 404 { return nil }
    }

    struct Status: Sendable {
        var url: String
        var name: String?
        var error: String?
        var source: Login.Source?
    }

    func status() async -> Status {
        await connect()
        return Status(url: connection["url"] as? String ?? "", name: connection["name"] as? String, error: connection["error"] as? String, source: source)
    }

    /// Checks the token with the server, then keeps it in the Keychain.
    func signIn(url: String, token: String) async throws {
        let login = Login(url: Login.address(url), token: token.trimmingCharacters(in: .whitespacesAndNewlines))
        let a = API(login)
        let name = try await a.whoami()
        try Keychain.app.save(login)
        api = a
        source = .keychain
        connection = ["url": a.base, "connected": true, "name": name]
    }

    /// Forgets the Keychain's login. One from the command line, if there is one, is used again.
    func signOut() {
        Keychain.app.delete()
        api = nil
        source = nil
        connection = ["url": "", "connected": false]
    }

    func connectionJSON() async throws -> Data {
        await connect()
        return try JSONSerialization.data(withJSONObject: connection)
    }

    func listDocuments(query: String? = nil, archived: Bool = false) async throws -> Data {
        try await need().listDocuments(query: query, archived: archived)
    }

    /// OpenedDocument: the document, its commit, its text files and the names of the others.
    func open(_ id: String) async throws -> (id: String, json: Data) {
        let a = try await need()
        let raw = try await a.document(id)
        guard let doc = try JSONSerialization.jsonObject(with: raw) as? [String: Any], let docID = doc["id"] as? String else {
            throw ServerError(status: 0, message: "The server's answer is not a document")
        }
        let head = doc["head"] as? String
        let (commit, entries) = try await a.archive(docID)
        let base = commit ?? head ?? ""
        let files = Dictionary(entries.map { ($0.path, $0.data) }, uniquingKeysWith: { $1 })
        opened[docID] = (base, files)
        var text: [String: String] = [:]
        var binary: [String] = []
        for (path, data) in files {
            if let t = Self.text(path, data) { text[path] = t } else { binary.append(path) }
        }
        // parsed again: the first copy does not outlive the await above
        let answer: [String: Any] = ["doc": try JSONSerialization.jsonObject(with: raw), "commit": base, "text": text, "binary": binary.sorted()]
        return (docID, try JSONSerialization.data(withJSONObject: answer))
    }

    /// SaveResult. Files the server already has are left out; with nothing else, no commit is made.
    func save(_ id: String, files: [String: String], deleted: [String], message: String?, autosave: Bool) async throws -> Data {
        let a = try await need()
        guard let was = opened[id] else { throw ServerError(status: 0, message: "Document is not open") }
        let changed = files.map { TarEntry(path: $0.key, data: Data($0.value.utf8)) }
            .filter { was.files[$0.path] != $0.data }
            .sorted { $0.path < $1.path }
        let gone = deleted.filter { was.files[$0] != nil }
        if changed.isEmpty, gone.isEmpty {
            return try JSONSerialization.data(withJSONObject: ["commit": was.base, "committed": false, "written": [String](), "deleted": [String]()] as [String: Any])
        }
        let answer = try await a.putFiles(id, base: was.base, files: changed, deleted: gone, message: message, autosave: autosave)
        struct Saved: Decodable { var commit: String }
        let commit = try JSONDecoder().decode(Saved.self, from: answer).commit
        var now = opened[id] ?? was
        for e in changed { now.files[e.path] = e.data }
        for p in gone { now.files[p] = nil }
        now.base = commit
        opened[id] = now
        return answer
    }

    func close(_ id: String) { opened[id] = nil }

    /// A file's bytes as the open document has them, for what the editor does not hold.
    func file(_ id: String, _ path: String) -> Data? { opened[id]?.files[path] }

    /// The text files as the server has them, which is what a build starting now reads.
    func sources(_ id: String) -> Data {
        var text: [String: String] = [:]
        for (path, data) in opened[id]?.files ?? [:] where !path.hasPrefix(".texdojo/") { text[path] = Self.text(path, data) }
        return (try? JSONSerialization.data(withJSONObject: text)) ?? Data("{}".utf8)
    }

    /// Builds main, or one snippet board, and reports the log as it comes.
    func build(_ id: String, board: String? = nil, _ event: @Sendable (BuildEvent) async -> Void) async throws {
        let doc = "/documents/\(API.escape(id))"
        try await need().lines(board.map { "\(doc)/boards/\(API.escape($0))/build" } ?? "\(doc)/builds", post: Data("{}".utf8), silence: 900) { line in
            await event(try JSONDecoder().decode(BuildEvent.self, from: line))
        }
    }

    func outputs(_ id: String, main: String) async throws -> BuildOutputs {
        let a = try await need()
        let stem = ((main as NSString).lastPathComponent as NSString).deletingPathExtension
        async let pdf = a.output(id, stem + ".pdf")
        async let synctex = a.output(id, stem + ".synctex.gz")
        async let log = a.output(id, stem + ".log")
        async let snippets = a.output(id, stem + ".snippets.json")
        return try await BuildOutputs(pdf: pdf, synctex: synctex.map { (try? Gzip.unpack($0)) ?? $0 }, log: log.map { String(decoding: $0, as: UTF8.self) }, snippets: (try? await snippets) ?? nil)
    }

    /// The PDF of any version that still has one.
    func pdf(_ id: String, rev: String) async throws -> Data? {
        try await found("/documents/\(API.escape(id))/pdf?rev=\(API.escape(rev))")
    }

    /// Follows a document's change feed until the task is cancelled, reconnecting with backoff.
    /// The feed opens with the current head, so nothing missed while disconnected is lost.
    func follow(_ id: String, _ event: @Sendable (DocEvent) async -> Void) async {
        let wait = Mutex(1.0)
        while !Task.isCancelled {
            do {
                // a keepalive comes every 20 s; a minute of silence means the connection is dead
                try await need().lines("/documents/\(API.escape(id))/events", silence: 60) { line in
                    wait.withLock { $0 = 1 }
                    if let e = try? JSONDecoder().decode(DocEvent.self, from: line), e != .other { await event(e) }
                }
            } catch let e as ServerError where e.status == 404 || e.status == 405 {
                return // a server without the feed: reloading by hand still works
            } catch {}
            let pause = wait.withLock { w in defer { w = min(w * 2, 30) }; return w }
            try? await Task.sleep(for: .seconds(pause))
        }
    }

    /// The file as text, or nil when the editor should leave it alone.
    static func text(_ path: String, _ data: Data) -> String? {
        let binary: Set<String> = ["pdf", "png", "jpg", "jpeg", "gif", "eps", "ps", "zip", "gz", "ttf", "otf", "woff", "woff2", "pfb", "tfm", "svgz"]
        if binary.contains((path as NSString).pathExtension.lowercased()) || data.count > 4 << 20 || data.contains(0) { return nil }
        return String(data: data, encoding: .utf8)
    }
}
