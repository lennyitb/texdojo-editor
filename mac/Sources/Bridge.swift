// Between the page and Swift. Calls: window.texdojo.<method>(…) arrives here and is answered
// with JSON text (src/web/bridge.ts is the other end). Events go the other way through
// texdojo._emit(channel, payload).

import WebKit

/// The methods the page may call: NATIVE_METHODS in src/web/bridge.ts, in the same order.
enum BridgeMethod: String, CaseIterable {
    case connection, listDocuments, open, pull, save, boards, newBoard, deleteBoard, promote, unwrap, appendToDocument, exportSnippet, fileOps, fileChanges, spellCheck, spellSuggest, spellAsk, spellWord, spellMenu
}

/// What the native chrome shows: PageState in src/web/bridge.ts.
struct PageState: Decodable, Equatable {
    struct Doc: Decodable, Equatable {
        var id: String
        var slug: String
        var title: String
        var main: String
        /// "document", "snippets" or "class".
        var kind = "document"
    }
    struct Tab: Decodable, Equatable, Identifiable {
        var path: String
        var dirty: Bool
        var id: String { path }
    }
    struct Selection: Decodable, Equatable {
        var file: String
        var from: Int
        var to: Int
        /// Picked in the PDF and placed in the source only approximately.
        var approximate: Bool?
    }
    var doc: Doc?
    var commit = ""
    var tabs: [Tab] = []
    var current: String?
    var files: [String] = []
    var mode = ""
    var line = 0
    var col = 0
    var showcmd = ""
    var cmdline = ""
    var ex: ExLine?
    var leader: String?
    var visual = false
    var selection: Selection?
    var saving = false
    /// Why edits are still here, when that is news.
    var unsaved = ""
    var dirty = false
    /// Spell mode's panel over the preview; nil when spell mode is off.
    var spell: SpellView?
    /// When the owner last changed text in the editor (ms since 1970, 0 never).
    var editedAt: Double?
}

/// vim's : line and what can follow it.
struct ExLine: Decodable, Equatable {
    struct Item: Decodable, Equatable {
        var text: String
        var detail: String
        var recent: Bool
    }
    var text: String
    var items: [Item]
    var selected: Int
}

/// OutlineEntry in src/renderer/outline.ts; `line` counts from 0.
struct OutlineEntry: Decodable, Equatable, Hashable {
    var kind: String
    var num: String
    var label: String
    var depth: Int
    var file: String
    var line: Int
}

/// Thread in src/renderer/comments.ts; lines count from 1.
struct CommentThread: Decodable, Equatable, Identifiable {
    struct Message: Decodable, Equatable {
        var who: String
        var when: String
        var text: String
    }
    var id: String
    var file: String
    var from: Int
    var to: Int
    var quote: String
    var status: String
    var messages: [Message]
    var place: String { to > from ? "\(file):\(from)–\(to)" : "\(file):\(from)" }
}

struct CommentAnchor: Decodable, Equatable {
    var file: String
    var from: Int
    var to: Int
    var quote: String
    var json: [String: Any] { ["file": file, "from": from, "to": to, "quote": quote] }
}

/// The figure that is edited in place, and the board that builds just it.
struct LiveFigure: Decodable, Equatable {
    var file: String
    var board: String
    var what: String
}

/// ChatState in src/web/bridge.ts.
struct ChatBoxState: Decodable, Equatable {
    var mode = ""
    var showcmd = ""
    var cmdline = ""
    var leader: String?
    var empty = true
    var height = 18.0
}

/// A problem in the TeX log: Diagnostic in src/renderer/log.ts.
struct Problem: Decodable, Equatable, Hashable {
    var kind: String
    var file: String?
    var line: Int?
    var text: String
}

/// PdfState in src/web/bridge.ts.
struct PdfState: Decodable, Equatable {
    var page = 1
    var pages = 0
    var scale = 1.0
    var fit = true
    var leader = false
}

/// One-way messages from the pages: PageMessage and PdfMessage in src/web/bridge.ts.
enum PageMessage: Decodable {
    case ready
    case state(PageState)
    case pdfState(PdfState)
    case message(String, isError: Bool)
    case clipboard(String)
    case command(String, args: String)
    case pulled
    case source(path: String, text: String)
    /// quiet: a search step, shown only when the PDF already is, with nothing said when there is none.
    case forwardSync(file: String, line: Int, col: Int, quiet: Bool)
    case sourceScroll(file: String, line: Double)
    case problems([Problem])
    case goto(file: String, line: Int, col: Int?, approximate: Bool)
    /// A selection in the PDF for the editor (the body has it); focus false keeps focus where it is.
    case selectSource(focus: Bool)
    /// The PDF's selection that went to the editor without focus is gone.
    case selectionCleared
    case latchScroll(file: String, line: Double)
    case menu(String)
    /// Vim registers written in one page, for the other; the body has them.
    case registers
    /// Text for the chat box, and a prompt that goes to Claude as it is.
    case ask(String), prompt(String)
    case chatState(ChatBoxState)
    case send(String)
    case interrupt
    /// A save made this commit.
    case saved(String)
    case outline([OutlineEntry], binary: [String])
    case comments([CommentThread], active: String?)
    case compose(CommentAnchor)
    /// The snippet board on screen: its name. The body has the rest, for the PDF page.
    case board(String?)
    case live(LiveFigure?)
    case showPage(Int), copyPage(Int)
    /// A button over a board's page, passed on as it came.
    case snippetAction
    /// "/", "?" or ⌘F began a search: the find panel shows, with the search's options.
    case find(forward: Bool, matchCase: Bool, regex: Bool)
    /// Where the search is, and the query from the history when ↑ or ↓ picked one.
    case findState(count: String, bad: Bool, query: String?)

    private enum Keys: CodingKey { case type, state, text, kind, id, args, path, file, line, col, approximate, problems, commit, entries, binary, threads, active, at, board, live, page, forward, matchCase, regex, count, bad, query, quiet, focus }
    private struct Board: Decodable { var name: String }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        func string(_ k: Keys) throws -> String { try c.decode(String.self, forKey: k) }
        switch try string(.type) {
        case "ready": self = .ready
        case "state": self = .state(try c.decode(PageState.self, forKey: .state))
        case "pdf-state": self = .pdfState(try c.decode(PdfState.self, forKey: .state))
        case "message": self = .message(try string(.text), isError: try string(.kind) == "error")
        case "clipboard": self = .clipboard(try string(.text))
        case "command": self = .command(try string(.id), args: try string(.args))
        case "pulled": self = .pulled
        case "source": self = .source(path: try string(.path), text: try string(.text))
        case "forward-sync": self = .forwardSync(file: try string(.file), line: try c.decode(Int.self, forKey: .line), col: try c.decode(Int.self, forKey: .col), quiet: try c.decodeIfPresent(Bool.self, forKey: .quiet) ?? false)
        case "source-scroll": self = .sourceScroll(file: try string(.file), line: try c.decode(Double.self, forKey: .line))
        case "problems": self = .problems(try c.decode([Problem].self, forKey: .problems))
        case "goto": self = .goto(file: try string(.file), line: try c.decode(Int.self, forKey: .line), col: try c.decodeIfPresent(Int.self, forKey: .col), approximate: try c.decode(Bool.self, forKey: .approximate))
        case "select-source": self = .selectSource(focus: try c.decodeIfPresent(Bool.self, forKey: .focus) ?? true)
        case "selection-cleared": self = .selectionCleared
        case "latch-scroll": self = .latchScroll(file: try string(.file), line: try c.decode(Double.self, forKey: .line))
        case "menu": self = .menu(try string(.text))
        case "registers": self = .registers
        case "ask": self = .ask(try string(.text))
        case "prompt": self = .prompt(try string(.text))
        case "chat-state": self = .chatState(try c.decode(ChatBoxState.self, forKey: .state))
        case "send": self = .send(try string(.text))
        case "interrupt": self = .interrupt
        case "saved": self = .saved(try string(.commit))
        case "outline": self = .outline(try c.decode([OutlineEntry].self, forKey: .entries), binary: try c.decode([String].self, forKey: .binary))
        case "comments": self = .comments(try c.decode([CommentThread].self, forKey: .threads), active: try c.decodeIfPresent(String.self, forKey: .active))
        case "compose": self = .compose(try c.decode(CommentAnchor.self, forKey: .at))
        case "board": self = .board(try c.decodeIfPresent(Board.self, forKey: .board)?.name)
        case "live": self = .live(try c.decodeIfPresent(LiveFigure.self, forKey: .live))
        case "show-page": self = .showPage(try c.decode(Int.self, forKey: .page))
        case "copy-page": self = .copyPage(try c.decode(Int.self, forKey: .page))
        case "snippet-action": self = .snippetAction
        case "find": self = .find(forward: try c.decode(Bool.self, forKey: .forward), matchCase: try c.decode(Bool.self, forKey: .matchCase), regex: try c.decode(Bool.self, forKey: .regex))
        case "find-state": self = .findState(count: try string(.count), bad: try c.decode(Bool.self, forKey: .bad), query: try c.decodeIfPresent(String.self, forKey: .query))
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown message \(other)")
        }
    }
}

/// The app's web views. WebKit's right-click menu offers Look Up, Translate, Search with
/// Google, Share, Services, Speech, Writing Tools and the like on any text; in the editor and
/// the chat box only Cut, Copy and Paste are kept. (The PDF and a misspelled word open the
/// app's own menus, so WebKit's never shows there.)
final class PageWebView: WKWebView {
    private static let kept: Set<String> = ["WKMenuItemIdentifierCut", "WKMenuItemIdentifierCopy", "WKMenuItemIdentifierPaste"]
    private static let keptActions: Set<Selector> = [#selector(NSText.cut(_:)), #selector(NSText.copy(_:)), #selector(NSText.paste(_:))]

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        for item in menu.items.reversed() where !item.isSeparatorItem && !Self.keeps(item) {
            menu.removeItem(item)
        }
        // no separator at either end or two in a row
        var lastWasSeparator = true
        for item in menu.items {
            if item.isSeparatorItem, lastWasSeparator { menu.removeItem(item) } else { lastWasSeparator = item.isSeparatorItem }
        }
        if let last = menu.items.last, last.isSeparatorItem { menu.removeItem(last) }
    }

    private static func keeps(_ item: NSMenuItem) -> Bool {
        if let id = item.identifier?.rawValue, kept.contains(id) { return true }
        if let action = item.action, keptActions.contains(action) { return true }
        #if DEBUG
        if item.identifier?.rawValue == "WKMenuItemIdentifierInspectElement" { return true }
        #endif
        return false
    }
}

/// A web view showing one of the app's own pages, with its one-way messages and events.
@MainActor class WebPane: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    let files = AppFiles()
    private let page: String
    private(set) var isReady = false
    /// Events for a page that has not loaded yet.
    private var waiting: [(String, Any)] = []
    /// A message, and the body it came in for what is passed on as it is.
    var received: (PageMessage, [String: Any]) -> Void = { _, _ in }

    init(page: String) {
        self.page = page
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(files, forURLScheme: AppFiles.scheme)
        webView = PageWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(WeakHandler(self), name: "texdojoPage")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.underPageBackgroundColor = .textBackgroundColor
        #if DEBUG
        webView.isInspectable = true
        #endif
        prepare(config.userContentController)
        load()
    }

    /// For a subclass's own handlers, before the page loads.
    func prepare(_ content: WKUserContentController) {}

    private func load() {
        isReady = false
        webView.load(URLRequest(url: AppFiles.url(page)))
    }

    func send(_ channel: String, _ payload: Any = NSNull()) {
        guard isReady else { return waiting.append((channel, payload)) }
        webView.callAsyncJavaScript("texdojo._emit(channel, payload)", arguments: ["channel": channel, "payload": payload], in: nil, in: .page) { result in
            if case .failure(let error) = result { NSLog("texdojo: event %@ failed: %@", channel, error.localizedDescription) }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], JSONSerialization.isValidJSONObject(body) else { return }
        do {
            let data = try JSONSerialization.data(withJSONObject: body)
            let decoded = try JSONDecoder().decode(PageMessage.self, from: data)
            if case .ready = decoded {
                isReady = true
                let events = waiting
                waiting = []
                received(decoded, body)
                for (channel, payload) in events { send(channel, payload) }
            } else { received(decoded, body) }
        } catch {
            NSLog("texdojo: bad page message: %@", String(describing: error))
        }
    }

    // The page never leaves its own files; links open in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == AppFiles.scheme { return .allow }
        if action.navigationType == .linkActivated { Self.browse(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { Self.browse(url) }
        return nil
    }

    private static func browse(_ url: URL) {
        if ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) }
    }

    /// WebKit ended the page's process (memory): start it again. The page says it is ready anew.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }
}

@MainActor protocol EditorBridgeDelegate: AnyObject {
    /// The page asked to open a document. False when another window has it (that one comes forward).
    func mayOpen(_ id: String) -> Bool
    /// Asks where to save a file; nil when that was cancelled.
    func save(_ data: Data, as name: String) async throws -> URL?
    /// The right-click menu on a misspelled word (SpellMenu in src/shared/types.ts); the item picked.
    func spellMenu(word: String, british: String?, suggestions: [String], canAsk: Bool) async -> String?
}

/// The editor page, which also makes calls that Swift answers.
final class EditorBridge: WebPane, WKScriptMessageHandlerWithReply {
    weak var delegate: EditorBridgeDelegate?

    init() { super.init(page: "editor.html") }

    override func prepare(_ content: WKUserContentController) {
        content.addScriptMessageHandler(WeakReplyHandler(self), contentWorld: .page, name: "texdojo")
    }

    /// The text selected in visual mode, if any.
    func selection() async -> SourceSelection? {
        guard let found = try? await webView.callAsyncJavaScript("return texdojo._selected()", arguments: [:], in: nil, contentWorld: .page) as? [String: Any],
              let data = try? JSONSerialization.data(withJSONObject: found) else { return nil }
        return try? JSONDecoder().decode(SourceSelection.self, from: data)
    }

    /// Saves everything in the page; the paths still unsaved, or an error when it does not answer.
    /// `auto` is a save nobody asked for: quiet, and only while autosave is on.
    func saveAll(auto: Bool = false) async throws -> [String] {
        try await webView.callAsyncJavaScript("return await texdojo._saveAll(auto)", arguments: ["auto": auto], in: nil, contentWorld: .page) as? [String] ?? []
    }

    /// Brings the server's head into the page, merged with what is unsaved.
    func pull() async { _ = try? await webView.callAsyncJavaScript("await texdojo._pull()", arguments: [:], in: nil, contentWorld: .page) }

    func unsavedTexts() async -> [String: String] {
        await value("return texdojo._unsavedTexts()", [:]) ?? [:]
    }

    struct Hit: Decodable, Equatable {
        var file: String
        var line: Int
        var text: String
    }
    /// Lines with this text in any of the document's files.
    func search(_ query: String, limit: Int) async -> [Hit] {
        await value("return texdojo._search(query, limit)", ["query": query, "limit": limit]) ?? []
    }

    struct Excerpt: Decodable, Equatable {
        var from: Int
        var text: String
        var lines: Int
    }
    func excerpt(_ path: String, line: Int) async -> Excerpt? { await value("return texdojo._excerpt(path, line)", ["path": path, "line": line]) }

    private func value<T: Decodable>(_ js: String, _ arguments: [String: Any]) async -> T? {
        guard let found = try? await webView.callAsyncJavaScript(js, arguments: arguments, in: nil, contentWorld: .page), JSONSerialization.isValidJSONObject(found),
              let data = try? JSONSerialization.data(withJSONObject: found) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    // Calls with an answer.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any],
              let method = (body["method"] as? String).flatMap(BridgeMethod.init) else { return (nil, "Not a TeX dojo call") }
        let args = body["args"] as? [Any] ?? []
        func string(_ i: Int) -> String? { args.indices.contains(i) ? args[i] as? String : nil }
        func int(_ i: Int) -> Int? { args.indices.contains(i) ? args[i] as? Int : nil }
        func flag(_ i: Int) -> Bool { args.indices.contains(i) && args[i] as? Bool == true }
        do {
            let json: Data
            switch method {
            case .connection:
                json = try await Server.shared.connectionJSON()
            case .listDocuments:
                json = try await Server.shared.listDocuments(query: string(0), archived: flag(1))
            case .open, .pull:
                guard let id = string(0) else { return (nil, "No document named") }
                if method == .open, delegate?.mayOpen(id) == false { return (nil, "It is open in another window") }
                json = try await Server.shared.open(id).json
            case .save:
                guard let id = string(0), args.indices.contains(1), let files = args[1] as? [String: String] else { return (nil, "Nothing to save") }
                let deleted = args.indices.contains(2) ? args[2] as? [String] ?? [] : []
                let options = args.indices.contains(4) ? args[4] as? [String: Any] : nil
                json = try await Server.shared.save(id, files: files, deleted: deleted, message: string(3), autosave: options?["autosave"] as? Bool ?? false)
            case .fileOps:
                guard let id = string(0), args.indices.contains(1), let req = args[1] as? [String: Any] else { return (nil, "No file operation") }
                json = try await Server.shared.send("/documents/\(API.escape(id))/files/ops", json: JSONSerialization.data(withJSONObject: req))
            case .fileChanges:
                guard let id = string(0), let since = string(1) else { return (nil, "No version named") }
                json = try await Server.shared.raw("/documents/\(API.escape(id))/files?since=\(API.escape(since))")
            case .spellCheck, .spellSuggest, .spellAsk, .spellWord:
                guard let id = string(0) else { return (nil, "No document named") }
                let spell = "/documents/\(API.escape(id))/spell"
                func post(_ path: String, _ body: [String: Any]) async throws -> Data { try await Server.shared.send(path, json: JSONSerialization.data(withJSONObject: body)) }
                switch method {
                case .spellCheck:
                    json = try await post("\(spell)/check", ["words": args.indices.contains(1) ? args[1] as? [String] ?? [] : []])
                case .spellSuggest:
                    json = try await post("\(spell)/suggest", ["word": string(1) ?? ""])
                case .spellAsk:
                    json = try await post("\(spell)/ask", ["word": string(1) ?? "", "sentence": string(2) ?? ""])
                default:
                    json = try await post("\(spell)/words", ["word": string(1) ?? "", "scope": string(2) ?? "document", "remove": flag(3)])
                }
            case .spellMenu:
                guard let m = args.first as? [String: Any] else { return (nil, "No menu") }
                let picked = await delegate?.spellMenu(word: m["word"] as? String ?? "", british: m["british"] as? String,
                                                       suggestions: m["suggestions"] as? [String] ?? [], canAsk: m["canAsk"] as? Bool ?? false)
                json = try JSONEncoder().encode(picked)
            case .boards, .newBoard, .deleteBoard, .promote, .unwrap, .appendToDocument, .exportSnippet:
                guard let id = string(0) else { return (nil, "No document named") }
                let doc = "/documents/\(API.escape(id))", board = string(1).map { "\(doc)/boards/\(API.escape($0))" }
                func post(_ path: String, _ body: [String: Any]) async throws -> Data { try await Server.shared.send(path, json: JSONSerialization.data(withJSONObject: body)) }
                switch method {
                case .newBoard:
                    json = try await post("\(doc)/boards\(flag(2) ? "?dry_run=true" : "")", args.indices.contains(1) ? args[1] as? [String: Any] ?? [:] : [:])
                case .deleteBoard:
                    guard let board else { return (nil, "No board named") }
                    json = try await Server.shared.send(board, method: "DELETE")
                case .promote:
                    guard let board, let snippet = string(2) else { return (nil, "No variant named") }
                    json = try await post("\(board)/promote", ["snippet": snippet, "force": flag(3)])
                case .unwrap:
                    var body: [String: Any] = ["path": string(1) ?? "", "text": string(2) ?? ""]
                    if let from = int(3) { body["from"] = from }
                    if let to = int(4) { body["to"] = to }
                    json = try await post("\(doc)/unwrap", body)
                case .appendToDocument:
                    json = try await Server.shared.append(id, path: string(1) ?? "", text: string(2) ?? "")
                case .exportSnippet:
                    let pdf = try await Server.shared.snippetPDF(id, page: int(1) ?? 1, board: string(3))
                    json = try JSONEncoder().encode(await delegate?.save(pdf, as: string(2) ?? "snippet.pdf")?.path)
                default: json = try await Server.shared.raw("\(doc)/boards")
                }
            }
            return (String(decoding: json, as: UTF8.self), nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }
}

// WKUserContentController keeps its handlers alive, and they would keep the web view alive.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WebPane?
    init(_ target: WebPane) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message) as Void?
    }
}

private final class WeakReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: EditorBridge?
    init(_ target: EditorBridge) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let target else { return (nil, "The window is closed") }
        return await target.userContentController(controller, didReceive: message)
    }
}

/// Serves the app's own web files (Resources/Web) at texdojo://app/, and a build's bytes at
/// texdojo://app/build/<n>/<name>, so they never cross the bridge as JSON.
final class AppFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "texdojo"
    static func url(_ file: String) -> URL { URL(string: "\(scheme)://app/\(file)")! }

    /// The build on offer, by path: "build/3/pdf".
    var build: [String: Data] = [:]

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, url.host() == "app", let (data, type) = find(url) else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])!)
        task.didReceive(data)
        task.didFinish()
    }

    private func find(_ url: URL) -> (Data, String)? {
        if let data = build[String(url.path().dropFirst())] { return (data, "application/octet-stream") }
        let types = ["html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css"]
        guard url.pathComponents.count == 2, let type = types[url.pathExtension],
              let file = Bundle.main.url(forResource: url.lastPathComponent, withExtension: nil, subdirectory: "Web"),
              let data = try? Data(contentsOf: file) else { return nil }
        return (data, "\(type); charset=utf-8")
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
