// Local folders attached to a document, read-only, as volumes (a port of src/main/volumes.ts).
// The server mounts them at /volumes/<name> in the document's containers as a network drive:
// nothing is uploaded when a folder attaches. This side keeps a connection open to the server,
// which asks it for what something in the containers is reading (what is at a path, what a
// folder holds, a range of a file's bytes), and answers from the folder on disk. The volume
// stays attached while the connection is up (it reconnects after a drop) and is ejected when
// the window closes. Volumes are never committed.

import Foundation
import Synchronization

struct Volume: Decodable, Equatable, Sendable, Identifiable {
    var name: String
    /// Whether the editor serving it is connected now.
    var connected: Bool
    /// Its top folder's entries (folders end in "/"), for a folder this window attached.
    var paths: [String]?
    var id: String { name }
}

/// A request from the server for something in an attached folder.
struct VolumeAsk: Decodable, Sendable {
    var op: String
    var id: Int?
    var path: String?
    var offset: Int?
    var length: Int?
}

extension Server {
    private static func path(_ doc: String, _ name: String = "") -> String { "/documents/\(API.escape(doc))/volumes" + (name.isEmpty ? "" : "/\(API.escape(name))") }
    func volumes(_ doc: String) async throws -> [Volume] { try await get(Self.path(doc)) }
    /// Attaches the volume for as long as this stream is open, handing each request to `ask`.
    func serveVolume(_ doc: String, _ name: String, _ ask: @Sendable (VolumeAsk) -> Void) async throws {
        // a ping comes every 20 s; a minute of silence means the connection is dead
        try await need().lines(Self.path(doc, name) + "/serve", silence: 60) { line in
            if let a = try? JSONDecoder().decode(VolumeAsk.self, from: line) { ask(a) }
        }
    }
    func answerVolume(_ doc: String, _ name: String, _ id: Int, _ answer: FolderServer.Answer) async throws {
        let p = Self.path(doc, name) + "/answers/\(id)"
        switch answer {
        case .json(let d): _ = try await need().request(p, method: "POST", type: "application/json", body: d)
        case .bytes(let d): _ = try await need().request(p, method: "POST", type: "application/octet-stream", body: d)
        case .error(let e): _ = try await need().request(p + "?error=\(e)", method: "POST")
        }
    }
    func eject(_ doc: String, _ name: String) async throws { _ = try await send(Self.path(doc, name), method: "DELETE") }
}

/// Answers the server's requests from one folder. Paths are relative to it, "/"-separated;
/// nothing outside it is ever read, links included.
struct FolderServer: Sendable {
    enum Answer: Sendable, Equatable {
        case json(Data)
        case bytes(Data)
        case error(String)
    }

    let root: URL
    private let real: String

    init(_ root: URL) {
        self.root = root
        real = root.resolvingSymlinksInPath().standardizedFileURL.path
    }

    /// The server's rule: hidden files and node_modules stay behind.
    static func skips(_ path: String) -> Bool { path.split(separator: "/").contains { $0.hasPrefix(".") || $0 == "node_modules" } }

    /// The most a read may ask for at once (the server asks for 1 MiB blocks).
    static let maxRead = 8 << 20

    /// The file a path means, or nil when it is outside the folder or left out.
    func resolve(_ rel: String) -> URL? {
        let parts = rel.isEmpty ? [] : rel.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) || Self.skips(rel) { return nil }
        var url = URL(filePath: real)
        for p in parts { url.append(path: p) }
        return inside(url)
    }

    /// The real place `url` points to, if it is in the folder.
    private func inside(_ url: URL) -> URL? {
        let full = url.resolvingSymlinksInPath().standardizedFileURL
        return full.path == real || full.path.hasPrefix(real + "/") ? full : nil
    }

    private struct Entry: Encodable {
        var name: String?
        var kind: String
        var size: Int
        var mtime: Int
    }

    private static func entry(_ url: URL, _ name: String?) -> Entry? {
        guard let a = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
        let mtime = Int(((a[.modificationDate] as? Date) ?? .distantPast).timeIntervalSince1970 * 1000)
        switch a[.type] as? FileAttributeType {
        case .typeDirectory: return Entry(name: name, kind: "dir", size: 0, mtime: max(0, mtime))
        case .typeRegular: return Entry(name: name, kind: "file", size: a[.size] as? Int ?? 0, mtime: max(0, mtime))
        default: return nil
        }
    }

    private func list(_ dir: URL) throws -> [Entry] {
        try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { !Self.skips($0) }.sorted().compactMap { n in
            inside(dir.appending(path: n)).flatMap { Self.entry($0, n) }
        }
    }

    func answer(_ a: VolumeAsk) -> Answer {
        guard let url = resolve(a.path ?? "") else { return .error("ENOENT") }
        switch a.op {
        case "stat":
            guard let e = Self.entry(url, nil), let d = try? JSONEncoder().encode(e) else { return .error("ENOENT") }
            return .json(d)
        case "list":
            guard let l = try? list(url), let d = try? JSONEncoder().encode(["entries": l]) else { return .error("ENOTDIR") }
            return .json(d)
        case "read":
            guard let h = try? FileHandle(forReadingFrom: url) else { return .error("ENOENT") }
            defer { try? h.close() }
            do {
                try h.seek(toOffset: UInt64(max(0, a.offset ?? 0)))
                return .bytes(try h.read(upToCount: max(0, min(a.length ?? 0, Self.maxRead))) ?? Data())
            } catch { return .error("EIO") }
        default: return .error("EIO")
        }
    }

    /// The top folder's entries for the sidebar: folders end in "/".
    func top() -> [String] {
        ((try? list(URL(filePath: real))) ?? []).map { $0.kind == "dir" ? $0.name! + "/" : $0.name! }
    }

    /// A name for the volume: letters, digits, "-", "_" and "."; never hidden, never taken.
    static func name(for folder: URL, taken: [String]) -> String {
        let clean = folder.lastPathComponent.replacing(/[^A-Za-z0-9._-]+/, with: "-").replacing(/^[.-]+/, with: "").prefix(48)
        let base = clean.isEmpty ? "folder" : String(clean)
        return taken.contains(base) ? (2...).lazy.map { "\(base)-\($0)" }.first { !taken.contains($0) }! : base
    }
}

/// The volumes of one window's document.
@MainActor @Observable final class Volumes {
    private(set) var list: [Volume] = []
    @ObservationIgnored private var doc: String?
    @ObservationIgnored private var attached: [String: Attached] = [:]

    private final class Attached {
        let folder: FolderServer
        var serving: Task<Void, Never>?
        init(_ folder: FolderServer) { self.folder = folder }
    }

    func show(_ next: String?) {
        guard next != doc else { return }
        ejectAll()
        (doc, list) = (next, [])
        if next != nil { Task { await load() } }
    }

    func load() async {
        guard let doc, let found = try? await Server.shared.volumes(doc), self.doc == doc else { return }
        var out: [Volume] = []
        for var v in found {
            if let folder = attached[v.name]?.folder { v.paths = await Task.detached { folder.top() }.value }
            out.append(v)
        }
        guard self.doc == doc else { return }
        list = out
    }

    /// Attaches a folder: done once the server has the volume, without reading any file. Every
    /// way it can stop says why.
    func attach(_ root: URL) async throws -> Volume {
        guard let doc else { throw AttachError("no document is open in this window") }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: root.path, isDirectory: &isDir), isDir.boolValue else { throw AttachError("\(root.lastPathComponent) is not a folder") }
        let name = FolderServer.name(for: root, taken: list.map(\.name))
        let at = Attached(FolderServer(root))
        let folder = at.folder, ready = Ready()
        at.serving = Task.detached { await Self.serve(doc, name, folder, ready) }
        do { try await ready.wait() } catch {
            at.serving?.cancel()
            throw error
        }
        guard self.doc == doc else {
            at.serving?.cancel()
            try? await Server.shared.eject(doc, name)
            throw AttachError("the window went to another document")
        }
        attached[name] = at
        await load()
        guard let v = list.first(where: { $0.name == name }) else { throw AttachError("the server took /volumes/\(name) but doesn't list it") }
        return v
    }

    /// Keeps the volume's connection up until the task is cancelled. `ready` hears once, when
    /// the server first says hello or the first try fails; later drops reconnect quietly.
    nonisolated private static func serve(_ doc: String, _ name: String, _ folder: FolderServer, _ ready: Ready) async {
        var pause = 0.5
        while !Task.isCancelled {
            do {
                try await Server.shared.serveVolume(doc, name) { ask in
                    if ask.op == "hello" { ready.finish(.success(())) }
                    guard let id = ask.id else { return }
                    Task.detached { try? await Server.shared.answerVolume(doc, name, id, folder.answer(ask)) }
                }
            } catch {
                if ready.finish(.failure(AttachError("the server refused it: \(error.localizedDescription)"))) { return }
            }
            if Task.isCancelled { return }
            try? await Task.sleep(for: .seconds(pause))
            pause = min(pause * 2, 10)
        }
    }

    /// The first outcome of a volume's connection, for the attach waiting on it.
    final class Ready: Sendable {
        private let state = Mutex<(done: Result<Void, Error>?, waiter: CheckedContinuation<Void, Error>?)>((nil, nil))

        /// Records the outcome; true if it was the first.
        @discardableResult func finish(_ r: Result<Void, Error>) -> Bool {
            let (first, waiter) = state.withLock { s -> (Bool, CheckedContinuation<Void, Error>?) in
                guard s.done == nil else { return (false, nil) }
                s.done = r
                defer { s.waiter = nil }
                return (true, s.waiter)
            }
            waiter?.resume(with: r)
            return first
        }

        func wait() async throws {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                let done = state.withLock { s -> Result<Void, Error>? in
                    if let d = s.done { return d }
                    s.waiter = c
                    return nil
                }
                if let done { c.resume(with: done) }
            }
        }
    }

    struct AttachError: LocalizedError {
        let errorDescription: String?
        init(_ why: String) { errorDescription = why }
    }

    func eject(_ name: String) async throws {
        guard let doc else { return }
        attached.removeValue(forKey: name)?.serving?.cancel()
        try await Server.shared.eject(doc, name)
        await load()
    }

    /// Ejects what this window attached; the window is closing or shows another document.
    func ejectAll() {
        guard let doc, !attached.isEmpty else { return }
        let names = Array(attached.keys)
        for a in attached.values { a.serving?.cancel() }
        attached = [:]
        Self.leaving += 1
        Task {
            for name in names { try? await Server.shared.eject(doc, name) }
            Self.leaving -= 1
        }
    }
    /// Windows whose ejects are still on their way.
    private(set) static var leaving = 0
    /// Quitting waits for them, but not long: the server ejects by itself three minutes after the connection drops.
    static func left() async { for _ in 0..<30 where leaving > 0 { try? await Task.sleep(for: .milliseconds(100)) } }
}
