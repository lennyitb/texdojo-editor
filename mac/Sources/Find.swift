// "/", "?" and ⌘F: the find and replace panel. It slides out of the editor's right edge over
// the preview like a folder tab, where the Electron app's form is (src/renderer/search.ts),
// but it is made of AppKit controls. It is vim search underneath: the search runs in the
// editor page (FindSession), this panel sends it what is typed and pressed (FindOp in
// src/web/bridge.ts), and the page answers with the count. Enter commits like /pattern<CR>, so
// n and N carry on in the editor; Esc puts the cursor back. Tab goes to the replace field.

import AppKit

@MainActor final class FindBar: NSView, NSTextFieldDelegate {
    /// An op for the page's "find" event.
    var send: ([String: Any]) -> Void = { _ in }
    /// After Enter, Esc or the close button: the editor takes the keys back.
    var closed: () -> Void = {}
    private(set) var isOpen = false
    private(set) var forward = true

    // rounded rectangles throughout, as macOS drew controls before 26's capsules
    let findField = FindBar.field("Find", label: "Search")
    let replaceField = FindBar.field("Replace  (\\1, & and \\u work)", label: "Replace")
    let count = NSTextField(labelWithString: "")
    let matchCase = NSButton()
    let regex = NSButton()
    private let arrows = NSSegmentedControl()
    private let card = Card()
    private var slide: NSLayoutConstraint!
    /// What the page last heard, so a repeated action sends nothing.
    private var sent: (String, Bool, Bool)?

    static let width: CGFloat = 400
    /// The card's left corners, tucked under the editor's edge so the tab looks cut off there.
    private static let tuck: CGFloat = 16
    /// Room around the card for its shadow, which this view would clip.
    static let room: CGFloat = 18
    private var shownX: CGFloat { -Self.tuck }
    private var hiddenX: CGFloat { -(Self.width + Self.tuck + Self.room) }

    private static func field(_ placeholder: String, label: String) -> NSTextField {
        let f = NSTextField()
        f.placeholderString = placeholder
        f.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize(for: .regular), weight: .regular)
        f.bezelStyle = .roundedBezel
        f.controlSize = .regular
        f.usesSingleLineMode = true
        f.lineBreakMode = .byClipping
        f.cell?.isScrollable = true
        f.cell?.wraps = false
        f.setAccessibilityLabel(label)
        f.setContentHuggingPriority(.defaultLow, for: .horizontal)
        f.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return f
    }

    private func button(_ title: String, _ action: Selector, tip: String) -> NSButton {
        let b = NSButton(title: title, target: self, action: action)
        b.bezelStyle = .push
        b.controlSize = .regular
        b.borderShape = .roundedRectangle
        b.toolTip = tip
        return b
    }

    init() {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        wantsLayer = true
        layer?.masksToBounds = true // the card hides behind the editor's edge
        isHidden = true
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel("Find and replace")
        findField.delegate = self
        replaceField.delegate = self

        for (b, title, tip) in [(matchCase, "Aa", "Match case"), (regex, ".*", "Vim regex (off: plain text)")] {
            b.title = title
            b.setButtonType(.pushOnPushOff)
            b.bezelStyle = .push
            b.controlSize = .regular
            b.borderShape = .roundedRectangle
            b.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize(for: .regular), weight: .semibold)
            b.toolTip = tip
            b.setAccessibilityLabel(tip)
            b.target = self
            b.action = #selector(optionChanged)
        }
        regex.state = .on

        arrows.segmentCount = 2
        arrows.trackingMode = .momentary
        arrows.controlSize = .regular
        arrows.borderShape = .roundedRectangle
        for (i, symbol, tip) in [(0, "chevron.up", "Previous match (⇧⏎; N after)"), (1, "chevron.down", "Next match (n after)")] {
            arrows.setImage(NSImage(systemSymbolName: symbol, accessibilityDescription: tip), forSegment: i)
            arrows.setToolTip(tip, forSegment: i)
        }
        arrows.target = self
        arrows.action = #selector(arrowClicked)

        let replace = button("Replace", #selector(replaceOne), tip: "Replace this match and go to the next (⏎ in the field)")
        let all = button("All", #selector(replaceAll), tip: "Replace every match (⌘⏎); u undoes them all")
        let close = NSButton(image: NSImage(systemSymbolName: "xmark.circle.fill", accessibilityDescription: "Close")!, target: self, action: #selector(closeClicked))
        close.isBordered = false
        close.contentTintColor = .tertiaryLabelColor
        close.toolTip = "Close and put the cursor back (⎋)"

        count.font = .monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
        count.textColor = .secondaryLabelColor
        let hint = NSTextField(labelWithString: "⏎ search · ⇥ replace · ⎋ cancel · n/N after")
        hint.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        hint.textColor = .tertiaryLabelColor
        hint.alignment = .right
        hint.lineBreakMode = .byTruncatingHead
        hint.setContentHuggingPriority(.defaultLow, for: .horizontal)
        hint.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        func group(_ views: [NSView], equal: Bool) -> NSStackView {
            let g = NSStackView(views: views)
            g.orientation = .horizontal
            g.alignment = .centerY
            g.spacing = 6
            g.distribution = equal ? .fillEqually : .fill
            return g
        }
        // two columns: the fields line up on the left, the buttons share one width on the right;
        // the count and the hint run under both
        let footer = group([count, hint, close], equal: false)
        let grid = NSGridView(views: [
            [findField, group([matchCase, regex, arrows], equal: false)],
            [replaceField, group([replace, all], equal: true)],
            [footer, NSGridCell.emptyContentView],
        ])
        grid.rowSpacing = 8
        grid.columnSpacing = 8
        grid.yPlacement = .center
        grid.column(at: 1).xPlacement = .fill
        grid.mergeCells(inHorizontalRange: NSRange(location: 0, length: 2), verticalRange: NSRange(location: 2, length: 1))
        grid.cell(atColumnIndex: 0, rowIndex: 2).xPlacement = .fill
        grid.row(at: 2).topPadding = -2
        matchCase.widthAnchor.constraint(equalTo: regex.widthAnchor).isActive = true

        let glass = NSGlassEffectView()
        glass.cornerRadius = Card.radius
        for v in [glass, grid, card] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false }
        card.addSubview(glass)
        card.addSubview(grid)
        addSubview(card)
        slide = card.leadingAnchor.constraint(equalTo: leadingAnchor, constant: hiddenX)
        NSLayoutConstraint.activate([
            glass.leadingAnchor.constraint(equalTo: card.leadingAnchor),
            glass.trailingAnchor.constraint(equalTo: card.trailingAnchor),
            glass.topAnchor.constraint(equalTo: card.topAnchor),
            glass.bottomAnchor.constraint(equalTo: card.bottomAnchor),
            grid.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Self.tuck + 12),
            grid.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
            grid.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            grid.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -10),
            slide,
            card.topAnchor.constraint(equalTo: topAnchor, constant: Self.room),
            card.widthAnchor.constraint(equalToConstant: Self.width + Self.tuck),
            widthAnchor.constraint(equalToConstant: Self.width + Self.room),
            heightAnchor.constraint(equalTo: card.heightAnchor, constant: 2 * Self.room),
        ])
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    /// Clicks beside the card, in the room left for its shadow, go to the preview under it.
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard isOpen, let superview else { return nil }
        return card.frame.contains(convert(point, from: superview)) ? super.hitTest(point) : nil
    }

    // ------------------------------------------------------------------ from the page

    /// The page began a search ("/", "?" or ⌘F): out it comes, with the caret in the field.
    func show(forward: Bool, matchCase: Bool, regex: Bool) {
        self.forward = forward
        findField.placeholderString = forward ? "Find  (vim regex)" : "Find backward  (vim regex)"
        findField.stringValue = ""
        self.matchCase.state = matchCase ? .on : .off
        self.regex.state = regex ? .on : .off
        sent = ("", matchCase, regex)
        update(count: "", bad: false)
        if !isOpen {
            isOpen = true
            isHidden = false
            superview?.layoutSubtreeIfNeeded()
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.22
                context.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.25, 1)
                context.allowsImplicitAnimation = true
                slide.animator().constant = shownX
                superview?.layoutSubtreeIfNeeded()
            }
        }
        window?.makeFirstResponder(findField)
    }

    /// The page's answer: the count, red when nothing matches, and the query from the history.
    func update(count text: String, bad: Bool, query: String? = nil) {
        if let query {
            setFind(query)
            sent = (query, matchCase.state == .on, regex.state == .on)
        }
        count.stringValue = text
        let color: NSColor = bad ? .systemRed : .labelColor
        findField.textColor = color
        (findField.currentEditor() as? NSTextView)?.textColor = color
    }

    /// Cancels without a word to anyone but the page: the window went home or to another document.
    func dismiss() { finish(commit: false, refocus: false) }

    // ------------------------------------------------------------------ to the page

    private func setFind(_ text: String) {
        if let editor = findField.currentEditor() {
            editor.string = text
            editor.selectedRange = NSRange(location: (text as NSString).length, length: 0)
        } else { findField.stringValue = text }
    }

    private func sendQuery() {
        let now = (findField.stringValue, matchCase.state == .on, regex.state == .on)
        if let sent, sent == now { return }
        sent = now
        send(["op": "query", "query": now.0, "matchCase": now.1, "regex": now.2])
    }

    private func finish(commit: Bool, refocus: Bool = true) {
        guard isOpen else { return }
        isOpen = false
        send(["op": "close", "commit": commit])
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.18
            context.allowsImplicitAnimation = true
            slide.animator().constant = hiddenX
            superview?.layoutSubtreeIfNeeded()
        } completionHandler: { [weak self] in
            Task { @MainActor in if self?.isOpen == false { self?.isHidden = true } }
        }
        if refocus { closed() }
    }

    private func step(_ next: Bool) { send(["op": "step", "next": next]) }

    @objc private func optionChanged() { sendQuery() }
    @objc private func arrowClicked() { step(arrows.selectedSegment == 1) }
    @objc private func closeClicked() { finish(commit: false) }
    @objc private func replaceOne() {
        sendQuery()
        send(["op": "replace", "with": replaceField.stringValue])
    }
    @objc private func replaceAll() {
        sendQuery()
        send(["op": "replace-all", "with": replaceField.stringValue])
    }

    /// ⌃W in the search field: the word before the caret goes, as on vim's command line.
    private func deleteWord() {
        let text = findField.stringValue
        let kept = text.replacingOccurrences(of: #"\s*\S+\s*$"#, with: "", options: .regularExpression)
        setFind(kept)
        sendQuery()
    }

    // ------------------------------------------------------------------ keys

    func controlTextDidChange(_ note: Notification) {
        if note.object as? NSTextField === findField { sendQuery() }
    }

    /// The keys the web form has: Enter, ⇧Enter, ⌘Enter, Tab, Esc, ⌃C, ⌃[, ↑↓ (and ⌃P ⌃N) for the history.
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        let inFind = control === findField
        let flags = NSApplication.shared.currentEvent?.modifierFlags.intersection(.deviceIndependentFlagsMask) ?? []
        if let event = NSApplication.shared.currentEvent, event.type == .keyDown, controlKey(event, inFind: inFind) { return true }
        switch selector {
        case #selector(NSResponder.cancelOperation(_:)):
            finish(commit: false)
        case #selector(NSResponder.insertTab(_:)), #selector(NSResponder.insertBacktab(_:)):
            window?.makeFirstResponder(inFind ? replaceField : findField) // which selects what is in it
        case #selector(NSResponder.insertNewline(_:)), #selector(NSResponder.insertLineBreak(_:)), #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)):
            if flags.contains(.command) || flags.contains(.control) { replaceAll() }
            else if !inFind { replaceOne() }
            else if flags.contains(.shift) { step(false) }
            else {
                sendQuery()
                finish(commit: true)
            }
        case #selector(NSResponder.moveUp(_:)) where inFind:
            send(["op": "history", "up": true])
        case #selector(NSResponder.moveDown(_:)) where inFind:
            send(["op": "history", "up": false])
        default:
            return false
        }
        return true
    }

    /// ⌃C and ⌃[ cancel, ⌃W deletes a word: keys the text system has no command for.
    private func controlKey(_ event: NSEvent, inFind: Bool) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .control else { return false }
        switch event.charactersIgnoringModifiers {
        case "c", "[": finish(commit: false)
        case "w" where inFind: deleteWord()
        default: return false
        }
        return true
    }

    /// ⌘Enter and the ⌃ keys, which reach the window as key equivalents before the field sees them.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard isOpen, let editor = window?.firstResponder as? NSTextView, let field = editor.delegate as? NSTextField,
              field === findField || field === replaceField else { return super.performKeyEquivalent(with: event) }
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if flags == .command, event.specialKey == .carriageReturn || event.specialKey == .enter {
            replaceAll()
            return true
        }
        if controlKey(event, inFind: field === findField) { return true }
        return super.performKeyEquivalent(with: event)
    }
}

/// The card's shadow follows its rounded outline: a shadow taken from what is drawn in it would
/// fall from every label and button on the glass.
private final class Card: NSView {
    static let radius: CGFloat = 14
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = false
        layer?.shadowColor = NSColor.black.cgColor
        layer?.shadowOpacity = 0.22
        layer?.shadowRadius = 9
        layer?.shadowOffset = CGSize(width: 0, height: -3)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        layer?.shadowPath = CGPath(roundedRect: bounds, cornerWidth: Self.radius, cornerHeight: Self.radius, transform: nil)
    }
}
