package com.omniqa.learning.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.webkit.MimeTypeMap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import coil3.compose.AsyncImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.omniqa.learning.core.ApiError
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.Attachment
import com.omniqa.learning.core.LocalFile
import com.omniqa.learning.core.OldTopic
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Rules
import com.omniqa.learning.core.ShareCode
import com.omniqa.learning.core.When
import com.omniqa.learning.core.attempt
import com.omniqa.learning.core.fileSize
import com.omniqa.learning.localFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** 一个附件：课程附件或历史资料，两者只是地址不同。 */
data class FileRef(val id: Int, val name: String, val size: Long, val kind: String, val path: String) {
    constructor(f: Attachment) : this(f.id, f.originalName, f.fileSize, f.previewKind, "/learning/content-files/${f.id}")
    constructor(m: OldTopic.Material) : this(m.id, m.originalName, m.fileSize, m.previewKind ?: "none", "/learning/materials/${m.id}")
}

private class Upload(val name: String, val file: LocalFile) { var progress by mutableFloatStateOf(0f); var error by mutableStateOf<String?>(null) }

/** 交给其他应用：view 为真是直接打开，否则是分享。 */
fun Context.hand(file: File, view: Boolean): Boolean {
    val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
    val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"
    val i = if (view) Intent(Intent.ACTION_VIEW).setDataAndType(uri, type) else Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
    i.clipData = ClipData.newRawUri(file.name, uri)
    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return try { startActivity(if (view) i else Intent.createChooser(i, file.name)); true } catch (_: ActivityNotFoundException) { false }
}

/** 附件列表：点按查看，菜单里用其他应用打开、生成分享码、删除；能编辑时可以添加。upload 为空表示不能添加和删除，limited 是否限制类型和大小。 */
@Composable fun FileList(files: List<FileRef>, upload: String? = null, limited: Boolean = true, changed: suspend () -> Unit = {}) {
    val model = LocalModel.current
    val context = LocalContext.current
    var busy by remember { mutableStateOf<Int?>(null) }
    var coding by remember { mutableStateOf<FileRef?>(null) }
    var deleting by remember { mutableStateOf<FileRef?>(null) }
    var fetching by remember { mutableStateOf(false) }
    val jobs = kept("uploads:$upload") { mutableStateListOf<Upload>() }

    suspend fun send(j: Upload) {
        j.error = null; j.progress = 0f
        try { model.api.upload(upload ?: return, j.file) { j.progress = it }; jobs -= j; model.toast = "附件已上传"; changed() } catch (e: Exception) { j.error = model.handle(e, quiet = true); if (j.error == null) jobs -= j }
    }
    fun add(xs: List<LocalFile>) {
        val new = xs.map { f -> Upload(f.name, f).apply { error = Rules.problem(f.name, limited) ?: if (limited && f.size > Rules.LIMIT) "超过 100 MB" else null } }
        jobs += new
        model.scope.launch { new.filter { it.error == null }.forEach { send(it) } }
    }
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris -> if (uris.isNotEmpty()) add(uris.map(context::localFile)) }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris ->
        if (uris.isNotEmpty()) model.scope.launch {
            val day = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"))
            val out = uris.mapIndexedNotNull { i, u -> withContext(Dispatchers.IO) { runCatching { context.photo(u, model.files, "照片$day${if (uris.size > 1) "-${i + 1}" else ""}.jpg") }.getOrNull() } }
            if (out.size < uris.size) model.toast = "有 ${uris.size - out.size} 张照片没有读出来"
            add(out)
        }
    }
    fun hand(f: FileRef, view: Boolean) {
        busy = f.id
        model.scope.launch {
            try { val x = model.api.download(f.path + "/download", f.name, model.files); if (!context.hand(x, view)) context.hand(x, false) } catch (e: Exception) { model.handle(e) }
            busy = null
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (files.isNotEmpty()) Column {
            files.forEachIndexed { i, f ->
                ListRow(i, files.size, click = { if (f.inApp) model.push(Route.File(f.name, f.kind, f.path)) else hand(f, true) }, enabled = busy == null) {
                    Lead(if (f.isImage) Glyph.Image else Glyph.Clip, palette.soft)
                    RowText(f.name, f.size.fileSize, modifier = Modifier.weight(1f))
                    if (busy == f.id) Spin(size = 24.dp) else MenuBtn(Glyph.More, "更多操作：${f.name}") {
                        Choice("用其他应用打开", Glyph.Link) { hand(f, true) }
                        Choice("发送给其他应用", Glyph.Share) { hand(f, false) }
                        Choice("生成分享码", Glyph.Code) { coding = f }
                        if (upload != null) Choice("删除附件", Glyph.Trash, danger = true) { deleting = f }
                    }
                }
            }
        }
        jobs.forEach { j ->
            Card(pad = 16.dp) {
                Text(j.name, style = Type.sub.semi())
                val e = j.error
                if (e != null) Spread(Modifier.padding(top = 6.dp)) { Text(e, Modifier.weight(1f), style = Type.foot, color = palette.bad); Act("重试") { model.scope.launch { Rules.problem(j.name, limited)?.let { j.error = it } ?: send(j) } }; Act("移除", tint = palette.soft) { jobs -= j } }
                else { Text(if (j.progress < 1) "正在上传" else "正在保存", Modifier.padding(vertical = 6.dp), style = Type.foot, color = palette.soft); LinearProgressIndicator({ j.progress }, Modifier.fillMaxWidth()) }
            }
        }
        if (upload != null) Spread {
            var open by remember { mutableStateOf(false) }
            Box(Modifier.weight(1f)) {
                Btn("添加附件", Modifier.fillMaxWidth(), Look.Soft, Glyph.Plus) { open = true }
                Menu(open, { open = false }) {
                    Choice("从文件选择", Glyph.Folder) { runCatching { documents.launch("*/*") }.onFailure { model.toast = "没有找到可以选文件的应用" } }
                    Choice("从照片选择", Glyph.Image) { runCatching { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }.onFailure { model.toast = "没有找到相册" } }
                }
            }
            Btn("用分享码获取", Modifier.weight(1f), Look.Plain) { fetching = true }
        }
    }
    coding?.let { ShareCodeSheet(it) { coding = null } }
    if (fetching) FetchCodeSheet(limited, { fetching = false }) { add(listOf(it)) }
    deleting?.let { f ->
        Ask("删除“${f.name}”？", "删除后无法恢复。", "删除", { deleting = null }, danger = true) { busy = f.id; model.scope.launch { model.act("附件已删除") { model.api.write("DELETE", f.path); changed() }; busy = null } }
    }
}
private val FileRef.ext get() = name.substringAfterLast('.', "").lowercase()
private val FileRef.isImage get() = ext in listOf("png", "jpg", "jpeg", "gif", "webp")
private val FileRef.isText get() = ext in listOf("md", "markdown", "txt", "csv")
private val FileRef.inApp get() = kind == "pdf" || isImage || isText

/** 照片转成 JPEG，长边不超过 3200：HEIC 在别的设备上打不开，原图也太大。 */
private fun Context.photo(uri: Uri, folder: File, name: String): LocalFile {
    if (Build.VERSION.SDK_INT < 28) return localFile(uri)
    val b = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { d, info, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val k = 3200f / maxOf(info.size.width, info.size.height)
        if (k < 1) d.setTargetSize((info.size.width * k).toInt().coerceAtLeast(1), (info.size.height * k).toInt().coerceAtLeast(1))
    }
    val f = File(folder, "photo-${java.util.UUID.randomUUID()}.jpg").apply { parentFile?.mkdirs() }
    f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 82, it) }
    b.recycle()
    return LocalFile(f, name)
}

// MARK: 查看

/** 在 App 里看 PDF（PPT 由服务端转成 PDF）、图片和文字；其他类型交给手机上的应用。 */
@Composable fun FilePage(route: Route.File) {
    val model = LocalModel.current
    val context = LocalContext.current
    val x = loaded {
        val pdf = route.kind == "pdf"
        val name = if (pdf && !route.name.lowercase().endsWith(".pdf")) route.name + ".pdf" else route.name
        try { model.api.download(route.path + if (pdf) "/preview" else "/download", name, model.files) }
        catch (e: ApiError) { if (!pdf || e.isAuth) throw e; model.api.download(route.path + "/download", route.name, model.files) } // 转换不了时看原文件
    }
    val f = x.value
    val kind = FileRef(0, f?.name ?: route.name, 0, route.kind, route.path)
    Column(Modifier.fillMaxSize().background(palette.canvas)) {
        TopBar(route.name, actions = { if (f != null) IconBtn(Glyph.Share, "用其他应用打开") { if (!context.hand(f, true)) context.hand(f, false) } })
        Box(Modifier.weight(1f).fillMaxWidth(), Alignment.Center) {
            if (f == null) { if (x.error != null) Failed(x) else Spin(size = 40.dp) }
            else if (kind.isImage) Zoomable { AsyncImage(f, route.name, Modifier.fillMaxSize()) }
            else if (kind.ext == "pdf") Pdf(f) { if (!context.hand(f, true)) context.hand(f, false) }
            else if (kind.isText) {
                val text by produceState<String?>(null, f) { value = withContext(Dispatchers.IO) { f.inputStream().use { s -> String(s.readNBytesCompat(400_000)) } } }
                text?.let { t -> LazyColumn(Modifier.fillMaxSize()) { block(top = 8.dp) { if (kind.ext.startsWith("m")) MarkdownText(t) else Select { Text(t) } }; item { Box(Modifier.size(60.dp)) } } }
            } else Empty(Glyph.File, "这里看不了这个文件", "可以用其他应用打开") { Btn("用其他应用打开", Modifier.padding(top = 8.dp)) { if (!context.hand(f, true)) context.hand(f, false) } }
        }
    }
}
private fun java.io.InputStream.readNBytesCompat(n: Int): ByteArray { val out = java.io.ByteArrayOutputStream(); val b = ByteArray(16384); while (out.size() < n) { val k = read(b, 0, minOf(b.size, n - out.size())); if (k < 0) break; out.write(b, 0, k) }; return out.toByteArray() }

/** 双指缩放、双击放大；没放大时不拦上下滚动。 */
@Composable private fun Zoomable(content: @Composable () -> Unit) {
    var k by remember { mutableFloatStateOf(1f) }
    var at by remember { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    fun move(to: Float, center: Offset, pan: Offset) {
        val n = to.coerceIn(1f, 5f)
        val next = (at - center) * (n / k) + center + pan
        k = n
        at = Offset(next.x.coerceIn(size.width * (1 - n), 0f), next.y.coerceIn(size.height * (1 - n), 0f))
    }
    Box(
        Modifier.fillMaxSize().clipToBounds().onSizeChanged { size = it }
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { move(if (k > 1.2f) 1f else 2.5f, it, Offset.Zero) }) }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val e = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                        val many = e.changes.count { it.pressed } > 1
                        if (many || k > 1.01f) {
                            val pan = e.calculatePan()
                            val c = e.calculateCentroid()
                            if (c != Offset.Unspecified) move(k * e.calculateZoom(), c, pan)
                            if (many || pan != Offset.Zero) e.changes.forEach { it.consume() }
                        }
                    } while (e.changes.any { it.pressed })
                }
            }
            .graphicsLayer { transformOrigin = TransformOrigin(0f, 0f); scaleX = k; scaleY = k; translationX = at.x; translationY = at.y },
    ) { content() }
}

private class Pages(file: File) {
    private val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    private val pdf = try { PdfRenderer(fd) } catch (e: Exception) { fd.close(); throw e }
    private val lock = Mutex() // 同一时间只能打开一页
    private var closed = false
    val count = pdf.pageCount
    val sizes = List(count) { pdf.openPage(it).use { p -> p.width.toFloat() / p.height } }
    suspend fun draw(i: Int, width: Int): Bitmap? = lock.withLock {
        if (closed) null else withContext(Dispatchers.IO) {
            pdf.openPage(i).use { p -> Bitmap.createBitmap(width, (width / sizes[i]).toInt().coerceIn(1, 8000), Bitmap.Config.ARGB_8888).also { it.eraseColor(android.graphics.Color.WHITE); p.render(it, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) } }
        }
    }
    suspend fun close() = lock.withLock { if (!closed) { closed = true; pdf.close(); fd.close() } }
}

@Composable private fun Pdf(file: File, other: () -> Unit) {
    val model = LocalModel.current
    val made by produceState<Result<Pages>?>(null, file) { value = withContext(Dispatchers.IO) { runCatching { Pages(file) } } }
    DisposableEffect(made) { val p = made?.getOrNull(); onDispose { if (p != null) model.scope.launch { p.close() } } }
    val r = made ?: return Spin(size = 40.dp)
    val pages = r.getOrNull() ?: return Empty(Glyph.Warn, "这个文件打不开", "可能已经损坏，可以试试用其他应用打开") { Btn("用其他应用打开", Modifier.padding(top = 8.dp), onClick = other) }
    var width by remember { mutableStateOf(0) }
    Zoomable {
        LazyColumn(Modifier.fillMaxSize().onSizeChanged { width = it.width }.testTag("pdf"), kept("scroll") { LazyListState() }, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(pages.count) { i ->
                val bitmap by produceState<Bitmap?>(null, i, width) { if (width > 0) value = attempt { pages.draw(i, (width * 1.5f).toInt().coerceAtMost(2200)) } }
                Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp).aspectRatio(pages.sizes[i]).clip(RoundedCornerShape(6.dp)).background(Color.White)) { bitmap?.let { Image(it.asImageBitmap(), "第 ${i + 1} 页，共 ${pages.count} 页", Modifier.fillMaxSize()) } }
            }
            item { Box(Modifier.size(40.dp)) }
        }
    }
}

// MARK: 分享码

private fun qr(text: String): Bitmap? = runCatching {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 0, EncodeHintType.CHARACTER_SET to "UTF-8"))
    Bitmap.createBitmap(IntArray(m.width * m.height) { if (m[it % m.width, it / m.width]) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }, m.width, m.height, Bitmap.Config.ARGB_8888)
}.getOrNull()

@Composable private fun ShareCodeSheet(file: FileRef, dismiss: () -> Unit) {
    val model = LocalModel.current
    val context = LocalContext.current
    var name by remember { mutableStateOf(file.name) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf<ShareCode?>(null) }
    BottomSheet("分享码", dismiss, if (code == null) null else "手机打开测量大师“码上来”，输入分享码或扫码即可导入。", locked = busy) {
        val c = code
        if (c != null) {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
                Select { Text(c.code, style = Type.large.copy(fontSize = 44.sp, letterSpacing = 4.sp)) }
                c.qrText?.let { t -> remember(t) { qr(t) } }?.let { Image(it.asImageBitmap(), "分享二维码", Modifier.clip(RoundedCornerShape(18.dp)).background(Color.White).padding(14.dp).size(190.dp), filterQuality = FilterQuality.None) }
                Text("${c.filename}，${When.text(c.expiresAt)} 前有效。拿到码的人都能下载，请勿外传。", style = Type.sub, color = palette.soft, textAlign = TextAlign.Center)
            }
            Btn("复制分享码", Modifier.fillMaxWidth(), Look.Soft, Glyph.Copy) { context.getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("分享码", c.code)); model.toast = "已复制" }
        } else {
            Group("文件名", "手机按后缀识别文件类型，后缀不对会导致无法导入。改名不转换内容。", error) { Field(name, { name = it }, "文件名", keyboard = plainKeyboard) }
            Btn("生成分享码", Modifier.fillMaxWidth(), busy = busy) {
                error = Rules.problem(name, false)
                if (error == null) {
                    busy = true
                    model.scope.launch {
                        try { val f = model.api.download(file.path + "/download", file.name, model.files); code = model.api.decode(model.api.upload("/api/share-code/shares", LocalFile(f, name.trim()))) } catch (e: Exception) { error = model.handle(e, quiet = true) }
                        busy = false
                    }
                }
            }
        }
    }
}

@Composable private fun FetchCodeSheet(limited: Boolean, dismiss: () -> Unit, done: (LocalFile) -> Unit) {
    val model: AppModel = LocalModel.current
    var text by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<ShareCode?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun run(job: suspend () -> Unit) { busy = true; error = null; model.scope.launch { try { job() } catch (e: Exception) { error = model.handle(e, quiet = true) }; busy = false } }
    BottomSheet("用分享码获取文件", dismiss, locked = busy) {
        val f = found
        Group("分享码", "来自手机测量大师“码上分享”，也可以粘贴二维码里的链接。", if (f == null) error else null) { Field(text, { text = it; error = null }, "例如 0551", keyboard = plainKeyboard, enabled = f == null) }
        if (f != null) Group("找到文件", error = error) { Field(name, { name = it }, "文件名", keyboard = plainKeyboard); Text(listOfNotNull(f.size?.fileSize, f.expiresAt?.let { "${When.text(it)} 前有效" }).joinToString("，"), style = Type.foot, color = palette.soft) }
        Btn(if (f == null) "查找文件" else "获取并添加", Modifier.fillMaxWidth(), busy = busy) {
            if (f == null) { val c = Rules.code(text); if (c == null) error = "分享码应为 4 位以上的数字或字母" else run { val x = model.api.get<ShareCode>("/api/share-code/shares/$c"); found = x; name = x.filename } }
            else { error = Rules.problem(name, limited); if (error == null) run {
                val x = model.api.download("/api/share-code/shares/${f.code}/download", name.trim(), model.files)
                if (f.size != null && f.size != x.length()) error = "文件没有下载完整，请重试" else { dismiss(); done(LocalFile(x, name.trim())) }
            } }
        }
    }
}
