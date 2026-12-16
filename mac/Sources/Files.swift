// Local files going in and out: reading a LaTeX folder to start a document from (a port of
// src/main/folder.ts), zip archives, exports, and files added to a document.

import AppKit
import zlib

/// What of a local folder would be copied. No dotfiles (but .latexmkrc), no build output, no
/// Python caches or minted output, nothing over 100 MB.
struct FolderScan: Equatable {
    struct File: Equatable {
        var path: String
        var size: Int
    }
    var files: [File] = []
    /// .tex files with a \documentclass, likeliest main file first.
    var mains: [String] = []
    /// Why some files stay behind.
    var skipped: [String] = []
    var engine: String?
    var bytes: Int { files.reduce(0) { $0 + $1.size } }

    private static let artifacts = ["aux", "fls", "fdb_latexmk", "synctex.gz", "synctex", "synctex(busy)", "xdv", "bcf", "run.xml"]
    private static let mainArtifacts = ["pdf", "log", "out", "toc", "lof", "lot", "bbl", "blg", "nav", "snm", "vrb", "idx", "ind", "ilg", "glo", "gls", "glg", "ist", "loa", "lol", "thm", "dvi"]
    private static let limit = 100 << 20, most = 5000

    private static func ignored(_ name: String) -> Bool {
        if name.hasPrefix(".") { return name != ".latexmkrc" && name != ".texdojoignore" }
        return name == "__pycache__" || name == "node_modules" || name.hasPrefix("_minted") || name.hasSuffix(".pyc")
    }

    init(_ folder: URL) throws {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .isRegularFileKey, .fileSizeKey]
        func walk(_ dir: URL, _ under: String) throws {
            for url in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys)).sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                let name = url.lastPathComponent, path = under + name
                if Self.ignored(name) { continue }
                let v = try url.resourceValues(forKeys: keys)
                if v.isSymbolicLink == true { skipped.append("a link"); continue }
                if v.isDirectory == true { try walk(url, path + "/"); continue }
                if v.isRegularFile != true || Self.artifacts.contains(where: { name.hasSuffix(".\($0)") }) { continue }
                let size = v.fileSize ?? 0
                if size > Self.limit { skipped.append("over 100 MB"); continue }
                if files.count >= Self.most { skipped.append("more than \(Self.most) files"); continue }
                files.append(File(path: path, size: size))
            }
        }
        try walk(folder, "")
        func text(_ path: String) -> String { (try? Data(contentsOf: folder.appending(path: path))).map { String(decoding: $0, as: UTF8.self) } ?? "" }
        func rank(_ path: String) -> Int { path.count { $0 == "/" } * 10 + (path.hasSuffix("main.tex") && (path == "main.tex" || path.hasSuffix("/main.tex")) ? 0 : 1) }
        mains = files.filter { $0.path.hasSuffix(".tex") && $0.size < 4 << 20 && text($0.path).contains(/(?m)^[^%\n]*\\documentclass/) }
            .map(\.path).sorted { (rank($0), $0) < (rank($1), $1) }
        // build output beside a top-level main file: thesis.pdf, thesis.log…
        let made = Set(mains.filter { !$0.contains("/") }.flatMap { main in Self.mainArtifacts.map { "\(main.dropLast(4)).\($0)" } })
        files.removeAll { made.contains($0.path) }
        if files.contains(where: { $0.path == ".latexmkrc" }), let m = text(".latexmkrc").firstMatch(of: /(?m)^\s*\$pdf_mode\s*=\s*(\d)/) {
            engine = ["1": "pdflatex", "4": "lualatex", "5": "xelatex"][String(m.1)]
        }
    }
}

/// A zip with deflated entries, which is all an export needs.
enum Zip {
    static func write(_ entries: [TarEntry], modified: Date = .now) throws -> Data {
        var out = Data(), directory = Data()
        let t = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: modified)
        let time = UInt16(t.hour! << 11 | t.minute! << 5 | t.second! / 2), date = UInt16(max(0, t.year! - 1980) << 9 | t.month! << 5 | t.day!)
        for e in entries {
            let name = Data(e.path.utf8)
            // a gzip stream is a 10-byte header, deflate's output and 8 bytes of checks
            let packed = try Gzip.pack(e.data).dropFirst(10).dropLast(8)
            let stored = packed.count >= e.data.count
            let body = stored ? e.data : Data(packed)
            let crc = e.data.withUnsafeBytes { UInt32(crc32(0, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count))) }
            let at = UInt32(out.count)
            // version, UTF-8 names, method, time, date, crc, sizes, name length, no extra field
            let shared = bytes(UInt16(20), UInt16(0x0800), UInt16(stored ? 0 : 8), time, date) + bytes(crc, UInt32(body.count), UInt32(e.data.count)) + bytes(UInt16(name.count), UInt16(0))
            out += bytes(UInt32(0x0403_4b50)) + shared + name + body
            directory += bytes(UInt32(0x0201_4b50)) + bytes(UInt16(20)) + shared + bytes(UInt16(0), UInt16(0), UInt16(0)) + bytes(UInt32(0), at) + name
        }
        let count = UInt16(entries.count)
        let end = bytes(UInt32(0x0605_4b50)) + bytes(UInt16(0), UInt16(0), count, count) + bytes(UInt32(directory.count), UInt32(out.count)) + bytes(UInt16(0))
        return out + directory + end
    }

    private static func bytes<T: FixedWidthInteger>(_ values: T...) -> Data {
        values.reduce(into: Data()) { data, v in withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
    }
}

enum LocalFiles {
    /// The files behind these paths; a folder's files keep the folder's name on top.
    static func read(_ urls: [URL]) throws -> [TarEntry] {
        var out: [TarEntry] = []
        for url in urls {
            if try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true {
                for f in try FolderScan(url).files { out.append(TarEntry(path: "\(url.lastPathComponent)/\(f.path)", data: try Data(contentsOf: url.appending(path: f.path)))) }
            } else { out.append(TarEntry(path: url.lastPathComponent, data: try Data(contentsOf: url))) }
        }
        return out
    }

    /// Writes files under a folder of this name, or name-2 and so on when it is taken.
    static func write(_ files: [TarEntry], named name: String, in parent: URL) throws -> URL {
        var root = parent.appending(path: name), n = 2
        while FileManager.default.fileExists(atPath: root.path) { (root, n) = (parent.appending(path: "\(name)-\(n)"), n + 1) }
        for f in files {
            let url = root.appending(path: f.path)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try f.data.write(to: url)
        }
        return root
    }

    /// A copy for a drag to Finder or another app, which want a file on disk.
    static func dragCopy(_ path: String, _ data: Data, of document: String) -> URL? {
        guard let safe = Names.safe(path) else { return nil }
        let url = FileManager.default.temporaryDirectory.appending(path: "texdojo-drag/\(document.prefix(12))/\(safe)")
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url)
            return url
        } catch { return nil }
    }
}
