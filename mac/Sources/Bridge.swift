// Between the page and Swift. Calls: window.texdojo.<method>(…) arrives here and is answered
// with JSON text (src/web/bridge.ts is the other end). Events go the other way through
// texdojo._emit(channel, payload).

import WebKit

/// The methods the page may call: NATIVE_METHODS in src/web/bridge.ts, in the same order.
enum BridgeMethod: String, CaseIterable {
    case connection, listDocuments, open, pull, save
}

/// What the native chrome shows: PageState in src/web/bridge.ts.
struct PageState: Decodable, Equatable {
    struct Doc: Decodable, Equatable {
        var id: String
        var slug: String
        var title: String
        var main: String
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
    var leader: String?
    var visual = false
    var selection: Selection?
    var saving = false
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
    case forwardSync(file: String, line: Int, col: Int)
    case sourceScroll(file: String, line: Double)
    case problems([Problem])
    case goto(file: String, line: Int, col: Int?, approximate: Bool)
    case selectSource
    case latchScroll(file: String, line: Double)
    case menu(String)
    /// Vim registers written in one page, for the other; the body has them.
    case registers
    /// Text for the chat box, and a prompt that goes to Claude as it is.
    case ask(String), prompt(String)
    case chatState(ChatBoxState)
    case send(String)
    case interrupt

    private enum Keys: CodingKey { case type, state, text, kind, id, args, path, file, line, col, approximate, problems }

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
        case "forward-sync": self = .forwardSync(file: try string(.file), line: try c.decode(Int.self, forKey: .line), col: try c.decode(Int.self, forKey: .col))
        case "source-scroll": self = .sourceScroll(file: try string(.file), line: try c.decode(Double.self, forKey: .line))
        case "problems": self = .problems(try c.decode([Problem].self, forKey: .problems))
        case "goto": self = .goto(file: try string(.file), line: try c.decode(Int.self, forKey: .line), col: try c.decodeIfPresent(Int.self, forKey: .col), approximate: try c.decode(Bool.self, forKey: .approximate))
        case "select-source": self = .selectSource
        case "latch-scroll": self = .latchScroll(file: try string(.file), line: try c.decode(Double.self, forKey: .line))
        case "menu": self = .menu(try string(.text))
        case "registers": self = .registers
        case "ask": self = .ask(try string(.text))
        case "prompt": self = .prompt(try string(.text))
        case "chat-state": self = .chatState(try c.decode(ChatBoxState.self, forKey: .state))
        case "send": self = .send(try string(.text))
        case "interrupt": self = .interrupt
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown message \(other)")
        }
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
        webView = WKWebView(frame: .zero, configuration: config)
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
    func saveAll() async throws -> [String] {
        try await webView.callAsyncJavaScript("return await texdojo._saveAll()", arguments: [:], in: nil, contentWorld: .page) as? [String] ?? []
    }

    // Calls with an answer.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any],
              let method = (body["method"] as? String).flatMap(BridgeMethod.init) else { return (nil, "Not a TeX dojo call") }
        let args = body["args"] as? [Any] ?? []
        func string(_ i: Int) -> String? { args.indices.contains(i) ? args[i] as? String : nil }
        do {
            let json: Data
            switch method {
            case .connection:
                json = try await Server.shared.connectionJSON()
            case .listDocuments:
                json = try await Server.shared.listDocuments(query: string(0), archived: args.indices.contains(1) && args[1] as? Bool == true)
            case .open, .pull:
                guard let id = string(0) else { return (nil, "No document named") }
                if method == .open, delegate?.mayOpen(id) == false { return (nil, "It is open in another window") }
                json = try await Server.shared.open(id).json
            case .save:
                guard let id = string(0), args.indices.contains(1), let files = args[1] as? [String: String] else { return (nil, "Nothing to save") }
                let deleted = args.indices.contains(2) ? args[2] as? [String] ?? [] : []
                let options = args.indices.contains(4) ? args[4] as? [String: Any] : nil
                json = try await Server.shared.save(id, files: files, deleted: deleted, message: string(3), autosave: options?["autosave"] as? Bool ?? false)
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
