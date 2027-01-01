package com.omniqa.learning.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNamingStrategy
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class ApiError(val status: Int, override val message: String) : Exception(message) {
    val isAuth get() = status == 401

    companion object {
        fun offline() = ApiError(0, "网络连接失败，请检查网络后重试")
    }
}

/** 要上传的文件。open 每次重新打开，失败后可以重试。 */
class LocalFile(val name: String, val size: Long, val open: () -> InputStream) {
    constructor(file: File, name: String = file.name) : this(name, file.length(), { file.inputStream() })
}

/** 平台接口。登录令牌只放在请求头里，不写入日志。 */
data class Api(val base: String, val token: String?) {

    suspend inline fun <reified T> get(path: String, query: Map<String, String> = emptyMap()): T = decode(send(path, query = query))
    suspend inline fun <reified T> post(path: String, body: JsonElement = JsonObject(emptyMap())): T = decode(write("POST", path, body))

    /** 写操作，返回原始内容，多数时候不用看。 */
    suspend fun write(method: String, path: String, body: JsonElement = JsonObject(emptyMap())): String =
        send(path, method, if (method == "DELETE") null else body.toString().toRequestBody(JSON))

    suspend fun send(path: String, method: String = "GET", body: RequestBody? = null, query: Map<String, String> = emptyMap(), client: OkHttpClient = http): String {
        val r = request(path, query).method(method, body).build()
        return client.newCall(r).await { it.text(login = path == "/auth/token") }
    }

    suspend fun login(username: String, password: String): String {
        val form = FormBody.Builder().add("username", username).add("password", password).build()
        val reply = decode<JsonObject>(send("/auth/token", "POST", form))
        return (reply["access_token"] as? JsonPrimitive)?.contentOrNull ?: throw unreadable()
    }

    /** 上传一个文件，边读边传，大文件不占内存；progress 为 0–1，在后台线程回调。 */
    suspend fun upload(path: String, file: LocalFile, progress: (Float) -> Unit = {}): String {
        val part = object : RequestBody() {
            override fun contentType(): MediaType = "application/octet-stream".toMediaType()
            override fun contentLength() = file.size.takeIf { it > 0 } ?: -1
            override fun writeTo(sink: BufferedSink) {
                val buffer = ByteArray(64 * 1024)
                var done = 0L
                var told = 0f
                file.open().use { from ->
                    while (true) {
                        val n = from.read(buffer)
                        if (n < 0) break
                        sink.write(buffer, 0, n)
                        done += n
                        val now = if (file.size > 0) (done.toFloat() / file.size).coerceAtMost(1f) else 0f
                        if (now - told >= 0.01f || now == 1f) { told = now; progress(now) }
                    }
                }
            }
        }
        val form = MultipartBody.Builder("qalearn-" + UUID.randomUUID()).setType(MultipartBody.FORM).addFormDataPart("file", file.name, part).build()
        return send(path, "POST", form, client = slow)
    }

    /** 下载附件到 folder 里单独的目录，保留原文件名，供其他应用打开。 */
    suspend fun download(path: String, name: String, folder: File): File {
        // 首次打开 PPT 时服务端要先转换，等得久一些
        return slow.newCall(request(path).build()).await { r ->
            if (!r.isSuccessful) throw ApiError(r.code, if (r.code == 401) EXPIRED else "附件下载失败（${r.code}）")
            val dir = File(folder, UUID.randomUUID().toString()).apply { mkdirs() }
            val file = File(dir, Rules.fileName(name))
            r.body.byteStream().use { from -> file.outputStream().use { from.copyTo(it) } }
            file
        }
    }

    private fun request(path: String, query: Map<String, String> = emptyMap()): Request.Builder {
        val url: HttpUrl = (base + path).toHttpUrl().newBuilder().apply { query.toSortedMap().forEach { (k, v) -> addQueryParameter(k, v) } }.build()
        return Request.Builder().url(url).header("X-Client-Type", "mobile").apply { token?.let { header("Authorization", "Bearer $it") } }
    }

    companion object {
        const val EXPIRED = "登录已过期，请重新登录"
        private val JSON = "application/json".toMediaType()

        val http: OkHttpClient = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS).build()
        val slow: OkHttpClient = http.newBuilder().readTimeout(90, TimeUnit.SECONDS).writeTimeout(300, TimeUnit.SECONDS).build()

        fun unreadable() = ApiError(-1, "服务器返回的内容无法识别，请确认服务器地址或更新 App")

        suspend inline fun <reified T> parse(text: String): T = withContext(Dispatchers.Default) {
            try { Wire.json.decodeFromString<T>(text) } catch (_: SerializationException) { throw unreadable() } catch (_: IllegalArgumentException) { throw unreadable() }
        }

        private fun Response.text(login: Boolean): String {
            val text = body.string()
            if (!isSuccessful) throw ApiError(code, message(code, text, login))
            return text
        }

        /** 把服务端的错误变成能看懂的一句话。 */
        fun message(status: Int, text: String, login: Boolean = false): String {
            if (status == 401 && !login) return EXPIRED
            if (status >= 500 && login) return "服务器暂时不可用，请稍后重试"
            val detail = runCatching { (Wire.json.parseToJsonElement(text) as? JsonObject)?.get("detail") }.getOrNull()
            (detail as? JsonPrimitive)?.contentOrNull?.let { return it }
            ((detail as? JsonArray)?.firstOrNull() as? JsonObject)?.get("msg")?.let { it as? JsonPrimitive }?.contentOrNull?.let { return it.replace("Value error, ", "") }
            return "操作失败（$status）"
        }

        /** 用户输入的服务器地址：补上协议，去掉多余路径。 */
        fun normalize(raw: String): String? {
            var s = raw.trim()
            if (s.isEmpty()) return null
            if (!s.contains("://")) {
                val host = s.takeWhile { it != ':' && it != '/' }
                s = (if (host == "localhost" || host.all { it.isDigit() || it == '.' }) "http://" else "https://") + s
            }
            val u = s.toHttpUrlOrNull() ?: return null
            val port = if (u.port == HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
            return "${u.scheme}://${u.host}$port"
        }

        private suspend fun <T> Call.await(read: (Response) -> T): T = try {
            suspendCancellableCoroutine { c ->
                c.invokeOnCancellation { cancel() }
                enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) { if (c.isActive) c.resumeWithException(e) }
                    override fun onResponse(call: Call, response: Response) {
                        val out = runCatching { response.use(read) }
                        if (c.isActive) out.fold({ c.resume(it) }, { c.resumeWithException(it) })
                    }
                })
            }
        } catch (e: CancellationException) { throw e } catch (e: ApiError) { throw e } catch (_: IOException) { throw ApiError.offline() }
    }

    suspend inline fun <reified T> decode(text: String): T = parse(text)
}

/** 与平台往来的 JSON：字段名下划线转驼峰，多出来的字段忽略。 */
object Wire {
    @OptIn(ExperimentalSerializationApi::class)
    val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; namingStrategy = JsonNamingStrategy.SnakeCase }

    /** 本机草稿用，字段名保持原样。 */
    val local = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    /** 拼请求内容。空值照写 null，服务端据此清空字段。 */
    fun body(vararg items: Pair<String, Any?>) = JsonObject(items.associate { (k, v) -> k to element(v) })

    fun element(v: Any?): JsonElement = when (v) {
        null -> JsonNull
        is JsonElement -> v
        is Boolean -> JsonPrimitive(v)
        is Number -> JsonPrimitive(v)
        is Answer -> v.json
        is Map<*, *> -> JsonObject(v.entries.associate { (k, x) -> k.toString() to element(x) })
        is Iterable<*> -> JsonArray(v.map(::element))
        else -> JsonPrimitive(v.toString())
    }
}
