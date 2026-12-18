import AppKit
import Testing
@testable import TeXDojo

struct ArchiveTests {
    @Test func tarAndGzipRoundTrip() throws {
        let long = String(repeating: "folder/", count: 20) + "é.tex"
        let files = [
            TarEntry(path: "main.tex", data: Data("\\documentclass{article}\n".utf8)),
            TarEntry(path: long, data: Data((0..<200_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })),
            TarEntry(path: "empty", data: Data()),
        ]
        #expect(try Tar.read(Gzip.unpack(Gzip.pack(Tar.write(files)))) == files)
    }

    @Test(arguments: [90, 93, 94, 95, 96, 989, 990, 991, 992]) func paxLengthsCountThemselves(n: Int) throws {
        let e = TarEntry(path: String(repeating: "a", count: n + 10), data: Data("x".utf8))
        #expect(try Tar.read(Tar.write([e])) == [e])
    }

    @Test func systemTarReadsOurs() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "a.tgz")
        try Gzip.pack(Tar.write([TarEntry(path: ".texdojo/sync.json", data: Data("{}".utf8)), TarEntry(path: "main.tex", data: Data("hi".utf8))])).write(to: file)
        let p = Process(), out = Pipe()
        p.executableURL = URL(filePath: "/usr/bin/tar")
        p.arguments = ["-tzf", file.path]
        p.standardOutput = out
        try p.run()
        p.waitUntilExit()
        #expect(p.terminationStatus == 0)
        #expect(String(decoding: out.fileHandleForReading.availableData, as: UTF8.self) == ".texdojo/sync.json\nmain.tex\n")
    }

    @Test func cutShortIsAnError() throws {
        let whole = try Gzip.pack(Tar.write([TarEntry(path: "a", data: Data(count: 5000))]))
        #expect(throws: ArchiveError.self) { try Gzip.unpack(whole.prefix(whole.count / 2)) }
        #expect(throws: ArchiveError.self) { try Tar.read(Tar.write([TarEntry(path: "a", data: Data(count: 5000))]).prefix(1024)) }
    }
}

struct ServerTests {
    @Test func readsTheCommandLineLogin() {
        #expect(Login.parse(toml: "url = \"https://x.test/texdojo\"\ntoken = \"a=b\"\n") == Login(url: "https://x.test/texdojo", token: "a=b"))
        #expect(Login.parse(toml: "url = \"https://x.test\"") == nil)
        #expect(Login.find(environment: ["TEXDOJO_URL": "u", "TEXDOJO_TOKEN": "t"])?.login == Login(url: "u", token: "t"))
    }

    @Test func tellsTextFromBinary() {
        #expect(Server.text("a.tex", Data("é".utf8)) == "é")
        #expect(Server.text("a.pdf", Data("%PDF".utf8)) == nil)
        #expect(Server.text("a.dat", Data([0xff, 0xfe])) == nil)
        #expect(Server.text("a.dat", Data([65, 0])) == nil)
    }
}

@MainActor struct LayoutTests {
    @Test func accelerators() {
        #expect(Accelerator("CmdOrCtrl+Shift+O") == Accelerator("Cmd+Shift+o"))
        #expect(Accelerator("CmdOrCtrl+,")?.key == ",")
        #expect(Accelerator("CmdOrCtrl+Alt+P")?.modifiers == [.command, .option])
    }

    /// Every ⌘ key in the layout works from the menu bar, and no two items share one.
    @Test func menusCarryEveryKey() {
        let layout = Layout.shared
        let menu = MenuBuilder.build(layout, appName: "TeX dojo")
        let items = menu.items.flatMap { $0.submenu?.items ?? [] }
        for (id, c) in layout.commands {
            guard let accel = c.accel else { continue }
            let key = Accelerator(accel)
            #expect(key != nil, "\(id): \(accel)")
            #expect(items.contains { $0.representedObject as? String == id && $0.keyEquivalent == key?.key && $0.keyEquivalentModifierMask == key?.modifiers }, "\(id)")
        }
        let keys = items.filter { !$0.keyEquivalent.isEmpty }.map { "\($0.keyEquivalentModifierMask.rawValue) \($0.keyEquivalent)" }
        #expect(Set(keys).count == keys.count)
    }

    /// Pressing each key runs its own item, not a neighbour that differs by Shift.
    @Test func keysRunTheirOwnItem() throws {
        final class Target: NSObject {
            var ran: [String] = []
            @objc func run(_ item: NSMenuItem) { ran.append(item.title) }
        }
        let target = Target()
        let menu = MenuBuilder.build(.shared, appName: "TeX dojo")
        let items = menu.items.flatMap { $0.submenu?.items ?? [] }.filter { !$0.keyEquivalent.isEmpty }
        for i in items {
            i.menu?.autoenablesItems = false
            i.isEnabled = true
            i.target = target
            i.action = #selector(Target.run(_:))
        }
        for i in items {
            target.ran = []
            let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: i.keyEquivalentModifierMask, timestamp: 0, windowNumber: 0, context: nil, characters: i.keyEquivalent, charactersIgnoringModifiers: i.keyEquivalent, isARepeat: false, keyCode: 0))
            #expect(menu.performKeyEquivalent(with: event))
            #expect(target.ran == [i.title])
        }
    }
}

struct StreamTests {
    private func decode<T: Decodable>(_ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

    @Test func buildEvents() throws {
        #expect(try decode(#"{"type":"started","build_id":"b"}"#) == BuildEvent.other)
        #expect(try decode(#"{"type":"log","stream":"stdout","text":"hi\n"}"#) == BuildEvent.log("hi\n"))
        #expect(try decode(#"{"type":"done","exit_code":null,"timed_out":true,"elapsed_ms":5}"#) == BuildEvent.done(exit: nil))
        #expect(try decode(#"{"type":"error","message":"no"}"#) == BuildEvent.error("no"))
    }

    @Test func documentEvents() throws {
        #expect(try decode(#"{"type":"head","commit":"abc"}"#) == DocEvent.head(commit: "abc", editor: nil))
        #expect(try decode(#"{"type":"build","build_id":"b","commit":"c","status":"ok","by":{"name":"n","agent":true}}"#) == DocEvent.build(.init(build_id: "b", commit: "c", status: "ok", by: .init(name: "n", agent: true))))
        #expect(try decode(#"{"type":"view","by":{"name":"claude-code"},"page":3}"#) == DocEvent.view(page: 3, board: nil, by: .init(name: "claude-code")))
        #expect(try decode(#"{"type":"keepalive"}"#) == DocEvent.other)
    }
}

struct LoginTests {
    @Test func addresses() {
        #expect(Login.address(" example.com/texdojo// ") == "https://example.com/texdojo")
        #expect(Login.address("localhost:8080") == "http://localhost:8080")
        #expect(Login.address("http://x.test") == "http://x.test")
    }

    /// Under its own service name, so it never touches the app's login.
    @Test func keychainKeepsOneLogin() throws {
        let box = Keychain(service: "zone.lenny.texdojo.native.tests.\(UUID().uuidString)")
        defer { box.delete() }
        #expect(box.read() == nil)
        try box.save(Login(url: "https://a.test", token: "one"))
        try box.save(Login(url: "https://b.test", token: "two"))
        #expect(box.read() == Login(url: "https://b.test", token: "two"))
        box.delete()
        #expect(box.read() == nil)
    }
}

@MainActor struct LeaderTests {
    private let table = Layout.shared.leader

    @Test func readsTwoKeys() {
        var keys = LeaderKeys()
        func press(_ k: String, _ m: NSEvent.ModifierFlags = [], pane: String = "pdf") -> LeaderKeys.Outcome { keys.key(k, modifiers: m, pane: pane, table: table) }
        #expect(press("e") == .notMine)
        #expect(press(" ", .shift) == .notMine)
        #expect(press(" ") == .pending)
        #expect(press("e") == .run("focus-editor"))
        #expect(press(" ") == .pending)
        #expect(press("L", .shift) == .run("latch"))
        #expect(press(" ") == .pending)
        #expect(press("\u{1b}") == .cancelled)
        #expect(press(" ") == .pending)
        #expect(press("s", .command) == .notMine) // a menu key, and ␣ still waits
        #expect(press("[") == .run("pdf-back"))
        #expect(press(" ", pane: "empty") == .pending)
        #expect(press("[", pane: "empty") == .unknown("["))
    }

    @Test func overlayFollowsThePane() {
        let source = Leader(pane: "source").entries(table), pdf = Leader(pane: "pdf").entries(table)
        #expect(source.contains { $0.key == "j" } && source.last?.key == "␣")
        #expect(pdf.contains { $0.key == "[" } && !source.contains { $0.key == "[" })
        #expect(Leader(pane: "source", visual: true).entries(table).count < source.count)
        #expect(Leader(prefix: " ", pane: "source").entries(table).contains { $0.key == "␣ge" })
        #expect(Leader(prefix: " g", pane: "source").entries(table).map(\.key) == ["e", "E"])
        #expect(Leader(prefix: "x", pane: "source").entries(table).isEmpty)
    }
}

@MainActor struct FindTests {
    /// The panel sends the page what is typed and pressed; the page's search does the rest.
    @Test func sendsWhatIsTypedAndPressed() {
        let bar = FindBar()
        var sent: [[String: Any]] = []
        var closed = 0
        bar.send = { sent.append($0) }
        bar.closed = { closed += 1 }
        bar.show(forward: false, matchCase: true, regex: false)
        #expect(bar.isOpen && !bar.isHidden && !bar.forward)
        #expect(bar.matchCase.state == .on && bar.regex.state == .off)
        #expect(bar.findField.placeholderString?.contains("backward") == true)

        bar.findField.stringValue = "cat"
        bar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: bar.findField))
        #expect(sent.last?["op"] as? String == "query" && sent.last?["query"] as? String == "cat" && sent.last?["matchCase"] as? Bool == true)
        // the same again says nothing new
        bar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: bar.findField))
        #expect(sent.count == 1)

        bar.update(count: "2 of 5", bad: false)
        #expect(bar.count.stringValue == "2 of 5")
        bar.update(count: "", bad: false, query: "dog")
        #expect(bar.findField.stringValue == "dog")

        let text = NSTextView()
        #expect(bar.control(bar.findField, textView: text, doCommandBy: #selector(NSResponder.moveUp(_:))))
        #expect(sent.last?["op"] as? String == "history" && sent.last?["up"] as? Bool == true)
        bar.replaceField.stringValue = "\\u&"
        #expect(bar.control(bar.replaceField, textView: text, doCommandBy: #selector(NSResponder.insertNewline(_:))))
        #expect(sent.last?["op"] as? String == "replace" && sent.last?["with"] as? String == "\\u&")
        #expect(!bar.control(bar.findField, textView: text, doCommandBy: #selector(NSResponder.moveLeft(_:))))

        #expect(bar.control(bar.findField, textView: text, doCommandBy: #selector(NSResponder.insertNewline(_:))))
        #expect(sent.last?["op"] as? String == "close" && sent.last?["commit"] as? Bool == true)
        #expect(!bar.isOpen && closed == 1)
        // closed already: Esc and dismiss send nothing more
        let count = sent.count
        _ = bar.control(bar.findField, textView: text, doCommandBy: #selector(NSResponder.cancelOperation(_:)))
        bar.dismiss()
        #expect(sent.count == count && closed == 1)

        bar.show(forward: true, matchCase: false, regex: true)
        #expect(bar.findField.stringValue.isEmpty)
        bar.dismiss()
        #expect(sent.last?["commit"] as? Bool == false && closed == 1)
    }

    @Test func readsThePageMessages() throws {
        func decode(_ json: String) throws -> PageMessage { try JSONDecoder().decode(PageMessage.self, from: Data(json.utf8)) }
        guard case .find(let forward, let matchCase, let regex) = try decode(#"{"type":"find","forward":true,"matchCase":false,"regex":true}"#) else { Issue.record("not find"); return }
        #expect(forward && !matchCase && regex)
        guard case .findState(let count, let bad, let query) = try decode(#"{"type":"find-state","count":"No results","bad":true}"#) else { Issue.record("not find-state"); return }
        #expect(count == "No results" && bad && query == nil)
        guard case .findState(_, _, let picked) = try decode(#"{"type":"find-state","count":"","bad":false,"query":"x"}"#) else { Issue.record("not find-state"); return }
        #expect(picked == "x")
    }
}

struct UpdateTests {
    @Test func testBuildsStayOnTheTestChannel() {
        #expect(Updates.channels(version: "0.3.0", chosen: nil) == [])
        #expect(Updates.channels(version: "0.3.0-beta.1", chosen: nil) == ["test"])
        #expect(Updates.channels(version: "0.3.0", chosen: "test") == ["test"])
        #expect(Updates.channels(version: "0.3.0-beta.1", chosen: "stable") == [])
    }
}

/// The cases of test/chat.test.ts, so the two folds stay alike.
@MainActor struct ChatTests {
    private func feed(_ c: Chat, _ run: String = "r1", _ events: String...) throws -> [ChatEffect?] {
        try events.map { c.apply(try JSONDecoder().decode(JSON.self, from: Data($0.utf8)), run: run) }
    }

    @Test func foldsATurn() throws {
        let c = Chat(session: "s1", runs: [])
        _ = try feed(c, "r1", #"{"type":"user","text":"Fix it"}"#)
        #expect(c.busy)
        let effects = try feed(c, "r1",
            #"{"type":"sdk","message":{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"On it."},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"sed -i s/a/b/ /work/main.tex\nmore"}},{"type":"tool_use","id":"t2","name":"Edit","input":{"file_path":"/work/a/b.tex"}}]}}}"#,
            #"{"type":"sdk","message":{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"ok"}],"is_error":false}]}}}"#)
        #expect(effects == [nil, nil] && c.touched == ["a/b.tex"])
        _ = try feed(c, "r1",
            #"{"type":"turn_end","interrupted":false}"#, #"{"type":"commit","commit":"abc"}"#, #"{"type":"build","status":"started","commit":"abc"}"#,
            #"{"type":"merge","status":"merged","main":"abc","turns":[1]}"#, #"{"type":"build","status":"ok","commit":"abc"}"#)
        #expect(try feed(c, "r1", #"{"type":"done","status":"done"}"#) == [.done])
        guard c.items.count == 4, case .tools(let tools) = c.items[2].kind else { Issue.record("items: \(c.items)"); return }
        #expect(tools.map(\.summary) == ["sed -i s/a/b/ /work/main.tex", "a/b.tex"] && tools[0].result == "ok")
        #expect(activitySummary(tools) == "Edited b.tex, ran 1 command")
        #expect(c.turns == [.init(run: "r1", turn: 1, number: 1, commit: "abc", build: "ok", status: .merged)])
        #expect(!c.busy && c.touched.isEmpty)
    }

    @Test func conflictsAndResolutions() throws {
        let c = Chat(session: "s1", runs: [])
        _ = try feed(c, "r1", #"{"type":"commit","commit":"a"}"#, #"{"type":"merge","status":"merged","turns":[1]}"#, #"{"type":"commit","commit":"b"}"#,
                     #"{"type":"merge","status":"conflict","paths":["main.tex"]}"#, #"{"type":"revert","turn":1,"main":"m"}"#)
        #expect(c.turns.map(\.status) == [.reverted, .conflict] && c.turns[1].paths == ["main.tex"] && c.state.warns == false)
        let effects = try feed(c, "r2", #"{"type":"resolve","status":"started","paths":["main.tex"],"attempt":1,"main":"m","tip":"t"}"#, #"{"type":"commit","commit":"c"}"#,
                               #"{"type":"merge","status":"merged","turns":[1]}"#, #"{"type":"resolve","status":"merged","main":"n","turns":[1]}"#)
        #expect(effects.last == .resolved)
        #expect(c.turns.map(\.status) == [.reverted, .merged, .merged] && c.turns[2].resolve == .init(main: "m", tip: "t", paths: ["main.tex"]))
        #expect(c.turns[2].turn == 1 && c.turns[2].number == 3)
    }

    @Test func selectionsGoAheadOfAMessage() {
        let s = SourceSelection(file: "a \"b\"&.tex", from: 3, to: 5, text: "x\ny\n", unsaved: true)
        let sent = s.ahead(of: "Shorten this")
        #expect(sent == "<editor_selection file=\"a &#34;b&#34;&#38;.tex\" lines=\"3-5\" unsaved=\"true\">\nx\ny\n</editor_selection>\n\nShorten this")
        let back = SourceSelection.split(sent)
        #expect(back.text == "Shorten this" && back.selection?.file == s.file && back.selection?.text == "x\ny")
        #expect(SourceSelection.split("plain").selection == nil)
        #expect(firstLine(sent) == "Shorten this")
    }

    @Test func approximateSelectionsCarryThePdfText() {
        let s = SourceSelection(file: "main.tex", from: 2, to: 2, text: "$x$", unsaved: false, approximate: true, pdfText: "x squared")
        let sent = s.ahead(of: "Why?")
        #expect(sent == "<editor_selection file=\"main.tex\" lines=\"2-2\" approximate=\"true\">\n$x$\n</editor_selection>\n\n<preview_text>\nx squared\n</preview_text>\n\nWhy?")
        let back = SourceSelection.split(sent)
        #expect(back.text == "Why?" && back.selection?.approximate == true && back.selection?.pdfText == "x squared")
        #expect(firstLine(sent) == "Why?")
    }
}

struct DiffTests {
    @Test func readsAUnifiedDiff() {
        let d = Diff("""
        diff --git a/main.tex b/main.tex
        index 1..2 100644
        --- a/main.tex
        +++ b/main.tex
        @@ -3,4 +3,5 @@ \\section{A}
         same
        --- a dash line
        +new one
        +++ plus line
         same
         same
        \\ No newline at end of file
        diff --git a/old.txt b/old.txt
        deleted file mode 100644
        --- a/old.txt
        +++ /dev/null
        @@ -1 +0,0 @@
        -gone
        diff --git a/p.png b/p.png
        Binary files a/p.png and b/p.png differ
        """)
        #expect(d.files.map(\.path) == ["main.tex", "old.txt", "p.png"])
        #expect(d.files[0].added == 2 && d.files[0].removed == 1 && d.files[0].range == 4...5)
        #expect(d.files[0].lines[2].text == "-- a dash line")
        #expect(d.added == 2 && d.removed == 2 && d.files[2].isBinary)
    }
}

struct MarkdownTests {
    @Test func blocks() {
        let b = Markdown.blocks("""
        # Title
        One line
        goes on.

        - a
          - b
        - c

        1. first
        ```latex
        \\begin{x}
        - no list
        ```
        > quoted
        $$
        E = mc^2
        $$
        | a | b |
        | - | - |
        ---
        """)
        #expect(b == [
            .heading(1, "Title"), .paragraph("One line goes on."),
            .list([.init(marker: "•", depth: 0, text: "a"), .init(marker: "•", depth: 1, text: "b"), .init(marker: "•", depth: 0, text: "c"), .init(marker: "1.", depth: 0, text: "first")]),
            .code("\\begin{x}\n- no list"), .quote([.paragraph("quoted")]), .code("E = mc^2"), .code("| a | b |\n| - | - |"), .rule,
        ])
    }

    @Test func inlineKeepsTeX() {
        func runs(_ s: String) -> [(String, InlinePresentationIntent?)] { let a = Markdown.inline(s); return a.runs.map { (String(a[$0.range].characters), $0.inlinePresentationIntent) } }
        #expect(String(Markdown.inline("Use \\textwidth and **bold `x`**, not my_file_name").characters) == "Use \\textwidth and bold x, not my_file_name")
        let math = runs("So $a_b + c_d$ costs $5 or $6")
        #expect(math.map(\.0) == ["So ", "$a_b + c_d$", " costs $5 or $6"] && math[1].1 == .code)
        #expect(runs("a *b* c").map(\.1) == [nil, .emphasized, nil])
        #expect(Markdown.inline("[site](https://x.test)").runs.first?.link == URL(string: "https://x.test"))
        #expect(Markdown.inline("[bad](javascript:x)").runs.first?.link == nil)
    }
}
