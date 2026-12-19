import Foundation
import Testing
@testable import TeXDojo

private func scratch() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "texdojo-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

private func put(_ text: String, _ path: String, in dir: URL) throws {
    let url = dir.appending(path: path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
}

@MainActor struct CommandTests {
    /// The parity check: what the Electron app's palette lists, this app can do.
    @Test func everyCommandHasCode() {
        let table = Set(Layout.shared.palette.map(\.id))
        #expect(table.count > 80)
        #expect(table.subtracting(DocumentWindow.all).isEmpty)
    }
}

struct PaletteTests {
    @Test func ranksLikeTheOtherApp() {
        #expect(Palette.score("chapters/intro.tex", "intro") == 1000 - 9)
        #expect(Palette.score("Export PDF", "epdf") == 500 - 6)
        #expect(Palette.score("main.tex", "xyz") == nil)
    }
}

struct SidebarTests {
    private let files = ["main.tex", "chapters/one.tex", "chapters/deep/two.tex", "refs.bib"]

    @Test func treeIsShutWithTheMainFileFirst() {
        let rows = Sidebar.tree(files, binary: ["figs/a.pdf"], main: "main.tex", opened: [], filter: "")
        #expect(rows.map(\.id) == ["main.tex", "chapters/", "figs/", "refs.bib"])
        let open = Sidebar.tree(files, binary: [], main: "main.tex", opened: ["chapters/"], filter: "")
        #expect(open.map(\.id) == ["main.tex", "chapters/", "chapters/deep/", "chapters/one.tex", "refs.bib"])
        #expect(open.map(\.depth) == [0, 0, 1, 1, 0])
    }

    @Test func filterFindsWholePaths() {
        #expect(Sidebar.tree(files, binary: [], main: "main.tex", opened: [], filter: "two").map(\.name) == ["chapters/deep/two.tex"])
    }

    /// A click opens a row once, whether List reports it as a selection, a tap, or both.
    @MainActor @Test func aClickOpensOnce() {
        let model = WindowModel()
        model.outline = [OutlineEntry(kind: "sec", num: "1", label: "One", depth: 0, file: "main.tex", line: 4),
                         OutlineEntry(kind: "sec", num: "2", label: "Two", depth: 0, file: "main.tex", line: 9)]
        let sidebar = Sidebar(model: model, volumes: Volumes())
        var went: [Int] = []
        sidebar.go = { went.append($1) }
        sidebar.clicked("1")
        sidebar.tapped(sidebar.rows[1])
        #expect(went == [10])
        #expect(sidebar.selection == "1")
        // the row already selected: only the tap comes
        sidebar.tapped(sidebar.rows[1])
        #expect(went == [10, 10])
        sidebar.tapped(sidebar.rows[0])
        #expect(went == [10, 10, 5])
    }
}

struct LocalFileTests {
    @Test func scansALaTeXFolder() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        try put("% \\documentclass{no}\n", "notes.tex", in: dir)
        try put("\\documentclass{article}", "thesis.tex", in: dir)
        for p in ["thesis.pdf", "thesis.log", "thesis.aux", ".git/config", "figs/plot.pdf"] { try put("x", p, in: dir) }
        try put("$pdf_mode = 5;\n", ".latexmkrc", in: dir)
        let scan = try FolderScan(dir)
        #expect(scan.files.map(\.path).sorted() == [".latexmkrc", "figs/plot.pdf", "notes.tex", "thesis.tex"])
        #expect(scan.mains == ["thesis.tex"])
        #expect(scan.engine == "xelatex")
    }

    @Test func systemUnzipReadsOurs() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let text = String(repeating: "\\section{é}\n", count: 400), zip = dir.appending(path: "a.zip")
        try Zip.write([TarEntry(path: "doc/é.tex", data: Data(text.utf8)), TarEntry(path: "doc/empty", data: Data())]).write(to: zip)
        let p = Process()
        p.executableURL = URL(filePath: "/usr/bin/ditto")
        p.arguments = ["-xk", zip.path, dir.path]
        try p.run()
        p.waitUntilExit()
        #expect(p.terminationStatus == 0)
        #expect(try String(contentsOf: dir.appending(path: "doc/é.tex"), encoding: .utf8) == text)
    }

    @Test func exportsBesideWhatIsThere() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let files = [TarEntry(path: "a/b.tex", data: Data("b".utf8))]
        #expect(try LocalFiles.write(files, named: "doc", in: dir).lastPathComponent == "doc")
        #expect(try LocalFiles.write(files, named: "doc", in: dir).lastPathComponent == "doc-2")
    }

    @Test func attachedFoldersAnswerFromTheFolderOnly() throws {
        let dir = try scratch(), outside = try scratch()
        defer { for d in [dir, outside] { try? FileManager.default.removeItem(at: d) } }
        try put("hello world", "a.csv", in: dir)
        try put("x", ".hidden", in: dir)
        try put("no", "secret", in: outside)
        try FileManager.default.createDirectory(at: dir.appending(path: "sub"), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: dir.appending(path: "leak"), withDestinationURL: outside.appending(path: "secret"))
        let f = FolderServer(dir)
        func ask(_ op: String, _ path: String, _ offset: Int? = nil, _ length: Int? = nil) -> FolderServer.Answer { f.answer(VolumeAsk(op: op, id: 1, path: path, offset: offset, length: length)) }
        #expect(ask("read", "a.csv", 6, 100) == .bytes(Data("world".utf8)))
        guard case .json(let stat) = ask("stat", "a.csv") else { Issue.record("no stat"); return }
        #expect(String(decoding: stat, as: UTF8.self).contains("\"size\":11"))
        for p in ["leak", ".hidden", "../x", "sub/../a.csv", "nope"] { #expect(ask("stat", p) == .error("ENOENT")) }
        #expect(f.top() == ["a.csv", "sub/"])
        #expect(FolderServer.name(for: URL(filePath: "/x/My data (1)"), taken: ["My-data-1-"]) == "My-data-1--2")
    }
}

struct DocumentListTests {
    @Test func staleSessionsAreNotWorking() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func s(_ id: String, _ status: String, _ ago: Double) -> WaitingSession { WaitingSession(id: id, document: "d", slug: "d", identity: "claude", branch: id, status: status, last_active_at: now.addingTimeInterval(-ago).ISO8601Format()) }
        #expect(WaitingSession.current([s("old", "active", 9000), s("b", "active", 60), s("a", "active", 5)], now: now).map(\.id) == ["a"])
        #expect(WaitingSession.current([s("review", "review", 900_000)], now: now).map(\.id) == ["review"])
    }

    @Test func historyFoldsBoardsAndCleansTitles() throws {
        func v(_ c: String, _ message: String, boards: Bool = false) -> Version { Version(commit: c, parents: [], author: "Me", agent: nil, message: message, time: "", tags: [], boards_only: boards) }
        #expect(HistoryRow.fold([v("1", "a"), v("2", "b", boards: true), v("3", "c", boards: true), v("4", "d")]).map(\.id) == ["1", "boards 2", "4"])
        #expect(v("1", "Claude: <editor_selection file=\"a\">\nx\n</editor_selection>\n\nFix it").title == "Claude: Fix it")
        #expect(v("1", "Claude: <editor_selection file=\"a…").title == "Claude: about a selection")
        #expect(v("1", "Edit main.tex\n\nmore").title == "Edit main.tex")
    }

    @Test func names() {
        #expect(Names.pdf(title: "Lab 10: AC/DC?", slug: "lab10") == "Lab 10 - AC-DC.pdf")
        #expect(Names.isSlug("lab-10") && !Names.isSlug("Lab 10") && !Names.isSlug(""))
        #expect(Names.safe("../../etc/passwd") == nil)
    }

    @Test func labelKeys() {
        #expect(Prefs.isLabelKeys(Prefs.labelKeys))
        #expect(!Prefs.isLabelKeys("aa") && !Prefs.isLabelKeys("A1") && !Prefs.isLabelKeys("a"))
    }
}
