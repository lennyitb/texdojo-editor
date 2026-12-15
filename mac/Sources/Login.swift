// Where the server's address and token come from: the environment, the Keychain (signing in
// from the app), or the login `texdojo login` saved for the command line.

import Foundation
import Security

struct Login: Equatable, Sendable {
    var url: String
    var token: String

    enum Source: String, Sendable { case environment, keychain, commandLine }

    static func find(environment: [String: String] = ProcessInfo.processInfo.environment) -> (login: Login, source: Source)? {
        if let url = environment["TEXDOJO_URL"], let token = environment["TEXDOJO_TOKEN"], !url.isEmpty, !token.isEmpty {
            return (Login(url: url, token: token), .environment)
        }
        if let saved = Keychain.app.read() { return (saved, .keychain) }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let config = environment["XDG_CONFIG_HOME"].map { URL(filePath: $0) } ?? home.appending(path: ".config")
        for dir in [home.appending(path: "Library/Application Support"), config] {
            if let text = try? String(contentsOf: dir.appending(path: "texdojo/login.toml"), encoding: .utf8), let login = parse(toml: text) { return (login, .commandLine) }
        }
        return nil
    }

    static func parse(toml: String) -> Login? {
        func value(_ key: String) -> String? {
            for line in toml.split(whereSeparator: \.isNewline) {
                let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                guard parts.count == 2, parts[0] == key, parts[1].hasPrefix("\"") else { continue }
                let quoted = parts[1].dropFirst()
                if let end = quoted.firstIndex(of: "\"") { return String(quoted[..<end]) }
            }
            return nil
        }
        guard let url = value("url"), let token = value("token"), !url.isEmpty, !token.isEmpty else { return nil }
        return Login(url: url, token: token)
    }

    /// What was typed as a server: https unless it says otherwise, or is this Mac.
    static func address(_ typed: String) -> String {
        let s = typed.trimmingCharacters(in: .whitespacesAndNewlines).replacing(/\/+$/, with: "")
        if s.isEmpty || s.contains("://") { return s }
        return (s.hasPrefix("localhost") || s.hasPrefix("127.0.0.1") ? "http://" : "https://") + s
    }
}

/// One login in the user's Keychain: the server as the account, the token as the password.
struct Keychain: Sendable {
    static let app = Keychain(service: "zone.lenny.texdojo.native")
    let service: String

    private var query: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: service] }

    func read() -> Login? {
        var found: CFTypeRef?
        let ask = query.merging([kSecReturnAttributes: true, kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(ask as CFDictionary, &found) == errSecSuccess, let item = found as? [CFString: Any],
              let url = item[kSecAttrAccount] as? String, let data = item[kSecValueData] as? Data else { return nil }
        return Login(url: url, token: String(decoding: data, as: UTF8.self))
    }

    func save(_ login: Login) throws {
        delete()
        let item = query.merging([kSecAttrAccount: login.url, kSecAttrLabel: "TeX dojo", kSecValueData: Data(login.token.utf8)]) { $1 }
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw ServerError(status: 0, message: "The Keychain did not save the token: \(SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)")")
        }
    }

    func delete() { SecItemDelete(query as CFDictionary) }
}
