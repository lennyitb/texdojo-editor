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
    }
    struct Tab: Decodable, Equatable, Identifiable {
        var path: String
        var dirty: Bool
        var id: String { path }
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
    var saving = false
}

/// One-way messages from the page: PageMessage in src/web/bridge.ts.
enum PageMessage: Decodable {
    case ready
    case state(PageState)
    case message(String, isError: Bool)
    case clipboard(String)
    case command(String, args: String)

    private enum Keys: CodingKey { case type, state, text, kind, id, args }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "ready": self = .ready
        case "state": self = .state(try c.decode(PageState.self, forKey: .state))
        case "message": self = .message(try c.decode(String.self, forKey: .text), isError: try c.decode(String.self, forKey: .kind) == "error")
        case "clipboard": self = .clipboard(try c.decode(String.self, forKey: .text))
        case "command": self = .command(try c.decode(String.self, forKey: .id), args: try c.decode(String.self, forKey: .args))
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown message \(other)")
        }
    }
}

@MainActor protocol EditorBridgeDelegate: AnyObject {
    func page(_ message: PageMessage)
    /// The page asked to open a document. False when another window has it (that one comes forward).
    func mayOpen(_ id: String) -> Bool
}

/// The editor web view and its bridge.
@MainActor final class EditorBridge: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    let webView: WKWebView
    weak var delegate: EditorBridgeDelegate?

    override init() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(AppFiles(), forURLScheme: AppFiles.scheme)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        let content = config.userContentController
        content.addScriptMessageHandler(WeakReplyHandler(self), contentWorld: .page, name: "texdojo")
        content.add(WeakHandler(self), name: "texdojoPage")
        webView.navigationDelegate = self
        webView.underPageBackgroundColor = .textBackgroundColor
        #if DEBUG
        webView.isInspectable = true
        #endif
        webView.load(URLRequest(url: AppFiles.url("editor.html")))
    }

    func emit(_ channel: String, _ payload: Any = NSNull()) {
        webView.callAsyncJavaScript("texdojo._emit(channel, payload)", arguments: ["channel": channel, "payload": payload], in: nil, in: .page) { result in
            if case .failure(let error) = result { NSLog("texdojo: event %@ failed: %@", channel, error.localizedDescription) }
        }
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

    // One-way messages.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, JSONSerialization.isValidJSONObject(message.body) else { return }
        do {
            let data = try JSONSerialization.data(withJSONObject: message.body)
            delegate?.page(try JSONDecoder().decode(PageMessage.self, from: data))
        } catch {
            NSLog("texdojo: bad page message: %@", String(describing: error))
        }
    }

    // The page never leaves its own files; links open in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == AppFiles.scheme { return .allow }
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) }
        return .cancel
    }
}

// WKUserContentController keeps its handlers alive, and they would keep the web view alive.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: EditorBridge?
    init(_ target: EditorBridge) { self.target = target }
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

/// Serves the app's own web files (Resources/Web) at texdojo://app/. PDFs and images will come
/// from the same scheme, so bytes never cross the bridge as JSON.
final class AppFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "texdojo"
    static func url(_ file: String) -> URL { URL(string: "\(scheme)://app/\(file)")! }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let types = ["html": "text/html", "js": "text/javascript", "css": "text/css"]
        guard let url = task.request.url, url.host() == "app", url.pathComponents.count == 2,
              let type = types[url.pathExtension],
              let file = Bundle.main.url(forResource: url.lastPathComponent, withExtension: nil, subdirectory: "Web"),
              let data = try? Data(contentsOf: file)
        else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "\(type); charset=utf-8", "Content-Length": "\(data.count)"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
