// Gzip and tar, just enough for the server's archive and sync endpoints: a port of
// src/main/tar.ts (ustar plus pax and GNU long names).

import Foundation
import zlib

enum ArchiveError: LocalizedError {
    case gzip(Int32)
    case truncated
    var errorDescription: String? {
        switch self {
        case .gzip(let code): "The server's archive could not be unpacked (zlib \(code))"
        case .truncated: "The server's archive is cut short"
        }
    }
}

enum Gzip {
    static func unpack(_ data: Data) throws -> Data {
        // 15 window bits, +32: gzip or zlib, whichever the header says
        try run(data, start: { inflateInit2_($0, 15 + 32, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) }, step: inflate, end: inflateEnd)
    }

    static func pack(_ data: Data) throws -> Data {
        // +16: a gzip header
        try run(data, start: { deflateInit2_($0, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) }, step: deflate, end: deflateEnd)
    }

    private static func run(
        _ data: Data,
        start: (UnsafeMutablePointer<z_stream>) -> Int32,
        step: (UnsafeMutablePointer<z_stream>, Int32) -> Int32,
        end: (UnsafeMutablePointer<z_stream>) -> Int32
    ) throws -> Data {
        var stream = z_stream()
        let began = start(&stream)
        guard began == Z_OK else { throw ArchiveError.gzip(began) }
        defer { _ = end(&stream) }
        var out = Data()
        var chunk = [UInt8](repeating: 0, count: 1 << 16)
        var input = [UInt8](data)
        let count = input.count
        try input.withUnsafeMutableBufferPointer { buffer in
            stream.next_in = buffer.baseAddress
            stream.avail_in = UInt32(count)
            var code = Z_OK
            while code != Z_STREAM_END {
                var made = 0
                code = chunk.withUnsafeMutableBufferPointer { room in
                    stream.next_out = room.baseAddress
                    stream.avail_out = UInt32(room.count)
                    let c = step(&stream, Z_FINISH)
                    made = room.count - Int(stream.avail_out)
                    return c
                }
                out.append(contentsOf: chunk[0..<made])
                if code == Z_STREAM_END { break }
                // Z_BUF_ERROR only means the output chunk filled up, unless nothing moves any more
                guard code == Z_OK || code == Z_BUF_ERROR else { throw ArchiveError.gzip(code) }
                if made == 0 { throw ArchiveError.truncated }
            }
        }
        return out
    }
}

struct TarEntry: Equatable, Sendable {
    var path: String
    var data: Data
}

enum Tar {
    private static let block = 512

    /// The regular files of an archive; directories, links and the like are skipped.
    static func read(_ archive: Data) throws -> [TarEntry] {
        let bytes = [UInt8](archive)
        var out: [TarEntry] = []
        var at = 0
        var longName: String?
        var pax: [String: String] = [:]
        while at + block <= bytes.count {
            let header = bytes[at..<at + block]
            if header.allSatisfy({ $0 == 0 }) { break }
            let size = Int(text(header, 124, 12).trimmingCharacters(in: .whitespaces), radix: 8) ?? 0
            let type = header[at + 156]
            var name = text(header, 0, 100)
            if text(header, 257, 6).hasPrefix("ustar") {
                let prefix = text(header, 345, 155)
                if !prefix.isEmpty { name = prefix + "/" + name }
            }
            let from = at + block
            guard size >= 0, size <= bytes.count - from else { throw ArchiveError.truncated }
            let data = bytes[from..<from + size]
            at = from + (size + block - 1) / block * block
            switch type {
            case UInt8(ascii: "x"):
                pax = paxRecords(data)
                continue
            case UInt8(ascii: "g"):
                continue
            case UInt8(ascii: "L"):
                longName = String(decoding: data.prefix { $0 != 0 }, as: UTF8.self)
                continue
            case 0, UInt8(ascii: "0"), UInt8(ascii: "7"):
                var path = pax["path"] ?? longName ?? name
                if path.hasPrefix("./") { path.removeFirst(2) }
                out.append(TarEntry(path: path, data: Data(data)))
            default:
                break
            }
            longName = nil
            pax = [:]
        }
        return out
    }

    static func write(_ entries: [TarEntry], modified: Date = .now) -> Data {
        var out = Data()
        let time = Int(modified.timeIntervalSince1970)
        for e in entries {
            if e.path.utf8.count > 100 {
                let record = Data(paxRecord("path", e.path).utf8)
                out.append(header("PaxHeader", record.count, UInt8(ascii: "x"), time))
                append(record, to: &out)
            }
            out.append(header(e.path, e.data.count, UInt8(ascii: "0"), time))
            append(e.data, to: &out)
        }
        out.append(Data(count: block * 2))
        return out
    }

    private static func text(_ header: ArraySlice<UInt8>, _ offset: Int, _ length: Int) -> String {
        let field = header[header.startIndex + offset..<header.startIndex + offset + length]
        return String(decoding: field.prefix { $0 != 0 }, as: UTF8.self)
    }

    private static func append(_ data: Data, to out: inout Data) {
        out.append(data)
        let rest = data.count % block
        if rest != 0 { out.append(Data(count: block - rest)) }
    }

    /// "<length> key=value\n", where the length counts its own digits.
    private static func paxRecord(_ key: String, _ value: String) -> String {
        let body = " \(key)=\(value)\n"
        var length = body.utf8.count
        while String(length).utf8.count + body.utf8.count != length { length = String(length).utf8.count + body.utf8.count }
        return "\(length)\(body)"
    }

    private static func paxRecords(_ data: ArraySlice<UInt8>) -> [String: String] {
        var out: [String: String] = [:]
        var rest = data
        while let space = rest.firstIndex(of: UInt8(ascii: " ")),
              let length = Int(String(decoding: rest[rest.startIndex..<space], as: UTF8.self)),
              length > space - rest.startIndex + 1, length <= rest.count {
            let record = String(decoding: rest[(space + 1)..<(rest.startIndex + length - 1)], as: UTF8.self)
            if let eq = record.firstIndex(of: "=") { out[String(record[..<eq])] = String(record[record.index(after: eq)...]) }
            rest = rest[(rest.startIndex + length)...]
        }
        return out
    }

    private static func header(_ name: String, _ size: Int, _ type: UInt8, _ time: Int) -> Data {
        var h = [UInt8](repeating: 0, count: block)
        func put(_ bytes: some Sequence<UInt8>, _ at: Int) { for (i, b) in bytes.enumerated() { h[at + i] = b } }
        func octal(_ n: Int, _ digits: Int) -> String {
            let s = String(n, radix: 8)
            return String(repeating: "0", count: max(0, digits - s.count)) + s
        }
        put(name.utf8.prefix(100), 0)
        put("0000644\0".utf8, 100)
        put("0000000\0".utf8, 108)
        put("0000000\0".utf8, 116)
        put((octal(size, 11) + "\0").utf8, 124)
        put((octal(time, 11) + "\0").utf8, 136)
        put("        ".utf8, 148)
        h[156] = type
        put("ustar\0".utf8, 257)
        put("00".utf8, 263)
        put((octal(h.reduce(0) { $0 + Int($1) }, 6) + "\0 ").utf8, 148)
        return Data(h)
    }
}
