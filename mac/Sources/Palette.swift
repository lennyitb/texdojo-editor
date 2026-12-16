// The palette, in the manner of Xcode's Library: a glass panel over the window with a search
// field, what it finds, and a look at the one picked. Nothing typed lists the files; > lists
// commands, @ the outline, / every line with that text, and : is vim's own command line, for
// which the keys stay in the editor. Return picks, with ⌥ the panel stays open, and Esc or a
// click anywhere else closes it.

import SwiftUI

@MainActor protocol PaletteHost: AnyObject {
    func canRun(_ id: String) -> Bool
    func run(_ id: String, _ args: String)
    func openFile(_ path: String)
    func go(to file: String, line: Int)
    /// Opens vim's command line with this typed, or types it over what is there.
    func startEx(_ text: String, replace: Bool)
    func search(_ text: String) async -> [EditorBridge.Hit]
    func excerpt(_ path: String, line: Int) async -> EditorBridge.Excerpt?
}

struct PaletteRow: Identifiable, Equatable {
    enum Pick: Equatable { case command(Layout.PaletteItem), file(String), place(OutlineEntry), line(EditorBridge.Hit), ex(String) }
    var id: String
    var pick: Pick
    var title: String
    var detail = ""
    var symbol: String
    var section = ""
}

@MainActor @Observable final class Palette {
    let model: WindowModel
    @ObservationIgnored weak var host: PaletteHost?
    var query = "" { didSet { if query != oldValue { changed() } } }
    var selection: String?
    private(set) var rows: [PaletteRow] = []
    private(set) var excerpt: EditorBridge.Excerpt?
    private(set) var isOpen = false
    /// vim's command line is on show; its keys go to the editor.
    var ex: ExLine? { model.page.ex }
    @ObservationIgnored private var panel: PalettePanel?
    @ObservationIgnored private weak var window: NSWindow?
    @ObservationIgnored private var recent: [String] = []
    @ObservationIgnored private var finding: Task<Void, Never>?
    @ObservationIgnored private var looking: Task<Void, Never>?
    /// What vim's line was when Esc or a click closed the panel over it.
    @ObservationIgnored private var exHidden = false

    init(model: WindowModel) { self.model = model }

    var picked: PaletteRow? { rows.first { $0.id == selection } }

    // ------------------------------------------------------------------ opening

    func open(_ text: String, over window: NSWindow) {
        self.window = window
        query = text
        refresh()
        isOpen = true
        show(over: window)
        panel?.makeKey()
    }

    func close() {
        guard isOpen else { return }
        isOpen = false
        finding?.cancel()
        hide()
    }

    /// Follows vim's command line: the panel shows over the window without taking its keys.
    func follow(_ ex: ExLine?, in window: NSWindow) {
        self.window = window
        if ex == nil {
            exHidden = false
            if !isOpen { hide() }
        } else if !isOpen, !exHidden, window.isKeyWindow { show(over: window) }
    }

    private func show(over window: NSWindow) {
        let panel = panel ?? PalettePanel(PaletteView(palette: self)) { [weak self] in self?.close() }
        self.panel = panel
        let size = NSSize(width: min(720, window.frame.width - 60), height: min(420, window.frame.height - 160))
        panel.setFrame(NSRect(x: window.frame.midX - size.width / 2, y: window.frame.maxY - 110 - size.height, width: size.width, height: size.height), display: true)
        if panel.parent == nil { window.addChildWindow(panel, ordered: .above) }
        panel.orderFront(nil)
    }
    private func hide() {
        guard let panel, panel.isVisible else { return }
        let hadKeys = panel.isKeyWindow
        panel.parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        if hadKeys { window?.makeKey() }
    }

    // ------------------------------------------------------------------ finding

    private func changed() {
        guard isOpen else { return }
        if query.hasPrefix(":") {
            let text = String(query.dropFirst())
            close()
            host?.startEx(text, replace: false)
            return
        }
        refresh()
    }

    private func refresh() {
        finding?.cancel()
        let mode = query.first, rest = query.dropFirst().trimmingCharacters(in: .whitespaces)
        switch mode {
        case ">":
            let all = Layout.shared.palette.filter { host?.canRun($0.id) == true }.map(Self.row)
            if rest.isEmpty {
                let last = recent.compactMap { id in all.first { $0.id == id } }.map { row in var r = row; (r.id, r.section) = ("recent \(row.id)", "Recent"); return r }
                set(last + all)
            } else { set(Self.ranked(all, by: rest) { "\($0.title) \($0.detail)" }) }
        case "@":
            let all = model.outline.enumerated().map { i, e in PaletteRow(id: "\(i)", pick: .place(e), title: e.num.isEmpty ? e.label : "\(e.num)  \(e.label)", detail: "\(e.file):\(e.line + 1)", symbol: ["sec": "text.alignleft", "fig": "photo", "tab": "tablecells", "eq": "function"][e.kind] ?? "tag") }
            set(rest.isEmpty ? all : Self.ranked(all, by: rest, \.title))
        case "/":
            guard rest.count >= 2 else { return set([]) }
            finding = Task {
                try? await Task.sleep(for: .milliseconds(120))
                guard !Task.isCancelled, let hits = await host?.search(rest), !Task.isCancelled else { return }
                set(hits.map { PaletteRow(id: "\($0.file):\($0.line)", pick: .line($0), title: $0.text, detail: "\($0.file):\($0.line)", symbol: "text.magnifyingglass") })
            }
        default:
            let main = model.page.doc?.main
            let files = model.page.files.filter { !$0.hasPrefix(".texdojo/") }.sorted { ($0 == main ? 0 : 1, $0) < ($1 == main ? 0 : 1, $1) }
            let all = files.map { path in PaletteRow(id: path, pick: .file(path), title: path, detail: model.page.tabs.contains { $0.path == path && $0.dirty } ? "edited" : path == main ? "main" : "", symbol: "doc.text") }
            set(query.isEmpty ? all : Self.ranked(all, by: query, \.title))
        }
    }
    private func set(_ new: [PaletteRow]) {
        rows = new
        select(new.first?.id)
    }

    static func row(_ c: Layout.PaletteItem) -> PaletteRow {
        PaletteRow(id: c.id, pick: .command(c), title: c.short, detail: c.keys.first ?? c.ex.first ?? "", symbol: "command", section: c.group)
    }

    /// Text that is there beats its letters in order; nil when neither is (score in app.ts).
    nonisolated static func score(_ text: String, _ query: String) -> Int? {
        let t = Array(text.lowercased()), q = Array(query.lowercased())
        if let r = text.range(of: query, options: .caseInsensitive) { return 1000 - text.distance(from: text.startIndex, to: r.lowerBound) }
        var at = 0, gaps = 0, last = -1
        for c in q where c != " " {
            guard let i = t[at...].firstIndex(of: c) else { return nil }
            if last >= 0 { gaps += i - last - 1 }
            (last, at) = (i, i + 1)
        }
        return 500 - gaps
    }
    static func ranked(_ rows: [PaletteRow], by query: String, _ text: (PaletteRow) -> String) -> [PaletteRow] {
        rows.enumerated().compactMap { i, r in score(text(r), query).map { (r, $0, i) } }.sorted { ($1.1, $0.2) < ($0.1, $1.2) }.map(\.0)
    }

    // ------------------------------------------------------------------ picking

    func move(_ by: Int) {
        guard !rows.isEmpty else { return }
        let at = rows.firstIndex { $0.id == selection } ?? -1
        select(rows[(at + by + rows.count) % rows.count].id)
    }

    func select(_ id: String?) {
        selection = id
        looking?.cancel()
        let place: (String, Int)? = switch picked?.pick {
        case .file(let path): (path, 1)
        case .place(let e): (e.file, e.line + 1)
        case .line(let h): (h.file, h.line)
        default: nil
        }
        guard let place else { return excerpt = nil }
        looking = Task {
            let found = await host?.excerpt(place.0, line: place.1)
            if !Task.isCancelled { excerpt = found }
        }
    }

    func choose(keepOpen: Bool) {
        guard let row = picked else { return }
        if !keepOpen { close() }
        switch row.pick {
        case .command(let c):
            recent = [c.id] + recent.filter { $0 != c.id }.prefix(4)
            // one that needs a name is finished on vim's command line
            if let ex = c.ex.first, let first = c.args?.split(separator: " ").first, ["name", "document", "version"].contains(first) { close(); host?.startEx("\(ex.dropFirst()) ", replace: true) }
            else { host?.run(c.id, "") }
        case .file(let path): host?.openFile(path)
        case .place(let e): host?.go(to: e.file, line: e.line + 1)
        case .line(let h): host?.go(to: h.file, line: h.line)
        case .ex(let text): host?.startEx(text, replace: true)
        }
        if keepOpen { panel?.makeKey() }
    }
}

/// A borderless glass panel that takes the keys without taking the app's main window from it.
private final class PalettePanel: NSPanel {
    private let resigned: () -> Void

    init(_ view: PaletteView, resigned: @escaping () -> Void) {
        self.resigned = resigned
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        let glass = NSGlassEffectView(), host = NSHostingView(rootView: view)
        host.sizingOptions = []
        glass.cornerRadius = 22
        glass.contentView = host
        contentView = glass
        (isOpaque, backgroundColor, hasShadow, isReleasedWhenClosed, hidesOnDeactivate) = (false, .clear, true, false, true)
        animationBehavior = .utilityWindow
        title = "Palette"
    }
    override var canBecomeKey: Bool { true }
    override func resignKey() {
        super.resignKey()
        resigned()
    }
}

struct PaletteView: View {
    @Bindable var palette: Palette
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            if let ex = palette.ex, !palette.isOpen { ExList(ex: ex) { palette.host?.startEx($0, replace: true) } } else { finder }
        }
    }

    private var finder: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Files, > commands, @ outline, / text in any file", text: $palette.query)
                    .textFieldStyle(.plain).font(.title3)
                    .focused($typing)
                    .onKeyPress(.downArrow) { palette.move(1); return .handled }
                    .onKeyPress(.upArrow) { palette.move(-1); return .handled }
                    .onKeyPress(.escape) { palette.close(); return .handled }
                    .onKeyPress(keys: [.return], phases: .down) { palette.choose(keepOpen: $0.modifiers.contains(.option)); return .handled }
                    .onKeyPress(characters: ["n", "p"], phases: [.down, .repeat]) { press in
                        guard press.modifiers == .control else { return .ignored }
                        palette.move(press.characters == "\u{e}" || press.key == "n" ? 1 : -1)
                        return .handled
                    }
            }
            .padding(.horizontal, 18).padding(.vertical, 14)
            Divider()
            HStack(spacing: 0) {
                ScrollViewReader { scroller in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 1) {
                            ForEach(Array(palette.rows.enumerated()), id: \.element.id) { i, row in
                                if !row.section.isEmpty, i == 0 || palette.rows[i - 1].section != row.section, palette.query.count <= 1 {
                                    Text(row.section).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 10).padding(.top, 8)
                                }
                                item(row)
                            }
                        }
                        .padding(8)
                    }
                    .onChange(of: palette.selection) { _, id in if let id { scroller.scrollTo(id) } }
                }
                .frame(maxWidth: .infinity)
                .overlay { if palette.rows.isEmpty { Text(palette.query.hasPrefix("/") ? "Type at least two letters to search every file" : "Nothing found").foregroundStyle(.secondary) } }
                if let row = palette.picked {
                    Divider()
                    Detail(row: row, excerpt: palette.excerpt).frame(width: 270)
                }
            }
        }
        .onAppear { typing = true }
        .onChange(of: palette.isOpen) { _, open in if open { typing = true } }
    }

    private func item(_ row: PaletteRow) -> some View {
        let on = row.id == palette.selection
        return HStack(spacing: 8) {
            Image(systemName: row.symbol).frame(width: 18).foregroundStyle(on ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
            Text(row.title).lineLimit(1)
            Spacer(minLength: 8)
            Text(row.detail).font(.callout).lineLimit(1).foregroundStyle(on ? AnyShapeStyle(.white.opacity(0.8)) : AnyShapeStyle(.secondary))
        }
        .foregroundStyle(on ? .white : .primary)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 8))
        .contentShape(.rect)
        .onTapGesture { palette.select(row.id); palette.choose(keepOpen: NSEvent.modifierFlags.contains(.option)) }
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .id(row.id)
    }

    /// What the picked row is, in more words: a command's keys and names, or the file's text.
    private struct Detail: View {
        let row: PaletteRow
        let excerpt: EditorBridge.Excerpt?

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                if case .command(let c) = row.pick {
                    Text(c.short).font(.headline)
                    if c.label != c.short { Text(c.label).foregroundStyle(.secondary) }
                    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 6) {
                        if !c.keys.isEmpty { GridRow { Text("Keys").foregroundStyle(.secondary); Text(c.keys.joined(separator: "  ")).fontWeight(.medium) } }
                        if !c.ex.isEmpty { GridRow { Text("Types as").foregroundStyle(.secondary); Text(c.ex.joined(separator: "  ") + (c.args.map { " \($0)" } ?? "")).font(.body.monospaced()) } }
                    }
                } else if let excerpt {
                    Text(row.detail.isEmpty ? row.title : "\(row.title)").font(.headline).lineLimit(2)
                    Text("\(excerpt.lines) lines").font(.callout).foregroundStyle(.secondary)
                    Text(excerpt.text).font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary).frame(maxHeight: .infinity, alignment: .topLeading).clipped().accessibilityHidden(true)
                }
                Spacer(minLength: 0)
            }
            .padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// vim's command line as it is typed in the editor, and what can follow it.
    private struct ExList: View {
        let ex: ExLine
        let pick: (String) -> Void

        var body: some View {
            HStack(spacing: 2) {
                Text(":" + ex.text + "▏").font(.title3.monospaced())
                Spacer()
                Text("tab completes").font(.callout).foregroundStyle(.secondary)
            }
            .lineLimit(1).padding(.horizontal, 18).padding(.vertical, 14)
            Divider()
            ScrollViewReader { scroller in
                ScrollView {
                    LazyVStack(spacing: 1) {
                        ForEach(Array(ex.items.enumerated()), id: \.offset) { i, item in
                            let on = i == ex.selected
                            HStack {
                                if item.recent { Image(systemName: "clock").foregroundStyle(.secondary) }
                                Text(":" + item.text).font(.body.monospaced())
                                Spacer(minLength: 12)
                                Text(item.detail).font(.callout).foregroundStyle(on ? AnyShapeStyle(.white.opacity(0.8)) : AnyShapeStyle(.secondary))
                            }
                            .lineLimit(1).foregroundStyle(on ? .white : .primary)
                            .padding(.horizontal, 10).padding(.vertical, 5)
                            .background(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 8))
                            .contentShape(.rect).onTapGesture { pick(item.text) }.id(i)
                        }
                    }
                    .padding(8)
                }
                .onChange(of: ex.selected) { _, i in if i >= 0 { scroller.scrollTo(i) } }
            }
        }
    }
}
