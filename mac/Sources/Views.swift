// The SwiftUI bars around the editor: file tabs and the status line.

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
                Text(model.page.mode).fontWeight(.semibold)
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
