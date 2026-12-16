// Claude's replies as markdown, in the pieces src/renderer/markdown.ts knows (paragraphs,
// headings, lists, quotes, code, bold, italic, links), plus math, which stays as its TeX
// source in monospace.

import SwiftUI

enum Markdown {
    struct ListItem: Equatable {
        var marker: String
        var depth: Int
        var text: String
    }
    indirect enum Block: Equatable {
        case paragraph(String)
        case heading(Int, String)
        /// Fenced code, display math, or a table as it was typed.
        case code(String)
        case list([ListItem])
        case quote([Block])
        case rule
    }

    static func blocks(_ source: String) -> [Block] {
        let lines = source.replacing("\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var out: [Block] = [], paragraph: [String] = [], i = 0
        func flush() {
            guard !paragraph.isEmpty else { return }
            // a line that ends in two spaces or a backslash breaks there
            let text = paragraph.enumerated().map { n, l in
                let hard = l.hasSuffix("  ") || l.hasSuffix("\\") && !l.hasSuffix("\\\\")
                let t = (hard && l.hasSuffix("\\") ? String(l.dropLast()) : l).trimmingCharacters(in: .whitespaces)
                return t + (n == paragraph.count - 1 ? "" : hard ? "\n" : " ")
            }.joined()
            out.append(.paragraph(text))
            paragraph = []
        }
        /// The lines up to the one that ends the block, which is skipped.
        func take(until ends: (String) -> Bool) -> String {
            var body: [String] = []
            while i < lines.count, !ends(lines[i]) { body.append(lines[i]); i += 1 }
            i += 1
            return body.joined(separator: "\n")
        }
        while i < lines.count {
            let line = lines[i], trimmed = line.trimmingCharacters(in: .whitespaces)
            if let fence = line.wholeMatch(of: /\s*(```+|~~~+)\s*[\w+-]*\s*/) {
                flush(); i += 1
                out.append(.code(take { $0.trimmingCharacters(in: .whitespaces).hasPrefix(fence.1) }))
            } else if trimmed == "$$" || trimmed == "\\[" {
                flush(); i += 1
                out.append(.code(take { $0.trimmingCharacters(in: .whitespaces) == (trimmed == "$$" ? "$$" : "\\]") }))
            } else if let math = trimmed.wholeMatch(of: /\$\$(.+)\$\$|\\\[(.+)\\\]/) {
                flush(); i += 1
                out.append(.code((math.1 ?? math.2).map { $0.trimmingCharacters(in: .whitespaces) } ?? ""))
            } else if trimmed.isEmpty {
                flush(); i += 1
            } else if let head = line.wholeMatch(of: /(#{1,6})\s+(.*?)\s*#*/) {
                flush(); i += 1
                out.append(.heading(head.1.count, String(head.2)))
            } else if line.wholeMatch(of: /\s*([-*_])(\s*\1){2,}\s*/) != nil {
                flush(); i += 1
                out.append(.rule)
            } else if trimmed.hasPrefix(">") {
                flush()
                var body: [String] = []
                while i < lines.count, let q = lines[i].wholeMatch(of: /\s*> ?(.*)/) { body.append(String(q.1)); i += 1 }
                out.append(.quote(blocks(body.joined(separator: "\n"))))
            } else if trimmed.hasPrefix("|"), i + 1 < lines.count, lines[i + 1].wholeMatch(of: /\s*\|[\s:|-]+/) != nil {
                flush()
                var rows: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") { rows.append(lines[i].trimmingCharacters(in: .whitespaces)); i += 1 }
                out.append(.code(rows.joined(separator: "\n")))
            } else if marker(line) != nil {
                flush()
                var items: [ListItem] = [], indents: [Int] = []
                while i < lines.count {
                    if let m = marker(lines[i]) {
                        while let last = indents.last, m.indent < last { indents.removeLast() }
                        if indents.last.map({ m.indent > $0 }) ?? true { indents.append(m.indent) }
                        items.append(ListItem(marker: m.marker, depth: indents.count - 1, text: m.text))
                    } else if lines[i].first?.isWhitespace == true, !lines[i].allSatisfy(\.isWhitespace) {
                        items[items.count - 1].text += " " + lines[i].trimmingCharacters(in: .whitespaces)
                    } else if lines[i].isEmpty, i + 1 < lines.count, marker(lines[i + 1]) != nil {
                        // a loose list is still one list
                    } else { break }
                    i += 1
                }
                out.append(.list(items))
            } else {
                paragraph.append(line); i += 1
            }
        }
        flush()
        return out
    }

    private static func marker(_ line: String) -> (indent: Int, marker: String, text: String)? {
        guard let m = line.wholeMatch(of: /(\s*)([-*+]|\d+[.)])\s+(.*)/) else { return nil }
        return (m.1.count, m.2.first!.isNumber ? String(m.2) : "•", String(m.3))
    }

    /// Inline markdown. Backslashes stay, since a reply about LaTeX is full of them.
    static func inline(_ text: String) -> AttributedString {
        var out = AttributedString(), rest = Substring(text)
        let pattern = /(?<tick>`+)(?<code>.*?[^`])\k<tick>(?!`)|\*\*(?<bold>[^*\n]+?)\*\*|__(?<bold2>[^_\n]+?)__|\*(?<em>[^*\s][^*\n]*?)\*|_(?<em2>[^_\s][^_\n]*?)_(?!\w)|\[(?<label>[^\]\n]+)\]\((?<url>[^)\s]+)\)|(?<math>\\\(.+?\\\)|\$(?![\s$])[^$\n]*?[^\s$\\]\$(?!\d))/.dotMatchesNewlines()
        while let m = rest.firstMatch(of: pattern) {
            // no lookbehind in Swift's regexes: snake_case_names are not emphasis
            if m.em2 != nil, m.range.lowerBound > text.startIndex, case let before = text[text.index(before: m.range.lowerBound)], before.isLetter || before.isNumber || "_\\".contains(before) {
                let next = text.index(after: m.range.lowerBound)
                out += AttributedString(rest[..<next])
                rest = rest[next...]
                continue
            }
            out += AttributedString(rest[..<m.range.lowerBound])
            if let code = m.code {
                let t = code.count > 2 && code.first == " " && code.last == " " ? code.dropFirst().dropLast() : code
                out += mono(t)
            } else if let t = m.bold ?? m.bold2 { out += styled(t, .stronglyEmphasized) }
            else if let t = m.em ?? m.em2 { out += styled(t, .emphasized) }
            else if let label = m.label {
                var link = inline(String(label))
                if let url = m.url.flatMap({ URL(string: String($0)) }), ["http", "https"].contains(url.scheme) { link.link = url }
                out += link
            } else if let math = m.math { out += mono(math) }
            rest = rest[m.range.upperBound...]
        }
        return out + AttributedString(rest)
    }

    private static func mono(_ t: Substring) -> AttributedString {
        var s = AttributedString(t)
        s.inlinePresentationIntent = .code
        s.backgroundColor = .primary.opacity(0.06)
        return s
    }

    private static func styled(_ t: Substring, _ intent: InlinePresentationIntent) -> AttributedString {
        var s = inline(String(t))
        for run in s.runs { s[run.range].inlinePresentationIntent = (run.inlinePresentationIntent ?? []).union(intent) }
        return s
    }
}

struct MarkdownView: View {
    private let source: String
    private var inner: [Markdown.Block]?
    init(_ source: String) { self.source = source }
    fileprivate init(blocks: [Markdown.Block]) { (source, inner) = ("", blocks) }

    var body: some View {
        // parsed here, so an unchanged reply is not parsed again as the chat grows
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array((inner ?? Markdown.blocks(source)).enumerated()), id: \.offset) { BlockView(block: $1) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    private struct BlockView: View {
        let block: Markdown.Block

        var body: some View {
            switch block {
            case .paragraph(let t): Text(Markdown.inline(t)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
            case .heading(let level, let t): Text(Markdown.inline(t)).font(level < 3 ? .title3.bold() : .headline).fixedSize(horizontal: false, vertical: true)
            case .code(let t):
                ScrollView(.horizontal) { Text(t).font(.system(size: 12, design: .monospaced)).padding(10) }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.primary.opacity(0.05), in: .rect(cornerRadius: 8))
            case .list(let items):
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(item.marker).foregroundStyle(.secondary).monospacedDigit()
                            Text(Markdown.inline(item.text)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.leading, CGFloat(item.depth) * 16)
                    }
                }
            case .quote(let inner):
                MarkdownView(blocks: inner).foregroundStyle(.secondary).padding(.leading, 12)
                    .overlay(alignment: .leading) { Capsule().fill(.tertiary).frame(width: 3) }
            case .rule: Divider()
            }
        }
    }
}
