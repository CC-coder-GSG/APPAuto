package com.omniqa.learning

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import androidx.core.content.IntentCompat
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.LocalFile
import com.omniqa.learning.ui.LocalModel
import com.omniqa.learning.ui.Root
import com.omniqa.learning.ui.Theme

class App : Application() {
    val model by lazy { AppModel(this) }

    companion object { fun model(c: Context) = (c.applicationContext as App).model }
}

class MainActivity : ComponentActivity() {
    private val model get() = App.model(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG && savedInstanceState == null && intent.getBooleanExtra("reset", false)) model.reset(intent.getStringExtra("server")) // 界面测试用
        enableEdgeToEdge()
        if (savedInstanceState == null) take(intent)
        setContent { CompositionLocalProvider(LocalModel provides model) { Theme { Root() } } }
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); take(intent) }

    /** 点通知进来的，或者其他应用交来的文件。 */
    private fun take(i: Intent) {
        if (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return // 从最近任务回来时带的是旧内容
        if (i.getBooleanExtra("health", false)) return model.openHealth()
        i.getIntExtra("daily", 0).takeIf { it > 0 }?.let { return model.openDaily(it) }
        val uri = when (i.action) { Intent.ACTION_VIEW -> i.data; Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java); else -> null } ?: return
        if (uri.scheme != "content") return
        model.receive(localFile(uri))
    }
}

/** 系统给的文件地址换成能上传的文件，名字和大小问提供它的应用。 */
fun Context.localFile(uri: Uri): LocalFile {
    var name = ""
    var size = 0L
    runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) { name = c.getString(0).orEmpty(); if (!c.isNull(1)) size = c.getLong(1) }
        }
    }
    val app = applicationContext
    return LocalFile(name.ifBlank { uri.lastPathSegment?.substringAfterLast('/') ?: "文件" }, size) { app.contentResolver.openInputStream(uri) ?: throw java.io.IOException("读不到文件") }
}
