// Local folders attached to a document, read-only, as volumes (a port of src/main/volumes.ts).
// The server mounts them at /volumes/<name> in the document's containers. This side uploads a
// folder, keeps it in step as files change, says every minute that it is still here, and
// ejects it when the window closes. Volumes are never committed.

import CoreServices
import Foundation

struct Volume: Decodable, Equatable, Sendable, Identifiable {
    var name: String
    var files: Int
    var bytes: Int
    /// Its files, for a folder this window attached (the server lists only counts).
    var paths: [String]?
    var id: String { name }
}

extension Server {
    private static func path(_ doc: String, _ name: String = "") -> String { "/documents/\(API.escape(doc))/volumes" + (name.isEmpty ? "" : "/\(API.escape(name))") }
    func volumes(_ doc: String) async throws -> [Volume] { try await get(Self.path(doc)) }
    func putVolume(_ doc: String, _ name: String, _ files: [TarEntry], changesOnly: Bool = false) async throws {
        _ = try await need().request(Self.path(doc, name), method: changesOnly ? "PATCH" : "PUT", type: "application/gzip", body: Gzip.pack(Tar.write(files)))
    }
    func eject(_ doc: String, _ name: String) async throws { _ = try await send(Self.path(doc, name), method: "DELETE") }
    func volumeHeartbeat(_ doc: String) async throws { _ = try await send("\(Self.path(doc))/heartbeat", json: Data("{}".utf8)) }
}

/// A folder's files as of one look: what changed since is uploaded again.
struct FolderStamps: Equatable, Sendable {
    struct Stamp: Equatable, Sendable {
        var size: Int
        var modified: Date
    }
    var files: [String: Stamp] = [:]

    /// The server's rule: hidden files and node_modules stay behind.
    static func skips(_ path: String) -> Bool { path.split(separator: "/").contains { $0.hasPrefix(".") || $0 == "node_modules" } }

    init(_ root: URL) {
        func walk(_ dir: URL, _ under: String) {
            for name in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where !Self.skips(name) {
                // attributes of what a link points to, as the upload reads it
                let url = dir.appending(path: name).resolvingSymlinksInPath()
                guard let a = try? FileManager.default.attributesOfItem(atPath: url.path) else { continue }
                switch a[.type] as? FileAttributeType {
                case .typeDirectory: if under.count(where: { $0 == "/" }) < 40 { walk(url, under + name + "/") } // a link may lead back up
                case .typeRegular: files[under + name] = Stamp(size: a[.size] as? Int ?? 0, modified: a[.modificationDate] as? Date ?? .distantPast)
                default: break
                }
            }
        }
        walk(root, "")
    }

    func changes(from before: FolderStamps) -> (changed: [String], deleted: [String]) {
        (files.filter { before.files[$0.key] != $0.value }.keys.sorted(), before.files.keys.filter { files[$0] == nil }.sorted())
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
    @ObservationIgnored private var beat: Task<Void, Never>?

    private final class Attached {
        let root: URL
        var stamps: FolderStamps
        var watch: FolderWatch?
        var syncing: Task<Void, Never>?
        init(root: URL, stamps: FolderStamps) { (self.root, self.stamps) = (root, stamps) }
    }

    func show(_ next: String?) {
        guard next != doc else { return }
        ejectAll()
        (doc, list) = (next, [])
        if next != nil { Task { await load() } }
    }

    func load() async {
        guard let doc, let found = try? await Server.shared.volumes(doc), self.doc == doc else { return }
        list = found.map { v in
            var v = v
            v.paths = attached[v.name]?.stamps.files.keys.sorted()
            return v
        }
    }

    /// Every way it can stop says why: a folder that seemed to attach and then showed nothing
    /// left no clue at all.
    func attach(_ root: URL) async throws -> Volume {
        guard let doc else { throw AttachError("no document is open in this window") }
        let name = FolderStamps.name(for: root, taken: list.map(\.name))
        let stamps = await Task.detached { FolderStamps(root) }.value
        guard !stamps.files.isEmpty else { throw AttachError("\(root.lastPathComponent) has no files to share (hidden files and node_modules stay behind)") }
        let at = Attached(root: root, stamps: stamps)
        // reading and packing a big folder must not hold up the window
        let files = await Task.detached { Self.read(root, stamps.files.keys.sorted()) }.value
        try await Server.shared.putVolume(doc, name, files)
        guard self.doc == doc else { throw AttachError("the window went to another document") }
        attached[name] = at
        at.watch = FolderWatch(root) { [weak self] in self?.sync(name) }
        if beat == nil {
            // well inside the server's 3 minutes; it also catches what a missed event left behind
            beat = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(60))
                    guard let self, let doc = self.doc, !Task.isCancelled else { return }
                    try? await Server.shared.volumeHeartbeat(doc)
                    for name in self.attached.keys { self.sync(name) }
                }
            }
        }
        await load()
        guard let v = list.first(where: { $0.name == name }) else { throw AttachError("the server took /volumes/\(name) but doesn't list it") }
        return v
    }

    struct AttachError: LocalizedError {
        let errorDescription: String?
        init(_ why: String) { errorDescription = why }
    }

    /// Sends what changed since the last upload, one upload at a time.
    private func sync(_ name: String) {
        guard let doc, let at = attached[name] else { return }
        at.syncing = Task { [before = at.syncing] in
            await before?.value
            guard attached[name] === at else { return }
            let root = at.root, now = await Task.detached { FolderStamps(root) }.value
            let (changed, deleted) = now.changes(from: at.stamps)
            if changed.isEmpty, deleted.isEmpty { return }
            var files = Self.read(root, changed)
            if !deleted.isEmpty, let names = try? JSONEncoder().encode(deleted) { files.append(TarEntry(path: ".texdojo-deleted", data: names)) }
            // a failed upload goes out again with the next change or heartbeat
            guard (try? await Server.shared.putVolume(doc, name, files, changesOnly: true)) != nil else { return }
            at.stamps = now
            await load()
        }
    }

    func eject(_ name: String) async throws {
        guard let doc else { return }
        attached[name] = nil
        try await Server.shared.eject(doc, name)
        await load()
    }

    /// Ejects what this window attached; the window is closing or shows another document.
    func ejectAll() {
        beat?.cancel()
        beat = nil
        guard let doc, !attached.isEmpty else { return }
        let names = Array(attached.keys)
        attached = [:]
        Self.leaving += 1
        Task {
            for name in names { try? await Server.shared.eject(doc, name) }
            Self.leaving -= 1
        }
    }
    /// Windows whose ejects are still on their way.
    private(set) static var leaving = 0
    /// Quitting waits for them, but not long: the server ejects by itself after three minutes.
    static func left() async { for _ in 0..<30 where leaving > 0 { try? await Task.sleep(for: .milliseconds(100)) } }

    nonisolated private static func read(_ root: URL, _ paths: [String]) -> [TarEntry] {
        paths.compactMap { p in (try? Data(contentsOf: root.appending(path: p))).map { TarEntry(path: p, data: $0) } }
    }
}

/// Says when something under a folder changed, 0.4 s after it went quiet.
final class FolderWatch {
    private var stream: FSEventStreamRef?
    private let changed: @MainActor @Sendable () -> Void

    init(_ root: URL, _ changed: @escaping @MainActor @Sendable () -> Void) {
        self.changed = changed
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        stream = FSEventStreamCreate(nil, { _, info, _, _, _, _ in
            let changed = Unmanaged<FolderWatch>.fromOpaque(info!).takeUnretainedValue().changed
            MainActor.assumeIsolated { changed() } // the stream runs on the main queue
        }, &context, [root.path] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.4, 0)
        guard let stream else { return }
        FSEventStreamSetDispatchQueue(stream, .main)
        FSEventStreamStart(stream)
    }

    deinit {
        guard let stream else { return }
        FSEventStreamStop(stream)
        FSEventStreamInvalidate(stream)
        FSEventStreamRelease(stream)
    }
}
