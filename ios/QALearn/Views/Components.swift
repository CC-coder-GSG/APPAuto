import SwiftUI

extension Color {
    static let canvas = Color(.canvas), surface = Color(.surface), sunken = Color(.sunken), inkSoft = Color(.inkSoft), good = Color(.good), bad = Color(.bad)
}

/// 页面底色。顶部一层很淡的暖色，让导航栏和标签栏的玻璃有内容可折射。
struct Backdrop: View {
    var body: some View {
        Color.canvas.overlay(alignment: .top) {
            LinearGradient(colors: [Color.accentColor.opacity(0.16), .clear], startPoint: .top, endPoint: .bottom).frame(height: 340)
        }
        .ignoresSafeArea()
    }
}

extension View {
    func card(padding: CGFloat = 0) -> some View {
        self.padding(padding).frame(maxWidth: .infinity, alignment: .leading).background(Color.surface, in: .rect(cornerRadius: 24, style: .continuous))
    }
    /// 普通页面的统一外框：底色、边距、阅读宽度。
    func page() -> some View {
        self.padding(.horizontal, 18).padding(.bottom, 28).frame(maxWidth: 720).frame(maxWidth: .infinity)
    }
}

struct Page<Content: View>: View {
    var spacing: CGFloat = 26
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView { VStack(alignment: .leading, spacing: spacing) { content }.page() }.background(Backdrop())
    }
}

struct SectionTitle<Trailing: View>: View {
    let text: String
    @ViewBuilder var trailing: Trailing
    init(_ text: String, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) { self.text = text; self.trailing = trailing() }
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(text).font(.title3.bold()).accessibilityAddTraits(.isHeader)
            Spacer()
            trailing.font(.subheadline)
        }
        .padding(.horizontal, 4)
    }
}

/// 白色圆角列表，行间细线。
struct RowList<Data: RandomAccessCollection, Row: View>: View where Data.Element: Identifiable {
    let data: Data
    @ViewBuilder var row: (Data.Element) -> Row
    var body: some View {
        VStack(spacing: 0) {
            ForEach(data) { x in
                row(x).padding(.horizontal, 16).padding(.vertical, 14).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).contentShape(.rect)
                if x.id != data.last?.id { Divider().padding(.leading, 16) }
            }
        }
        .card()
    }
}

/// 列表行里的按钮：点击区域铺满整行，包括外层留出的边距；排版不变。
struct RowButtonStyle: ButtonStyle {
    /// 右侧还有别的按钮时，不向右扩大，避免抢走它的点击。
    var beside = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.rowArea(beside: beside).opacity(!enabled ? 0.5 : configuration.isPressed ? 0.6 : 1)
    }
}
extension ButtonStyle where Self == RowButtonStyle {
    static var row: RowButtonStyle { RowButtonStyle() }
    static var rowBeside: RowButtonStyle { RowButtonStyle(beside: true) }
}
extension View {
    func rowArea(beside: Bool = false) -> some View {
        let right: CGFloat = beside ? 0 : 16
        return frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .padding(EdgeInsets(top: 13, leading: 16, bottom: 13, trailing: right)).contentShape(.rect)
            .padding(EdgeInsets(top: -13, leading: -16, bottom: -13, trailing: -right))
    }
}

struct RowText: View {
    let title: String
    var note = ""
    var detail: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.body.weight(.semibold)).foregroundStyle(Color.primary)
            if let detail = detail?.nilIfBlank { Text(detail).font(.subheadline).foregroundStyle(Color.inkSoft).lineLimit(2) }
            if !note.isEmpty { Text(note).font(.footnote).foregroundStyle(Color.inkSoft) }
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect) // 空白处也能点
    }
}

struct Lead: View {
    let icon: String
    var tint = Color.accentColor
    var body: some View {
        Image(systemName: icon).font(.system(size: 17, weight: .semibold)).foregroundStyle(tint).frame(width: 40, height: 40)
            .background(tint.opacity(0.13), in: .rect(cornerRadius: 12, style: .continuous)).accessibilityHidden(true)
    }
}

struct Tag: View {
    let text: String
    var tint = Color.inkSoft
    init(_ text: String, _ tint: Color = .inkSoft) { self.text = text; self.tint = tint }
    var body: some View {
        Text(text).font(.footnote.weight(.medium)).foregroundStyle(tint).padding(.horizontal, 9).padding(.vertical, 3).background(tint.opacity(0.13), in: .capsule)
    }
}

struct Chevron: View {
    var body: some View { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true) }
}

struct Notice: View {
    let icon: String
    let text: String
    var tint = Color.accentColor
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: icon).foregroundStyle(tint).accessibilityHidden(true)
            Text(text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14).background(tint.opacity(0.1), in: .rect(cornerRadius: 18, style: .continuous))
    }
}

/// 可横向滑动的筛选按钮，选中项用着色玻璃。
struct FilterBar<ID: Hashable>: View {
    let items: [(id: ID, title: String)]
    @Binding var selection: ID
    var body: some View {
        ScrollView(.horizontal) {
            GlassEffectContainer(spacing: 10) {
                HStack(spacing: 10) {
                    ForEach(items, id: \.id) { x in
                        let on = x.id == selection
                        Button { withAnimation(.smooth(duration: 0.25)) { selection = x.id } } label: {
                            Text(x.title).font(.subheadline.weight(on ? .semibold : .regular)).foregroundStyle(on ? Color.white : .primary)
                                .padding(.horizontal, 16).frame(minHeight: 40).contentShape(.capsule)
                        }
                        .buttonStyle(.plain).glassEffect(on ? .regular.tint(.accentColor).interactive() : .regular.interactive(), in: .capsule)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
                .padding(.horizontal, 18).padding(.vertical, 6)
            }
        }
        .scrollIndicators(.hidden).padding(.horizontal, -18).sensoryFeedback(.selection, trigger: selection)
    }
}

struct ToastView: View {
    @Binding var text: String?
    var body: some View {
        ZStack {
            if let text {
                Text(text).font(.subheadline.weight(.medium)).multilineTextAlignment(.center).padding(.horizontal, 20).padding(.vertical, 13)
                    .glassEffect(.regular.tint(Color.surface.opacity(0.8)), in: .rect(cornerRadius: 24)).padding(.horizontal, 24).padding(.top, 58)
                    .transition(.move(edge: .top).combined(with: .opacity)).accessibilityIdentifier("toast")
                    .task(id: text) {
                        AccessibilityNotification.Announcement(text).post()
                        try? await Task.sleep(for: .seconds(3))
                        if !Task.isCancelled { self.text = nil }
                    }
            }
        }
        .animation(.smooth, value: text)
    }
}

/// 加载 → 内容 / 出错重试。
struct Loader<Value, Content: View>: View {
    @Environment(AppModel.self) private var model
    let load: () async throws -> Value
    @ViewBuilder let content: (Value) -> Content
    @State private var value: Value?
    @State private var error: String?
    @State private var attempt = 0

    init(_ load: @escaping () async throws -> Value, @ViewBuilder content: @escaping (Value) -> Content) { self.load = load; self.content = content }

    var body: some View {
        ZStack {
            if let value { content(value) } else {
                Backdrop()
                if let error {
                    ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: {
                        Button("重试") { self.error = nil; attempt += 1 }.buttonStyle(.glassProminent)
                    }
                } else { ProgressView().controlSize(.large) }
            }
        }
        .task(id: attempt) {
            guard value == nil else { return }
            do { value = try await load() } catch { self.error = model.handle(error, quiet: true) }
        }
    }
}

extension View {
    /// 填写页的底色与其他页面一致。加在 Form、List 上。
    func paper() -> some View { scrollContentBackground(.hidden).background(Color.canvas) }
}
