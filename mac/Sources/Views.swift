// The SwiftUI bars around the editor: file tabs and the status line.

import AppKit
import SwiftUI

struct FileTabBar: View {
    let model: WindowModel
    let select: (String) -> Void
    let close: (String) -> Void
    let drag: (String) -> NSItemProvider

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 2) {
                ForEach(model.page.tabs) { tab in
                    FileTab(tab: tab, active: tab.path == model.page.current, select: { select(tab.path) }, close: { close(tab.path) })
                        .onDrag { drag(tab.path) }
                }
            }
            .padding(.horizontal, 8)
            .frame(maxHeight: .infinity)
        }
        .scrollIndicators(.never)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Divider() }
    }
}

private struct FileTab: View {
    let tab: PageState.Tab
    let active: Bool
    let select: () -> Void
    let close: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Button(action: select) {
                Text(tab.path).font(.callout).fontWeight(active ? .semibold : .regular).foregroundStyle(active ? .primary : .secondary)
            }
            .accessibilityAddTraits(active ? .isSelected : [])
            Button(action: close) {
                Image(systemName: tab.dirty && !hovering ? "circle.fill" : "xmark")
                    .font(.system(size: tab.dirty && !hovering ? 7 : 9, weight: .semibold))
                    .foregroundStyle(tab.dirty && !hovering ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                    .frame(width: 16, height: 16)
            }
            .opacity(active || hovering || tab.dirty ? 1 : 0)
            .accessibilityLabel(tab.dirty ? "Close \(tab.path), edited" : "Close \(tab.path)")
        }
        .buttonStyle(.plain)
        .padding(.leading, 10).padding(.trailing, 4).padding(.vertical, 4)
        .background(active ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .capsule)
        .contentShape(.capsule)
        .onTapGesture(perform: select)
        .onHover { hovering = $0 }
    }
}

struct StatusBar: View {
    let model: WindowModel
    let updateClass: (String) -> Void

    var body: some View {
        HStack(spacing: 12) {
            if !model.page.mode.isEmpty {
                ModeBadge(mode: model.page.mode, active: !model.chatBoxActive)
                Text("\(model.page.line):\(model.page.col)").foregroundStyle(.secondary)
            }
            if model.page.cmdline.isEmpty {
                Text(model.message).foregroundStyle(model.messageIsError ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)).help(model.message)
            } else {
                Text(model.page.cmdline + "▏")
            }
            Spacer(minLength: 0)
            ForEach(model.docClasses.filter { $0.isLive || $0.isStale }) { c in
                if c.isLive { Text("\(c.name): live").foregroundStyle(.secondary).help("Follows every change to the class \(c.name)") } else {
                    Button("\(c.name): update") { updateClass(c.name) }.buttonStyle(.plain).foregroundStyle(.tint).help("The class \(c.name) has changed since this document pinned it")
                }
            }
            Text(model.page.showcmd.replacing(" ", with: "␣")).foregroundStyle(.secondary)
        }
        .font(.system(size: 11, design: .monospaced))
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .top) { Divider() }
    }
}

/// The vim mode in the colors the web app gives it: normal in the accent, insert green,
/// visual in the comments' orange, replace red. The badge of the editor that doesn't have the
/// keys (the document's editor or the chat box) is gray, still naming its mode.
struct ModeBadge: View {
    let mode: String
    var text: String?
    var active = true

    var body: some View {
        Text(text ?? mode)
            .font(.system(size: 11, weight: .semibold, design: .monospaced))
            .foregroundStyle(active ? AnyShapeStyle(Self.ink(mode)) : AnyShapeStyle(.secondary))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(active ? AnyShapeStyle(Self.color(mode)) : AnyShapeStyle(.quaternary), in: .rect(cornerRadius: 4))
            .animation(.easeOut(duration: 0.15), value: active)
            .accessibilityLabel("Vim mode \(mode)" + (active ? "" : ", not the editor with the keys"))
    }

    static func color(_ mode: String) -> Color {
        switch mode {
        case "INSERT": adaptive(0x2a7a4b, 0x6fcf97)
        case _ where mode.hasPrefix("V"): adaptive(0xb4470f, 0xf2995f)
        case "REPLACE": adaptive(0xb3261e, 0xff7b72)
        default: adaptive(0x2c3fd1, 0x8f9bff)
        }
    }
    private static func ink(_ mode: String) -> Color {
        mode.hasPrefix("V") || mode == "REPLACE" ? .white : adaptive(0xffffff, 0x0e0f12)
    }
    /// app.css's light and dark values.
    private static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { a in
            let v = a.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(v >> 16 & 0xff) / 255, green: CGFloat(v >> 8 & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
        })
    }
}
