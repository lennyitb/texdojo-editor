// The floating sidebar: where to go in the home screen, and the outline and files of an open
// document (src/renderer/outline.ts). Its keys are vim's.

import AppKit
import SwiftUI

@MainActor @Observable final class Sidebar {
    enum Tab: String, CaseIterable, Identifiable { case outline = "Outline", files = "Files"; var id: Self { self } }
    struct Row: Identifiable, Equatable {
        enum Kind: Equatable { case entry(OutlineEntry), folder(isOpen: Bool), file(isBinary: Bool), volume(Volume) }
        var id: String
        var kind: Kind
        var name: String
        var depth: Int
    }
    var tab = Tab.outline { didSet { if tab != oldValue { (selection, filter) = (nil, "") } } }
    var filter = ""
    var selection: String?
    var opened: Set<String> = []
    /// Goes up when the filter field should take the keys.
    var filterAsked = 0
    let model: WindowModel
    let volumes: Volumes
    @ObservationIgnored var run: (String) -> Void = { _ in }
    /// A command for the editor page with its arguments (and !): the file operations.
    @ObservationIgnored var command: (String, String, Bool) -> Void = { _, _, _ in }
    /// The row being renamed in place, and the name typed so far.
    var renaming: String?
    var renameText = ""
    /// New File… / New Folder…: the name asked for, and the folder it goes in.
    var askingName = false
    var newIn = ""
    var newIsFolder = false
    var newName = ""
    @ObservationIgnored var openFile: (String) -> Void = { _ in }
    @ObservationIgnored var go: (String, Int) -> Void = { _, _ in }
    @ObservationIgnored var eject: (String) -> Void = { _ in }
    @ObservationIgnored var leave: () -> Void = {}
    @ObservationIgnored var drag: (String) -> NSItemProvider = { _ in NSItemProvider() }
    @ObservationIgnored private var pressed = ""
    /// The row a click just opened by selecting it, so the same click's tap doesn't open it again.
    @ObservationIgnored private var openedByClick: (id: String, at: Date)?

    init(model: WindowModel, volumes: Volumes) { (self.model, self.volumes) = (model, volumes) }

    var rows: [Row] {
        if tab == .outline {
            return model.outline.enumerated().filter { filter.isEmpty || "\($1.num) \($1.label)".localizedStandardContains(filter) }
                .map { Row(id: "\($0)", kind: .entry($1), name: $1.label, depth: filter.isEmpty ? $1.depth : 0) }
        }
        var out = Self.tree(model.page.files.filter { !$0.hasPrefix(".texdojo/") }, binary: model.binary, main: model.page.doc?.main, opened: opened, filter: filter)
        for v in volumes.list {
            let id = "/volumes/\(v.name)", isOpen = opened.contains(id)
            out.append(Row(id: id, kind: .volume(v), name: v.name, depth: 0))
            if isOpen { out += (v.paths ?? []).prefix(500).map { Row(id: "\(id)/\($0)", kind: .file(isBinary: true), name: $0, depth: 1) } }
        }
        return out
    }

    /// Files as a tree: the main file first, folders before files, shut until opened. A filter
    /// lists the files that match, by their whole path.
    nonisolated static func tree(_ text: [String], binary: [String], main: String?, opened: Set<String>, filter: String) -> [Row] {
        let others = Set(binary), all = text + binary.filter { !$0.hasPrefix(".texdojo/") }
        func file(_ path: String, _ name: String, _ depth: Int) -> Row { Row(id: path, kind: .file(isBinary: others.contains(path)), name: name, depth: depth) }
        if !filter.isEmpty { return all.filter { $0.localizedStandardContains(filter) }.sorted().map { file($0, $0, 0) } }
        func level(_ prefix: String, _ depth: Int) -> [Row] {
            var folders = Set<String>(), files: [String] = []
            for path in all where path.hasPrefix(prefix) && path != main {
                let rest = path.dropFirst(prefix.count)
                if let slash = rest.firstIndex(of: "/") { folders.insert(String(rest[..<slash])) } else { files.append(path) }
            }
            let inner = folders.sorted().flatMap { name -> [Row] in
                let id = "\(prefix)\(name)/", isOpen = opened.contains(id)
                return [Row(id: id, kind: .folder(isOpen: isOpen), name: name, depth: depth)] + (isOpen ? level(id, depth + 1) : [])
            }
            return inner + files.sorted().map { file($0, String($0.dropFirst(prefix.count)), depth) }
        }
        return (main.map { m in all.contains(m) ? [file(m, m, 0)] : [] } ?? []) + level("", 0)
    }

    func open(_ row: Row) {
        switch row.kind {
        case .entry(let e): go(e.file, e.line + 1)
        case .folder, .volume: toggle(row.id)
        case .file(let isBinary): if !isBinary { openFile(row.id) }
        }
    }
    /// A click chose a row. List sets its selection on the press, every time; a tap gesture on a
    /// row only fires when List lets it, which it often doesn't, so the selection opens the row.
    /// The keys move the selection themselves and never come through here.
    func clicked(_ id: String?) {
        selection = id
        guard let id, let row = rows.first(where: { $0.id == id }) else { return }
        openedByClick = (id, .now)
        open(row)
    }
    /// The tap, for a click on the row already selected, which doesn't change the selection.
    func tapped(_ row: Row) {
        if let o = openedByClick, o.id == row.id, Date.now.timeIntervalSince(o.at) < 1 { openedByClick = nil; return }
        selection = row.id
        open(row)
    }
    func toggle(_ id: String) { if opened.remove(id) == nil { opened.insert(id) } }

    /// A key while the list has them. False for one it has no use for.
    func key(_ k: String) -> Bool {
        let rows = rows, at = rows.firstIndex { $0.id == selection }
        func move(_ to: Int) { if !rows.isEmpty { selection = rows[min(max(to, 0), rows.count - 1)].id } }
        let before = pressed
        pressed = (k == "g" || k == "d") && before != k ? k : ""
        let files = tab == .files
        switch (before, k) {
        case ("g", "g"): move(0)
        case ("d", "d") where files: if let selection { delete(selection) }
        case (_, "d") where files: break
        case (_, "r") where files: if let selection { startRename(selection) }
        case (_, "n") where files: startNew(folder: false, at: selection)
        case (_, "N") where files: startNew(folder: true, at: selection)
        case ("g", "t"), ("g", "T"), (_, "tab"): tab = tab == .outline ? .files : .outline
        case (_, "g"): break
        case (_, "G"): move(rows.count - 1)
        case (_, "j"), (_, "down"): move((at ?? -1) + 1)
        case (_, "k"), (_, "up"): move((at ?? rows.count) - 1)
        case (_, "^d"): move((at ?? -1) + 12)
        case (_, "^u"): move((at ?? 0) - 12)
        case (_, "/"): filterAsked += 1
        case (_, "enter"): if let at { open(rows[at]) }
        case (_, "l"), (_, "right"):
            guard let at else { return move(0) == () }
            if isFold(rows[at]), !opened.contains(rows[at].id) { toggle(rows[at].id) } else if !isFold(rows[at]) { open(rows[at]) }
        case (_, "h"), (_, "left"):
            guard let at else { break }
            if isFold(rows[at]), opened.contains(rows[at].id) { toggle(rows[at].id) } else if let up = rows[..<at].lastIndex(where: { $0.depth < rows[at].depth }) { move(up) }
        case (_, "a"): run("add-files")
        case (_, "v"): run("attach")
        case (_, "escape"): if filter.isEmpty { leave() } else { filter = "" }
        default: return false
        }
        return true
    }
    // ------------------------------------------------------------------ rename, delete, new

    /// The document's own files and folders, not an attached folder's.
    nonisolated static func isOwn(_ id: String) -> Bool { !id.hasPrefix("/volumes/") }

    func startRename(_ id: String) {
        guard Self.isOwn(id), id != "" else { return }
        renameText = Self.baseName(id)
        renaming = id
    }

    /// Return in the rename field: the page asks the server (:Move from to).
    func commitRename() {
        guard let from = renaming else { return }
        renaming = nil
        let name = renameText.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, name != Self.baseName(from) else { return }
        command("move-file", "\(Self.quote(from)) \(Self.quote(Self.target(from, name)))", false)
    }

    func delete(_ id: String) {
        guard Self.isOwn(id) else { return }
        let inside = id.hasSuffix("/") ? (model.page.files + model.binary).filter { $0.hasPrefix(id) }.count : 0
        if inside > 10 {
            let alert = NSAlert()
            alert.messageText = "Delete \(id) and its \(inside) files?"
            alert.informativeText = ":UndoFile brings them back."
            alert.addButton(withTitle: "Delete")
            alert.addButton(withTitle: "Cancel")
            alert.buttons[0].hasDestructiveAction = true
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        command("delete-file", Self.quote(id), inside > 10)
    }

    /// New File… or New Folder…, in the selected folder or the selected file's folder.
    func startNew(folder: Bool, at id: String?) {
        newIn = id.map { Self.isOwn($0) ? Self.folder(of: $0) : "" } ?? ""
        newIsFolder = folder
        newName = ""
        askingName = true
    }

    func commitNew() {
        let name = newName.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !name.isEmpty else { return }
        let path = newIn + name
        if newIsFolder {
            // git keeps no empty folder: ask for its first file
            opened.insert(path + "/")
            Task { @MainActor in self.startNew(folder: false, at: path + "/") }
        } else {
            command("new-file", Self.quote(path), false)
        }
    }

    nonisolated static func baseName(_ id: String) -> String {
        let bare = id.hasSuffix("/") ? String(id.dropLast()) : id
        return bare.split(separator: "/").last.map(String.init) ?? bare
    }
    /// Where a typed name goes: a bare name stays in the folder `from` is in (renameTarget in src/renderer/fileops.ts).
    nonisolated static func target(_ from: String, _ name: String) -> String {
        if name.contains("/") { return name }
        let bare = from.hasSuffix("/") ? String(from.dropLast()) : from
        let dir = bare.lastIndex(of: "/").map { String(bare[...$0]) } ?? ""
        return dir + name + (from.hasSuffix("/") ? "/" : "")
    }
    nonisolated static func folder(of id: String) -> String {
        if id.hasSuffix("/") { return id }
        return id.lastIndex(of: "/").map { String(id[...$0]) } ?? ""
    }
    nonisolated static func quote(_ path: String) -> String { path.contains(" ") ? "\"\(path)\"" : path }

    private func isFold(_ r: Row) -> Bool {
        switch r.kind { case .folder, .volume: true; default: false }
    }
}

struct SidebarPane: View {
    let model: WindowModel
    let home: Home
    let sidebar: Sidebar

    var body: some View {
        if home.isShown || model.page.doc == nil { HomeSidebar(home: home) } else { DocumentSidebar(model: model, sidebar: sidebar) }
    }
}

private struct DocumentSidebar: View {
    let model: WindowModel
    let sidebar: Sidebar
    @FocusState private var filtering: Bool

    var body: some View {
        @Bindable var sidebar = sidebar
        let rows = sidebar.rows
        VStack(spacing: 8) {
            PillPicker(selection: $sidebar.tab, label: \.rawValue).padding(.horizontal, 10)
            ScrollViewReader { scroller in
                List(rows, selection: Binding(get: { sidebar.selection }, set: { sidebar.clicked($0) })) { row in
                    Group {
                        if sidebar.renaming == row.id { RenameField(sidebar: sidebar) } else { SidebarRow(row: row, model: model, isOpen: sidebar.opened.contains(row.id), eject: sidebar.eject) }
                    }
                        .padding(.leading, CGFloat(row.depth) * 12)
                        .contentShape(.rect)
                        .simultaneousGesture(TapGesture().onEnded { sidebar.tapped(row) })
                        .modifier(Dragged(file: file(row), provider: sidebar.drag))
                        .contextMenu { RowMenu(row: row, sidebar: sidebar) }
                }
                .listStyle(.sidebar)
                .onChange(of: sidebar.selection) { _, id in if let id { scroller.scrollTo(id) } }
            }
            .overlay {
                if rows.isEmpty {
                    if !sidebar.filter.isEmpty { ContentUnavailableView.search(text: sidebar.filter) }
                    else if sidebar.tab == .outline { ContentUnavailableView("No sections yet", systemImage: "list.bullet.indent", description: Text("Sections, figures, tables, equations and labels show here.")) }
                }
            }
            // along the foot, as in Finder's and Mail's sidebars
            HStack(spacing: 10) {
                HStack(spacing: 5) {
                    Image(systemName: "line.3.horizontal.decrease").foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField("Filter", text: $sidebar.filter)
                        .textFieldStyle(.plain)
                        .focused($filtering)
                        .onSubmit {
                            if let first = sidebar.rows.first { sidebar.open(first) }
                            sidebar.filter = ""
                        }
                        .onKeyPress(.escape) { sidebar.filter = ""; sidebar.leave(); return .handled }
                        .onChange(of: sidebar.filterAsked) { filtering = true }
                    if !sidebar.filter.isEmpty {
                        Button { sidebar.filter = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                            .buttonStyle(.plain).accessibilityLabel("Clear the filter")
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(.quaternary, in: .capsule)
                .overlay { if filtering { Capsule().strokeBorder(.tint, lineWidth: 1.5) } }
                if sidebar.tab == .files {
                    ForEach(Layout.shared.sidebar.filesFooter, id: \.id) { item in
                        Button { if let c = item.command { sidebar.run(c) } } label: { Label(item.label ?? "", systemImage: item.symbol ?? "plus") }.help(Layout.shared.tooltips[item.id] ?? "")
                    }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).imageScale(.large)
                }
            }
            .padding(.horizontal, 10).padding(.bottom, 10)
        }
        .padding(.top, 4)
        .alert(sidebar.newIsFolder ? "New Folder" : "New File", isPresented: $sidebar.askingName) {
            TextField(sidebar.newIsFolder ? "Folder name" : "File name, like intro.tex", text: $sidebar.newName)
            Button("Create") { sidebar.commitNew() }.keyboardShortcut(.defaultAction)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(sidebar.newIn.isEmpty ? "In the document's top folder" : "In \(sidebar.newIn)")
        }
    }

    private func file(_ row: Sidebar.Row) -> String? { if case .file = row.kind, !row.id.hasPrefix("/volumes/") { row.id } else { nil } }

    /// Files drag out of the window as copies.
    private struct Dragged: ViewModifier {
        let file: String?
        let provider: (String) -> NSItemProvider
        func body(content: Content) -> some View { if let file { content.onDrag { provider(file) } } else { content } }
    }
}

/// A file's, folder's or volume's right-click menu.
private struct RowMenu: View {
    let row: Sidebar.Row
    let sidebar: Sidebar

    var body: some View {
        switch row.kind {
        case .entry: EmptyView()
        case .file(let isBinary):
            let inVolume = row.id.hasPrefix("/volumes/")
            if !isBinary { Button("Open") { sidebar.open(row) } }
            copy(row.id)
            if !inVolume, let tex = Self.reference(row.id) { Button("Copy \(tex.kind)") { Self.paste(tex.text) } }
            if !inVolume {
                Divider()
                edits()
                Divider()
                files()
            }
        case .folder(let isOpen):
            Button(isOpen ? "Close Folder" : "Open Folder") { sidebar.toggle(row.id) }
            copy(String(row.id.dropLast()))
            Divider()
            edits()
            Divider()
            files()
        case .volume(let v):
            Button(sidebar.opened.contains(row.id) ? "Close Folder" : "Open Folder") { sidebar.toggle(row.id) }
            copy(row.id)
            Divider()
            Button("Eject \(v.name)") { sidebar.eject(v.name) }
        }
    }

    private func copy(_ path: String) -> some View { Button("Copy Path") { Self.paste(path) } }

    /// Rename, delete and make files: one commit each, which :UndoFile takes back.
    @ViewBuilder private func edits() -> some View {
        Button("Rename…") { sidebar.selection = row.id; sidebar.startRename(row.id) }
        Button("Delete") { sidebar.delete(row.id) }
        Button("New File…") { sidebar.startNew(folder: false, at: row.id) }
        Button("New Folder…") { sidebar.startNew(folder: true, at: row.id) }
    }

    @ViewBuilder private func files() -> some View {
        Button("Add Files…") { sidebar.run("add-files") }
        Button("Attach Folder Read-Only…") { sidebar.run("attach") }
    }

    /// How a document would use the file: \input for TeX, \includegraphics for a picture.
    static func reference(_ path: String) -> (kind: String, text: String)? {
        let ext = (path as NSString).pathExtension.lowercased(), bare = (path as NSString).deletingPathExtension
        switch ext {
        case "tex": return ("\\input", "\\input{\(bare)}")
        case "pdf", "png", "jpg", "jpeg", "eps": return ("\\includegraphics", "\\includegraphics{\(path)}")
        case "bib": return ("\\addbibresource", "\\addbibresource{\(path)}")
        default: return nil
        }
    }

    private static func paste(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
}

/// A row's name being edited in place, as Finder renames: Return renames, esc keeps the old name.
private struct RenameField: View {
    @Bindable var sidebar: Sidebar
    @FocusState private var focused: Bool

    var body: some View {
        TextField("Name", text: $sidebar.renameText)
            .textFieldStyle(.roundedBorder)
            .focused($focused)
            .onSubmit { sidebar.commitRename() }
            .onKeyPress(.escape) { sidebar.renaming = nil; return .handled }
            .onAppear { focused = true }
            .onChange(of: focused) { _, now in if !now, sidebar.renaming != nil { sidebar.commitRename() } }
    }
}

private struct SidebarRow: View {
    let row: Sidebar.Row
    let model: WindowModel
    let isOpen: Bool
    let eject: (String) -> Void

    var body: some View {
        switch row.kind {
        case .entry(let e):
            HStack(spacing: 6) {
                if e.kind != "sec" { Image(systemName: Self.symbols[e.kind] ?? "tag").foregroundStyle(.secondary).frame(width: 14).accessibilityLabel(Self.kinds[e.kind] ?? e.kind) }
                if !e.num.isEmpty { Text(e.num).foregroundStyle(.secondary).monospacedDigit() }
                Text(e.label).fontWeight(e.kind == "sec" && e.depth == 0 ? .medium : .regular).lineLimit(1)
                Spacer(minLength: 0)
            }
            .help("\(e.file):\(e.line + 1)")
        case .folder: Label(row.name, systemImage: isOpen ? "folder.fill" : "folder").accessibilityValue(isOpen ? "Open" : "Closed")
        case .file(let isBinary):
            HStack {
                Label(row.name, systemImage: isBinary ? "photo" : "doc.text").foregroundStyle(isBinary ? .secondary : .primary).lineLimit(1).fontWeight(row.id == model.page.current ? .semibold : .regular)
                Spacer(minLength: 0)
                if row.id == model.page.doc?.main { Text("main").font(.caption).foregroundStyle(.secondary) }
                if model.page.tabs.contains(where: { $0.path == row.id && $0.dirty }) { Image(systemName: "circle.fill").font(.system(size: 7)).foregroundStyle(.orange).accessibilityLabel("Edited") }
            }
            .italic(row.id.hasPrefix("/volumes/"))
        case .volume(let v):
            HStack {
                Label(v.name, systemImage: "externaldrive")
                Spacer(minLength: 0)
                if !v.connected { Image(systemName: "wifi.slash").font(.caption).foregroundStyle(.secondary).help("The computer serving it is not connected").accessibilityLabel("Not connected") }
                Button { eject(v.name) } label: { Image(systemName: "eject.fill") }.buttonStyle(.borderless).help("Eject \(v.name)").accessibilityLabel("Eject \(v.name)")
            }
            .help("Read-only, at /volumes/\(v.name)")
        }
    }
    private static let symbols = ["fig": "photo", "tab": "tablecells", "eq": "function", "label": "tag"]
    private static let kinds = ["fig": "Figure", "tab": "Table", "eq": "Equation", "label": "Label"]
}

/// A segmented picker drawn as macOS 26 draws its own: a capsule track with the chosen
/// segment as a raised capsule in it.
struct PillPicker<Value: Hashable & CaseIterable & Identifiable>: View where Value.AllCases: RandomAccessCollection {
    @Binding var selection: Value
    let label: (Value) -> String
    @Namespace private var pill

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Value.allCases) { value in
                let chosen = value == selection
                Button { withAnimation(.snappy(duration: 0.2)) { selection = value } } label: {
                    Text(label(value))
                        .font(.callout.weight(chosen ? .semibold : .regular))
                        .foregroundStyle(chosen ? .primary : .secondary)
                        .frame(maxWidth: .infinity).padding(.vertical, 4)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .background {
                    if chosen {
                        Capsule().fill(.background).shadow(color: .black.opacity(0.12), radius: 1.5, y: 0.5)
                            .matchedGeometryEffect(id: "pill", in: pill)
                    }
                }
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
        .padding(2)
        .background(.quaternary, in: .capsule)
    }
}
