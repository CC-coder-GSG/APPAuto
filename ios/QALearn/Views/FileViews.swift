import CoreImage.CIFilterBuiltins
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

/// 一个附件：课程附件或历史资料，两者只是地址不同。
struct FileRef: Identifiable, Hashable {
    let id: Int, name: String, size: Int, kind: String, path: String
    init(_ f: Attachment) { id = f.id; name = f.originalName; size = f.fileSize; kind = f.previewKind; path = "/learning/content-files/\(f.id)" }
    init(_ m: OldTopic.Material) { id = m.id; name = m.originalName; size = m.fileSize; kind = m.previewKind ?? "none"; path = "/learning/materials/\(m.id)" }
}

/// 附件列表：点按查看，菜单里分享、生成分享码、删除；能编辑时可以添加。
struct FileList: View {
    @Environment(AppModel.self) private var model
    let files: [FileRef]
    /// 上传地址，为空表示不能添加和删除。
    var upload: String?
    /// 是否限制类型和大小（课程附件）。
    var limited = true
    var changed: () async -> Void = {}

    @State private var busy: Int?
    @State private var preview: URL?
    @State private var note: Note?
    @State private var sharing: Shared?
    @State private var coding: FileRef?
    @State private var deleting: FileRef?
    @State private var picking = false
    @State private var photos = false
    @State private var picked: [PhotosPickerItem] = []
    @State private var fetching = false
    @State private var jobs: [Job] = []
    private struct Note: Identifiable { let id: Int; let name: String; let text: String; let url: URL }
    private struct Shared: Identifiable { let id = UUID(); let url: URL }
    private struct Job: Identifiable { let id = UUID(); let name: String; let url: URL; var progress = 0.0; var error: String? }

    var body: some View {
        VStack(spacing: 12) {
            if !files.isEmpty { RowList(data: files, row: row) }
            ForEach(jobs, content: job)
            if upload != nil {
                HStack(spacing: 12) {
                    Menu {
                        Button("从文件选择", systemImage: "folder") { picking = true }
                        Button("从照片选择", systemImage: "photo") { photos = true }
                    } label: { Label("添加附件", systemImage: "plus").frame(maxWidth: .infinity, minHeight: 30) }
                    Button { fetching = true } label: { Text("用分享码获取").frame(maxWidth: .infinity, minHeight: 30) }
                }
                .font(.subheadline.weight(.semibold)).buttonStyle(.glass)
            }
        }
        .quickLookPreview($preview)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item], allowsMultipleSelection: true) { r in
            switch r { case .success(let urls): Task { await add(urls.map { ($0, $0.lastPathComponent) }) }; case .failure(let e): model.toast = e.localizedDescription }
        }
        .photosPicker(isPresented: $photos, selection: $picked, maxSelectionCount: 10, matching: .images)
        .onChange(of: picked) { let xs = picked; guard !xs.isEmpty else { return }; picked = []; Task { await add(photos: xs) } }
        .sheet(item: $note) { n in
            NavigationStack {
                Page { MarkdownView(n.text).padding(.top, 8) }.navigationTitle(n.name).navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { note = nil } }
                        ToolbarItem(placement: .topBarTrailing) { ShareLink("分享", item: n.url) }
                    }
            }
        }
        .sheet(item: $sharing) { ShareSheet(url: $0.url).presentationDetents([.medium, .large]) }
        .sheet(item: $coding) { ShareCodeSheet(file: $0) }
        .sheet(isPresented: $fetching) { FetchCodeSheet(limited: limited) { url, name in Task { await add([(url, name)]) } } }
        .confirmationDialog("删除“\(deleting?.name ?? "")”？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { f in
            Button("删除", role: .destructive) { Task { await remove(f) } }
        } message: { _ in Text("删除后无法恢复。") }
    }

    private func row(_ f: FileRef) -> some View {
        HStack(spacing: 6) {
            Button { Task { await open(f) } } label: {
                HStack(spacing: 14) { Lead(icon: "paperclip", tint: .inkSoft); RowText(title: f.name, note: Int64(f.size).formatted(.byteCount(style: .file))) }
            }
            .buttonStyle(.rowBeside)
            if busy == f.id { ProgressView().frame(width: 44) } else {
                Menu {
                    Button("用其他应用打开", systemImage: "square.and.arrow.up") { Task { await share(f) } }
                    Button("生成分享码", systemImage: "qrcode") { coding = f }
                    if upload != nil { Button("删除附件", systemImage: "trash", role: .destructive) { deleting = f } }
                } label: { MoreIcon() }.accessibilityLabel("更多操作：\(f.name)")
            }
        }
        .disabled(busy != nil)
    }

    private func job(_ j: Job) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(j.name).font(.subheadline.weight(.semibold))
            if let e = j.error {
                HStack { Text(e).font(.footnote).foregroundStyle(Color.bad); Spacer(); Button("重试") { Task { await send(j.id) } }; Button("移除") { drop(j.id) }.foregroundStyle(Color.inkSoft) }.font(.subheadline)
            } else { ProgressView(value: j.progress) { Text(j.progress < 1 ? "正在上传" : "正在保存").font(.footnote).foregroundStyle(Color.inkSoft) } }
        }
        .card(padding: 16)
    }

    // MARK: 查看

    /// PPT 由服务端转成 PDF 预览；其他文件交给系统预览，打不开时可从预览页分享到别的 App。
    private func open(_ f: FileRef) async {
        busy = f.id
        defer { busy = nil }
        do {
            let pdf = f.kind == "pdf", name = pdf && !f.name.lowercased().hasSuffix(".pdf") ? f.name + ".pdf" : f.name, url: URL
            do { url = try await model.api.download(f.path + (pdf ? "/preview" : "/download"), as: name) }
            catch let e as APIError where pdf && !e.isAuth { url = try await model.api.download(f.path + "/download", as: f.name) } // 转换不了时看原文件
            if ["md", "markdown"].contains((f.name as NSString).pathExtension.lowercased()), let t = try? String(contentsOf: url, encoding: .utf8) { note = Note(id: f.id, name: f.name, text: t, url: url) } else { preview = url }
        } catch { model.handle(error) }
    }
    private func share(_ f: FileRef) async {
        busy = f.id
        defer { busy = nil }
        do { sharing = Shared(url: try await model.api.download(f.path + "/download", as: f.name)) } catch { model.handle(error) }
    }
    private func remove(_ f: FileRef) async {
        busy = f.id
        do { try await model.api.write("DELETE", f.path); model.toast = "附件已删除"; await changed() } catch { model.handle(error) }
        busy = nil
    }

    // MARK: 上传

    private func add(photos xs: [PhotosPickerItem]) async {
        var files: [(URL, String)] = []
        let day = Date.now.formatted(.verbatim("\(year: .defaultDigits)\(month: .twoDigits)\(day: .twoDigits)-\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased))\(minute: .twoDigits)\(second: .twoDigits)", timeZone: .current, calendar: .current))
        for (i, x) in xs.enumerated() {
            // 苹果的 HEIC 照片在其他手机和电脑上打不开，统一转成 JPEG；长边不超过 3200，省流量也够看清
            guard let d = try? await x.loadTransferable(type: Data.self), let jpg = UIImage(data: d).flatMap(Self.fit)?.jpegData(compressionQuality: 0.8) else { model.toast = "有一张照片没有读出来"; continue }
            let name = "照片\(day)\(xs.count > 1 ? "-\(i + 1)" : "").jpg", url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).jpg")
            do { try jpg.write(to: url); files.append((url, name)) } catch { model.toast = "手机空间不足，照片没有保存" }
        }
        await add(files)
    }
    private static func fit(_ x: UIImage) -> UIImage? {
        let w = x.size.width * x.scale, h = x.size.height * x.scale, k = 3200 / max(w, h, 1)
        return k >= 1 ? x : x.preparingThumbnail(of: CGSize(width: w * k, height: h * k))
    }
    private func add(_ files: [(URL, String)]) async {
        var ids: [UUID] = []
        for (url, name) in files {
            let size = { let s = url.startAccessingSecurityScopedResource(); defer { if s { url.stopAccessingSecurityScopedResource() } }; return (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }()
            var j = Job(name: name, url: url)
            j.error = FileRules.problem(name, limited: limited) ?? (limited && size > FileRules.limit ? "超过 100 MB" : nil)
            jobs.append(j)
            if j.error == nil { ids.append(j.id) }
        }
        for id in ids { await send(id) }
    }
    private func send(_ id: UUID) async {
        guard let upload, let j = jobs.first(where: { $0.id == id }) else { return }
        if let e = FileRules.problem(j.name, limited: limited) { set(id) { $0.error = e }; return }
        set(id) { $0.error = nil; $0.progress = 0 }
        do {
            try await model.api.upload(upload, file: j.url, as: j.name) { p in set(id) { $0.progress = p } }
            drop(id)
            model.toast = "附件已上传"
            await changed()
        } catch { if let e = model.handle(error, quiet: true) { set(id) { $0.error = e } } else { drop(id) } }
    }
    private func set(_ id: UUID, _ change: (inout Job) -> Void) { if let i = jobs.firstIndex(where: { $0.id == id }) { change(&jobs[i]) } }
    private func drop(_ id: UUID) { jobs.removeAll { $0.id == id } }
}

struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [url], applicationActivities: nil) }
    func updateUIViewController(_ v: UIActivityViewController, context: Context) {}
}

// MARK: 分享码

struct ShareCodeSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let file: FileRef
    @State private var name = ""
    @State private var error: String?
    @State private var busy = false
    @State private var code: ShareCode?

    var body: some View {
        NavigationStack {
            Form {
                if let code {
                    Section {
                        VStack(spacing: 14) {
                            Text(code.code).font(.system(size: 46, weight: .bold, design: .rounded)).monospacedDigit().kerning(4).textSelection(.enabled)
                            if let q = code.qrText, let image = Self.qr(q) { Image(uiImage: image).interpolation(.none).resizable().scaledToFit().frame(width: 200).padding(10).background(.white, in: .rect(cornerRadius: 18)).accessibilityLabel("分享二维码") }
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 8)
                        Button("复制分享码", systemImage: "doc.on.doc") { UIPasteboard.general.string = code.code; model.toast = "已复制" }
                    } footer: { Text("\(code.filename)，\(When.text(code.expiresAt)) 前有效。手机打开测量大师“码上来”，输入分享码或扫码即可导入。拿到码的人都能下载，请勿外传。") }
                } else {
                    Section { TextField("文件名", text: $name).autocorrectionDisabled().textInputAutocapitalization(.never) } header: { Text("文件名") } footer: { Text(error ?? "手机按后缀识别文件类型，后缀不对会导致无法导入。改名不转换内容。").foregroundStyle(error == nil ? Color.secondary : .bad) }
                    Button { Task { await make() } } label: { HStack { Text(busy ? "正在生成" : "生成分享码"); if busy { Spacer(); ProgressView() } } }.disabled(busy)
                }
            }
            .paper()
            .navigationTitle("分享码").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } } }
        }
        .onAppear { if name.isEmpty { name = file.name } }.presentationDetents([.medium, .large]).interactiveDismissDisabled(busy)
    }
    private func make() async {
        error = FileRules.problem(name, limited: false)
        guard error == nil else { return }
        busy = true
        defer { busy = false }
        do {
            let url = try await model.api.download(file.path + "/download", as: file.name)
            code = try model.api.decode(try await model.api.upload("/api/share-code/shares", file: url, as: name.trimmed))
        } catch { self.error = model.handle(error, quiet: true) }
    }
    static func qr(_ text: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8); f.correctionLevel = "M"
        return f.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }.map { UIImage(cgImage: $0) }
    }
}

struct FetchCodeSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let limited: Bool
    let done: (URL, String) -> Void
    @State private var text = ""
    @State private var name = ""
    @State private var found: ShareCode?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("例如 0551", text: $text).autocorrectionDisabled().textInputAutocapitalization(.never).disabled(found != nil).accessibilityLabel("分享码")
                } header: { Text("分享码") } footer: { if found == nil { Text(error ?? "来自手机测量大师“码上分享”，也可以粘贴二维码里的链接。").foregroundStyle(error == nil ? Color.secondary : .bad) } }
                if let found {
                    Section { TextField("文件名", text: $name).autocorrectionDisabled().textInputAutocapitalization(.never) } header: { Text("找到文件") } footer: {
                        Text(error ?? [found.size.map { Int64($0).formatted(.byteCount(style: .file)) }, found.expiresAt.map { "\(When.text($0)) 前有效" }].compactMap(\.self).joined(separator: "，")).foregroundStyle(error == nil ? Color.secondary : .bad)
                    }
                }
                Button { Task { await (found == nil ? look() : fetch()) } } label: { HStack { Text(found == nil ? "查找文件" : "获取并添加"); if busy { Spacer(); ProgressView() } } }.disabled(busy)
            }
            .paper()
            .navigationTitle("用分享码获取文件").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } } }
        }
        .presentationDetents([.medium, .large]).interactiveDismissDisabled(busy)
    }
    private func look() async {
        guard let code = FileRules.code(text) else { error = "分享码应为 4 位以上的数字或字母"; return }
        busy = true; error = nil
        defer { busy = false }
        do { let f: ShareCode = try await model.api.get("/api/share-code/shares/\(code)"); found = f; name = f.filename } catch { self.error = model.handle(error, quiet: true) }
    }
    private func fetch() async {
        error = FileRules.problem(name, limited: limited)
        guard error == nil, let found else { return }
        busy = true
        defer { busy = false }
        do {
            let url = try await model.api.download("/api/share-code/shares/\(found.code)/download", as: name.trimmed)
            if let want = found.size, let got = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, got != want { error = "文件没有下载完整，请重试"; return }
            done(url, name.trimmed); dismiss()
        } catch { self.error = model.handle(error, quiet: true) }
    }
}
