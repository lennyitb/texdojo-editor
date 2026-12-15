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
        #expect(Login.find(environment: ["TEXDOJO_URL": "u", "TEXDOJO_TOKEN": "t"]) == Login(url: "u", token: "t"))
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
