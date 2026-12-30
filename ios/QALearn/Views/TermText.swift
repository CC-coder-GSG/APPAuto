import SwiftUI

/// 一段正文。带注释的术语有点状下划线，点按在词旁弹出注释气泡。
struct TermText: View {
    let text: AttributedString
    let notes: [TermNote]
    var soft = false
    @State private var shown: TermNote?
    @State private var at = CGPoint.zero

    var body: some View {
        Text(text).foregroundStyle(soft ? Color.inkSoft : .primary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .simultaneousGesture(SpatialTapGesture().onEnded { at = $0.location })
            .environment(\.openURL, OpenURLAction { url in
                guard let i = TermNote.index(url) else { return .systemAction }
                guard notes.indices.contains(i) else { return .handled }
                Task { // 等点按位置更新后再弹出
                    try? await Task.sleep(for: .milliseconds(30))
                    shown = notes[i]
                }
                return .handled
            })
            .popover(item: $shown, attachmentAnchor: .rect(.rect(CGRect(x: at.x - 14, y: at.y - 13, width: 28, height: 26))), arrowEdge: .bottom) { TermBubble(note: $0) }
    }
}

private struct TermBubble: View {
    let note: TermNote
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(note.zh).font(.headline)
            if note.en != note.zh, let en = note.en.nilIfBlank { Text(en).font(.footnote).foregroundStyle(Color.inkSoft) }
            Text(note.note).font(.subheadline).lineSpacing(4).fixedSize(horizontal: false, vertical: true)
            Text("编辑加注，非原文").font(.caption).foregroundStyle(Color.inkSoft)
        }
        .frame(minWidth: 180, maxWidth: 300, alignment: .leading).padding(18)
        .presentationCompactAdaptation(.popover).presentationBackground(Color.surface).accessibilityElement(children: .combine).accessibilityIdentifier("termBubble")
    }
}
