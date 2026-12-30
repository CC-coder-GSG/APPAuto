import SwiftUI

struct MarkdownView: View {
    let blocks: [MDBlock]
    var soft = false
    private var notes: [TermNote] = []
    private var marked: [String: AttributedString] = [:]
    init(_ text: String, soft: Bool = false, notes: [TermNote] = [], english: Bool = false) {
        blocks = Markdown.parse(text); self.soft = soft; self.notes = notes
        if !notes.isEmpty { marked = Markdown.mark(blocks, notes, english: english) }
    }
    private init(_ blocks: [MDBlock], soft: Bool, in outer: MarkdownView) { self.blocks = blocks; self.soft = soft; notes = outer.notes; marked = outer.marked }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, b in block(b) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func block(_ b: MDBlock) -> some View {
        switch b {
        case .heading(let level, let t):
            text(t, plain: true).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline).padding(.top, 8).accessibilityAddTraits(.isHeader)
        case .paragraph(let t): text(t).lineSpacing(7)
        case .code(let t):
            ScrollView(.horizontal) {
                Text(t).font(.system(.footnote, design: .monospaced)).lineSpacing(4).foregroundStyle(Color(red: 0.96, green: 0.94, blue: 0.92)).textSelection(.enabled).padding(16)
            }
            .background(Color(red: 0.13, green: 0.115, blue: 0.105), in: .rect(cornerRadius: 18, style: .continuous))
        case .quote(let inner):
            MarkdownView(inner, soft: true, in: self).padding(14).background(Color.sunken, in: .rect(cornerRadius: 16, style: .continuous))
        case .list(let ordered, let start, let items):
            VStack(alignment: .leading, spacing: 9) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, item in
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Text(ordered ? "\(start + i)." : "•").monospacedDigit().foregroundStyle(Color.inkSoft)
                        MarkdownView(item, soft: soft, in: self)
                    }
                }
            }
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: 20, verticalSpacing: 10) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { i, r in
                        GridRow { ForEach(Array(r.enumerated()), id: \.offset) { _, c in text(c).font(.subheadline.weight(i == 0 ? .semibold : .regular)).frame(maxWidth: 260, alignment: .leading) } }
                        if i < rows.count - 1 { Divider() }
                    }
                }
                .padding(14)
            }
            .background(Color.sunken.opacity(0.6), in: .rect(cornerRadius: 16, style: .continuous))
        case .image(let url, let alt):
            AsyncImage(url: url) { p in
                if let img = p.image { img.resizable().scaledToFit().clipShape(.rect(cornerRadius: 16, style: .continuous)) }
                else if p.error != nil { Link(destination: url) { Label(alt.nilIfBlank ?? "查看图片", systemImage: "photo").font(.subheadline) } }
                else { RoundedRectangle(cornerRadius: 16).fill(Color.sunken).frame(height: 160) }
            }
            .accessibilityLabel(alt.nilIfBlank ?? "图片")
        case .rule: Divider().padding(.vertical, 6)
        }
    }

    @ViewBuilder private func text(_ s: String, plain: Bool = false) -> some View {
        if !plain, let a = marked[s] { TermText(text: styled(a), notes: notes, soft: soft) }
        else { Text(styled(Markdown.inline(s))).foregroundStyle(soft ? Color.inkSoft : .primary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
    }
    private func styled(_ source: AttributedString) -> AttributedString {
        var a = source
        for run in a.runs where run.inlinePresentationIntent?.contains(.code) == true { a[run.range].backgroundColor = Color.sunken }
        for run in source.runs where run.link.flatMap(TermNote.index) != nil {
            a[run.range].foregroundColor = soft ? .inkSoft : .primary
            a[run.range].underlineStyle = Text.LineStyle(pattern: .dot, color: .accentColor)
        }
        return a
    }
}
