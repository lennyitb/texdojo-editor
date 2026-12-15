// The TeX dojo server: login, the HTTP API (a port of src/main/api.ts) and the open documents'
// files (openDoc and save in src/main/main.ts). The token stays here; the web view never sees it.

import Foundation

struct Login: Equatable, Sendable {
    var url: String
    var token: String

    /// TEXDOJO_URL and TEXDOJO_TOKEN, else the login `texdojo login` saved. Signing in from the
    /// app, with the token in the Keychain, comes in stage 2.
    static func find(environment: [String: String] = ProcessInfo.processInfo.environment) -> Login? {
        if let url = environment["TEXDOJO_URL"], let token = environment["TEXDOJO_TOKEN"], !url.isEmpty, !token.isEmpty {
            return Login(url: url, token: token)
        }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let config = environment["XDG_CONFIG_HOME"].map { URL(filePath: $0) } ?? home.appending(path: ".config")
        for dir in [home.appending(path: "Library/Application Support"), config] {
            if let text = try? String(contentsOf: dir.appending(path: "texdojo/login.toml"), encoding: .utf8), let login = parse(toml: text) { return login }
        }
        return nil
    }

    static func parse(toml: String) -> Login? {
        func value(_ key: String) -> String? {
            for line in toml.split(whereSeparator: \.isNewline) {
                let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                guard parts.count == 2, parts[0] == key, parts[1].hasPrefix("\"") else { continue }
                let quoted = parts[1].dropFirst()
                if let end = quoted.firstIndex(of: "\"") { return String(quoted[..<end]) }
            }
            return nil
        }
        guard let url = value("url"), let token = value("token"), !url.isEmpty, !token.isEmpty else { return nil }
        return Login(url: url, token: token)
    }
}

struct ServerError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
}

/// What the native document list shows; the page gets the server's JSON as it came.
struct DocumentSummary: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var slug: String
    var title: String
    var updated_at: String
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

    func request(_ path: String, method: String = "GET", type: String? = nil, body: Data? = nil) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: base + path) else { throw ServerError(status: 0, message: "Not a server address: \(base)") }
        var r = URLRequest(url: url)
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
        let (data, http) = try await request("/documents/\(Self.escape(id))/archive")
        return (http.value(forHTTPHeaderField: "x-texdojo-commit"), try Tar.read(Gzip.unpack(data)))
    }

    /// One commit on main. `merge` lets the server merge a save from an older version.
    func putFiles(_ id: String, base: String, files: [TarEntry], deleted: [String], message: String?, autosave: Bool) async throws -> Data {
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

    /// Connects once; later callers wait for the same attempt. A failed one is tried again.
    private func connect() async {
        if api != nil { return }
        if connecting == nil { connecting = Task { await self.attempt() } }
        await connecting?.value
        connecting = nil
    }

    private func attempt() async {
        guard let login = Login.find() else {
            connection = ["url": "", "connected": false, "error": "No login. Run `texdojo login` in a terminal first."]
            return
        }
        let a = API(login)
        do {
            let name = try await a.whoami()
            api = a
            connection = ["url": a.base, "connected": true, "name": name]
        } catch {
            connection = ["url": a.base, "connected": false, "error": error.localizedDescription]
        }
    }

    private func need() async throws -> API {
        await connect()
        if let api { return api }
        throw ServerError(status: 0, message: connection["error"] as? String ?? "Not connected to a TeX dojo server")
    }

    func connectionJSON() async throws -> Data {
        await connect()
        return try JSONSerialization.data(withJSONObject: connection)
    }

    func listDocuments(query: String? = nil, archived: Bool = false) async throws -> Data {
        try await need().listDocuments(query: query, archived: archived)
    }

    func documents() async throws -> [DocumentSummary] {
        try JSONDecoder().decode([DocumentSummary].self, from: await listDocuments())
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

    /// The file as text, or nil when the editor should leave it alone.
    static func text(_ path: String, _ data: Data) -> String? {
        let binary: Set<String> = ["pdf", "png", "jpg", "jpeg", "gif", "eps", "ps", "zip", "gz", "ttf", "otf", "woff", "woff2", "pfb", "tfm", "svgz"]
        if binary.contains((path as NSString).pathExtension.lowercased()) || data.count > 4 << 20 || data.contains(0) { return nil }
        return String(data: data, encoding: .utf8)
    }
}
