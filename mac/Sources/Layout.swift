// docs/layout.json: the menus, toolbar and bars both apps share, written from
// src/shared/layout.ts by `npm run layout`.

import AppKit

struct Layout: Decodable {
    struct Command: Decodable {
        var title: String
        var label: String
        var accel: String?
    }
    enum MenuEntry: Decodable, Equatable {
        case separator
        case command(String)
        case role(String)
        case special(String)

        init(from decoder: Decoder) throws {
            if let id = try? decoder.singleValueContainer().decode(String.self) {
                self = id == "-" ? .separator : .command(id)
                return
            }
            let o = try decoder.singleValueContainer().decode([String: String].self)
            if let role = o["role"] { self = .role(role) }
            else if let special = o["special"] { self = .special(special) }
            else { throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not a menu entry: \(o)")) }
        }
    }
    struct Menu: Decodable {
        var title: String
        var items: [MenuEntry]
    }
    struct BarItem: Decodable {
        var id: String
        var kind: String
        var command: String?
        var label: String?
        var tip: String?
        var symbol: String?
    }
    struct LeaderTable: Decodable {
        struct Key: Decodable {
            var id: String
            var key: String
            var label: String
            var group: String
            var panes: [String]?
            /// It works on a selection, so it shows in visual mode.
            var selection: Bool
        }
        struct Jump: Decodable {
            var key: String
            var label: String
        }
        var groups: [String]
        var keys: [Key]
        var jumps: [Jump]
    }

    struct Chat: Decodable {
        struct Model: Decodable, Hashable {
            var id: String
            var label: String
        }
        var models: [Model]
        var efforts: [String]
    }

    /// A command as the palette lists it.
    struct PaletteItem: Decodable, Equatable {
        var id: String
        var label: String
        var short: String
        var group: String
        var ex: [String]
        var args: String?
        var keys: [String]
    }
    struct Sidebar: Decodable {
        var tabs: [BarItem]
        var filesFooter: [BarItem]
    }

    var commands: [String: Command]
    var palette: [PaletteItem]
    var sidebar: Sidebar
    var tooltips: [String: String]
    var menus: [Menu]
    var toolbar: [BarItem]
    var pdfTools: [BarItem]
    var leader: LeaderTable
    var chat: Chat

    static let shared: Layout = {
        guard let url = Bundle.main.url(forResource: "layout", withExtension: "json") else { fatalError("layout.json is missing from the app") }
        do {
            return try JSONDecoder().decode(Layout.self, from: Data(contentsOf: url))
        } catch { fatalError("layout.json: \(error)") }
    }()
}

/// "CmdOrCtrl+Shift+O" as a menu key equivalent. Shifted letters are upper case: with a lower
/// case one AppKit also takes the key without Shift, so ⌘N would run ⌘⇧N's New Window.
struct Accelerator: Equatable {
    var key: String
    var modifiers: NSEvent.ModifierFlags

    init?(_ text: String) {
        var modifiers: NSEvent.ModifierFlags = []
        var key: String?
        for part in text.split(separator: "+") {
            switch part {
            case "CmdOrCtrl", "Cmd", "Command": modifiers.insert(.command)
            case "Shift": modifiers.insert(.shift)
            case "Alt", "Option": modifiers.insert(.option)
            case "Ctrl", "Control": modifiers.insert(.control)
            default:
                guard part.count == 1, key == nil else { return nil }
                key = part.lowercased()
            }
        }
        guard let key else { return nil }
        self.key = modifiers.contains(.shift) ? key.uppercased() : key
        self.modifiers = modifiers
    }
}

@MainActor enum MenuBuilder {
    /// The whole menu bar. Command items carry their id and go down the responder chain as
    /// `runMenuCommand:`, to the front document window.
    static func build(_ layout: Layout, appName: String) -> NSMenu {
        let bar = NSMenu()
        for menu in layout.menus {
            let title = menu.title == "App" ? appName : menu.title
            let sub = NSMenu(title: title)
            for entry in menu.items { for item in items(entry, layout, appName) { sub.addItem(item) } }
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = sub
            bar.addItem(holder)
            if menu.title == "Window" { NSApp.windowsMenu = sub }
        }
        return bar
    }

    private static func items(_ entry: Layout.MenuEntry, _ layout: Layout, _ app: String) -> [NSMenuItem] {
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = modifiers
            return i
        }
        switch entry {
        case .separator:
            return [.separator()]
        case .command(let id):
            guard let c = layout.commands[id] else { return [] }
            let accel = c.accel.flatMap(Accelerator.init)
            let i = item(c.title, #selector(AppDelegate.runMenuCommand(_:)), accel?.key ?? "", accel?.modifiers ?? [])
            i.representedObject = id
            return [i]
        case .role(let role):
            switch role {
            case "about": return [item("About \(app)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))]
            case "services":
                let i = item("Services", nil)
                i.submenu = NSMenu(title: "Services")
                NSApp.servicesMenu = i.submenu
                return [i]
            case "hide": return [item("Hide \(app)", #selector(NSApplication.hide(_:)), "h")]
            case "hideOthers": return [item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])]
            case "unhide": return [item("Show All", #selector(NSApplication.unhideAllApplications(_:)))]
            case "quit": return [item("Quit \(app)", #selector(NSApplication.terminate(_:)), "q")]
            case "cut": return [item("Cut", #selector(NSText.cut(_:)), "x")]
            case "copy": return [item("Copy", #selector(NSText.copy(_:)), "c")]
            case "paste": return [item("Paste", #selector(NSText.paste(_:)), "v")]
            case "selectAll": return [item("Select All", #selector(NSText.selectAll(_:)), "a")]
            case "togglefullscreen": return [item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])]
            case "windowMenu":
                return [item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:))), .separator(), item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)))]
            default: return []
            }
        case .special(let name):
            switch name {
            case "new-window": return [item("New Window", #selector(AppDelegate.newWindow(_:)), "N", [.command, .shift])]
            case "close-window": return [item("Close Window", #selector(NSWindow.performClose(_:)), "W", [.command, .shift])]
            case "sign-in": return [item("Server Login…", #selector(AppDelegate.showSignIn(_:)))]
            case "update": return [item("Check for Updates…", #selector(AppDelegate.checkForUpdates(_:)))]
            default: return [] // reload and devtools are Electron's
            }
        }
    }
}
