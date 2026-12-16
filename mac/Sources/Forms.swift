// The forms: a new or duplicated document, renaming one, and making or importing a class.

import SwiftUI

/// A titled form with a button that works until the server has answered.
private struct FormSheet<Content: View>: View {
    let title: String
    let button: String
    var isReady = true
    let cancel: () -> Void
    /// Does it, or throws what to say in the form.
    let submit: () async throws -> Void
    @ViewBuilder let content: Content
    @State private var problem: String?
    @State private var isWorking = false

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section { content } header: { Text(title) } footer: { if let problem { Text(problem).foregroundStyle(.red).frame(maxWidth: .infinity, alignment: .leading) } }
            }
            .formStyle(.grouped).disabled(isWorking).scrollDisabled(true).fixedSize(horizontal: false, vertical: true)
            HStack {
                if isWorking { ProgressView().controlSize(.small) }
                Spacer()
                Button("Cancel", role: .cancel, action: cancel).keyboardShortcut(.cancelAction)
                Button(button, action: go).keyboardShortcut(.defaultAction).disabled(!isReady || isWorking)
            }
            .padding([.horizontal, .bottom], 20)
        }
        .frame(width: 480)
    }
    private func go() {
        (isWorking, problem) = (true, nil)
        Task {
            do { try await submit() } catch { problem = error.localizedDescription }
            isWorking = false
        }
    }
}

private struct Refusal: LocalizedError {
    let errorDescription: String?
    static let slug = Refusal(errorDescription: "A short name takes up to 40 lower-case letters, digits and dashes.")
}

struct NewDocumentForm: View {
    let docs: [DocumentInfo]
    let copyOf: DocumentInfo?
    @State var template: String
    let startsWithFolder: Bool
    let done: (DocumentInfo?) -> Void
    @State private var title = ""
    @State private var slug = ""
    @State private var engine = "lualatex"
    @State private var folder: URL?
    @State private var scan: FolderScan?
    @State private var main = ""
    @State private var unreadable: String?

    var body: some View {
        FormSheet(title: copyOf == nil ? "New document" : "Duplicate document", button: "Create", isReady: !title.trimmingCharacters(in: .whitespaces).isEmpty && (template != "folder" || scan?.files.isEmpty == false), cancel: { done(nil) }, submit: create) {
            TextField("Name", text: $title, prompt: Text("Lab 10: Resonance"))
            TextField(text: $slug, prompt: Text("Picked for you")) { Text("Short name"); Text("For links and SSH.") }
            Picker("Start from", selection: $template) {
                Text("Article").tag("article")
                Text("Snippets (equations and figures)").tag("snippets")
                Text("Empty").tag("empty")
                Text("A folder on this Mac…").tag("folder")
                Divider()
                ForEach(docs) { Text("Copy of \($0.title)").tag($0.slug) }
            }
            if template == "folder" {
                LabeledContent(folder.map { ($0.path as NSString).abbreviatingWithTildeInPath } ?? "No folder picked") { Button("Choose…", action: pick) }
                if let scan {
                    Text("\(scan.files.count) files, \(scan.bytes.formatted(.byteCount(style: .file))). Build output and hidden files stay behind" + (scan.skipped.isEmpty ? "." : "; \(scan.skipped.count) more left out (\(Set(scan.skipped).sorted().joined(separator: ", "))).")).font(.callout).foregroundStyle(.secondary)
                    let mains = scan.mains.isEmpty ? scan.files.map(\.path).filter { $0.hasSuffix(".tex") } : scan.mains
                    if !mains.isEmpty { Picker("Main file", selection: $main) { ForEach(mains, id: \.self) { Text($0).tag($0) } } }
                }
                if let unreadable { Text(unreadable).foregroundStyle(.red) }
            }
            Picker("Engine", selection: $engine) { Text("LuaLaTeX").tag("lualatex"); Text("pdfLaTeX").tag("pdflatex"); Text("XeLaTeX").tag("xelatex") }
        }
        .onAppear {
            if let copyOf { (title, template, engine) = ("\(copyOf.title) (copy)", copyOf.slug, copyOf.engine) }
            if startsWithFolder { template = "folder" }
        }
        .onChange(of: template) { _, now in if now == "folder", folder == nil { pick() } }
    }

    private func pick() {
        let panel = NSOpenPanel()
        (panel.canChooseDirectories, panel.canChooseFiles) = (true, false)
        panel.message = "Choose a folder with a LaTeX document. Its files are copied."
        Task {
            guard await panel.begin() == .OK, let url = panel.url else { return }
            do {
                let found = try await Task.detached { try FolderScan(url) }.value
                (folder, scan, unreadable) = (url, found, found.files.isEmpty ? "That folder has no files to copy." : nil)
                main = found.mains.first ?? found.files.map(\.path).first { $0.hasSuffix(".tex") } ?? ""
                if title.isEmpty { title = url.lastPathComponent }
                if let e = found.engine { engine = e }
            } catch { unreadable = "Could not read the folder: \(error.localizedDescription)" }
        }
    }

    private func create() async throws {
        let title = title.trimmingCharacters(in: .whitespaces), slug = slug.trimmingCharacters(in: .whitespaces)
        if !slug.isEmpty, !Names.isSlug(slug) { throw Refusal.slug }
        if template == "folder", let folder {
            done(try await Server.shared.create(title: title, slug: slug, engine: engine, from: folder, main: main.isEmpty ? nil : main))
        } else { done(try await Server.shared.create(title: title, slug: slug, template: template, engine: engine)) }
    }
}

struct RenameForm: View {
    let doc: DocumentInfo
    let done: (DocumentInfo?) -> Void
    @State private var title = ""
    @State private var slug = ""

    var body: some View {
        FormSheet(title: "Rename document", button: "Rename", isReady: !title.trimmingCharacters(in: .whitespaces).isEmpty, cancel: { done(nil) }, submit: rename) {
            TextField("Name", text: $title)
            TextField(text: $slug) { Text("Short name"); Text("For links and SSH. A new one frees the old one, so SSH settings need the new name too.") }
        }
        .onAppear { (title, slug) = (doc.title, doc.slug) }
    }
    private func rename() async throws {
        let title = title.trimmingCharacters(in: .whitespaces), slug = slug.trimmingCharacters(in: .whitespaces)
        guard Names.isSlug(slug) else { throw Refusal.slug }
        var patch: [String: any Sendable] = [:]
        if title != doc.title { patch["title"] = title }
        if slug != doc.slug { patch["slug"] = slug }
        done(patch.isEmpty ? nil : try await Server.shared.update(doc.id, patch))
    }
}

struct NewClassForm: View {
    let classes: [ClassInfo]
    @State var name: String
    let done: (ClassInfo?) -> Void
    @State private var from = "article"
    @State private var github = false

    var body: some View {
        FormSheet(title: "New document class", button: "Create", isReady: !name.isEmpty, cancel: { done(nil) }, submit: {
            guard Names.isSlug(name) else { throw Refusal.slug }
            done(try await Server.shared.createClass(name, from: from, github: github))
        }) {
            TextField(text: $name, prompt: Text("twocol")) { Text("Name"); Text("What \\documentclass{…} takes.") }
            Picker("Start from", selection: $from) {
                Text("An article with one or two columns").tag("article")
                Text("Blank").tag("blank")
                ForEach(classes) { Text("Copy of \($0.name)").tag($0.name) }
            }
            Toggle("Also make a private GitHub repo and keep it in sync", isOn: $github)
        }
    }
}

struct LinkClassForm: View {
    @State var url: String
    let done: (ClassInfo?) -> Void
    @State private var name = ""

    var body: some View {
        FormSheet(title: "Link a class repo", button: "Import", isReady: !url.trimmingCharacters(in: .whitespaces).isEmpty, cancel: { done(nil) }, submit: {
            done(try await Server.shared.linkClass(url.trimmingCharacters(in: .whitespaces), name: name.trimmingCharacters(in: .whitespaces)))
        }) {
            TextField("Repository", text: $url, prompt: Text("owner/repo or an https address"))
            TextField(text: $name, prompt: Text("The repo's name")) { Text("Class name"); Text("When the .cls is named differently.") }
        }
    }
}
