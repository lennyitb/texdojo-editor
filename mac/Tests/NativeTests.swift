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
        #expect(try decode(#"{"type":"build","build_id":"b","commit":"c","status":"ok","by":{"name":"n","agent":true}}"#) == DocEvent.build(commit: "c", status: "ok", by: .init(name: "n", agent: true)))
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

struct UpdateTests {
    @Test func testBuildsStayOnTheTestChannel() {
        #expect(Updates.channels(version: "0.3.0", chosen: nil) == [])
        #expect(Updates.channels(version: "0.3.0-beta.1", chosen: nil) == ["test"])
        #expect(Updates.channels(version: "0.3.0", chosen: "test") == ["test"])
        #expect(Updates.channels(version: "0.3.0-beta.1", chosen: "stable") == [])
    }
}
