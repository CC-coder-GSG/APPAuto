package com.omniqa.learning.ui

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.omniqa.learning.core.ArtLook
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

val ArtLook.colors: List<Color> get() = TopicArt.inks[ink].map { Color(0xFF000000.toInt() or it) }

/** 主题动态画面，与网页端同一套着色器。切到后台或系统关掉动画时停住，画面出来前先显示同色渐变。 */
@Composable fun Art(topic: Int?, id: Int, modifier: Modifier = Modifier) {
    val look = remember(topic, id) { ArtLook.of(topic, id) }
    val c = look.colors
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val running = state.isAtLeast(Lifecycle.State.RESUMED) && ValueAnimator.areAnimatorsEnabled()
    Box(modifier.background(Brush.verticalGradient(listOf(c[2], c[1], c[0]))).clearAndSetSemantics { }) {
        key(look) { AndroidView({ ArtSurface(it, look, abs(id) * 13 % 97) }, Modifier.fillMaxSize(), update = { it.running(running) }) }
    }
}

/** 页面滑动时画面先停住，把资源让给滑动，停下后接着动。 */
@Composable fun HoldArt(state: LazyListState) {
    LaunchedEffect(state) { snapshotFlow { state.isScrollInProgress }.collect { ArtGpu.held = it } }
    DisposableEffect(state) { onDispose { ArtGpu.held = false } }
}

/** 画面上放文字时，从下往上压暗，保证可读。 */
fun Modifier.artShade() = drawWithContent { drawContent(); drawRect(Brush.verticalGradient(0.15f to Color.Black.copy(alpha = 0.06f), 0.6f to Color.Black.copy(alpha = 0.52f), 1f to Color.Black.copy(alpha = 0.8f))) }

private class ArtSurface(context: Context, look: ArtLook, seed: Int) : TextureView(context), TextureView.SurfaceTextureListener {
    private val target = ArtGpu.Target(look, seed) { post { animate().alpha(1f).setDuration(250).start() } }

    init { isOpaque = false; alpha = 0f; surfaceTextureListener = this }

    fun running(on: Boolean) { target.running = on; if (on) ArtGpu.wake() }

    /** 画面柔和，不需要按屏幕像素画满。 */
    private fun fit(t: SurfaceTexture, w: Int, h: Int) {
        val density = resources.displayMetrics.density
        val k = min(density, 1.6f) * min(1f, 460f / (w / density)) / density
        target.width = (w * k).roundToInt().coerceAtLeast(1)
        target.height = (h * k).roundToInt().coerceAtLeast(1)
        t.setDefaultBufferSize(target.width, target.height)
    }
    override fun onSurfaceTextureAvailable(t: SurfaceTexture, w: Int, h: Int) { fit(t, w, h); ArtGpu.add(target, t) }
    override fun onSurfaceTextureSizeChanged(t: SurfaceTexture, w: Int, h: Int) { fit(t, w, h); ArtGpu.redraw(target) }
    override fun onSurfaceTextureDestroyed(t: SurfaceTexture): Boolean { ArtGpu.remove(target, t); return false }
    override fun onSurfaceTextureUpdated(t: SurfaceTexture) {}
}

/** 所有画面共用一个绘制线程和一份着色器；每种画面用到时才编译。设备不支持时只显示渐变。 */
private object ArtGpu {
    class Target(val look: ArtLook, val seed: Int, val shown: () -> Unit) {
        @Volatile var running = false
        @Volatile var width = 1
        @Volatile var height = 1
        var surface: EGLSurface? = null
        var drawn = false
    }
    private class Program(val id: Int, val size: Int, val time: Int, val ink: Int)

    private val thread = Handler(HandlerThread("art").apply { start() }.looper)
    private val targets = ArrayList<Target>()
    private val programs = HashMap<Int, Program?>()
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var config: EGLConfig? = null
    private var context: EGLContext = EGL14.EGL_NO_CONTEXT
    private var idle: EGLSurface = EGL14.EGL_NO_SURFACE
    private var dead = false
    private var ticking = false
    private var clock = 0L
    private var last = 0L
    @Volatile var held = false
    private val rgb = TopicArt.inks.map { c -> FloatArray(15) { i -> (c[i / 3] shr (16 - i % 3 * 8) and 255) / 255f } }
    private val triangle = ByteBuffer.allocateDirect(24).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { put(floatArrayOf(-1f, -1f, 3f, -1f, -1f, 3f)); position(0) }
    private val tick = object : Runnable {
        override fun run() {
            val began = SystemClock.uptimeMillis()
            var any = false
            if (!held) clock += (began - last).coerceAtMost(100) // 停住的时间不算，接着动时不会跳
            last = began
            for (t in targets) if (t.running) { any = true; if (!held) paint(t) }
            ticking = any
            val used = SystemClock.uptimeMillis() - began
            if (any) thread.postDelayed(this, (33 - used).coerceAtLeast(used).coerceIn(12, 500)) // 约 30 帧；机器慢时最多占一半时间，把资源留给操作
        }
    }

    fun wake() { thread.post { if (!ticking) { ticking = true; tick.run() } } }
    fun redraw(t: Target) { thread.post { if (t in targets) paint(t) } }
    fun add(t: Target, texture: SurfaceTexture) {
        thread.post {
            if (setup()) {
                t.surface = EGL14.eglCreateWindowSurface(display, config, texture, intArrayOf(EGL14.EGL_NONE), 0).takeIf { it != EGL14.EGL_NO_SURFACE }
                if (t.surface != null) { targets += t; paint(t); wake() }
            }
        }
    }
    /** 系统交还画布时，先等绘制线程用完再释放。 */
    fun remove(t: Target, texture: SurfaceTexture) {
        thread.post {
            targets -= t
            t.surface?.let { EGL14.eglMakeCurrent(display, idle, idle, context); EGL14.eglDestroySurface(display, it) }
            t.surface = null
            texture.release()
        }
    }

    private fun setup(): Boolean {
        if (dead) return false
        if (context != EGL14.EGL_NO_CONTEXT) return true
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        val v = IntArray(2)
        val found = arrayOfNulls<EGLConfig>(1)
        val want = intArrayOf(EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8, EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT, EGL14.EGL_NONE)
        if (EGL14.eglInitialize(display, v, 0, v, 1) && EGL14.eglChooseConfig(display, want, 0, found, 0, 1, v, 0) && found[0] != null) {
            config = found[0]
            context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
            idle = EGL14.eglCreatePbufferSurface(display, config, intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0)
        }
        if (context == EGL14.EGL_NO_CONTEXT) { dead = true; Log.w("Art", "不支持动态画面，只显示底色") }
        return !dead
    }

    private fun program(scene: Int): Program? = programs.getOrPut(scene) {
        fun make(type: Int, source: String) = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it, source); GLES20.glCompileShader(it) }
        val p = GLES20.glCreateProgram()
        GLES20.glAttachShader(p, make(GLES20.GL_VERTEX_SHADER, TopicArt.VERTEX))
        GLES20.glAttachShader(p, make(GLES20.GL_FRAGMENT_SHADER, TopicArt.fragment(scene)))
        GLES20.glBindAttribLocation(p, 0, "a")
        GLES20.glLinkProgram(p)
        val ok = IntArray(1)
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0)
        if (ok[0] == 0) { Log.w("Art", "画面 $scene 没有编译成功：" + GLES20.glGetProgramInfoLog(p)); null }
        else Program(p, GLES20.glGetUniformLocation(p, "size"), GLES20.glGetUniformLocation(p, "time"), GLES20.glGetUniformLocation(p, "ink"))
    }

    private fun paint(t: Target) {
        val surface = t.surface ?: return
        if (!EGL14.eglMakeCurrent(display, surface, surface, context)) return
        val p = program(t.look.scene) ?: return
        EGL14.eglSwapInterval(display, 0)
        GLES20.glViewport(0, 0, t.width, t.height)
        GLES20.glUseProgram(p.id)
        GLES20.glUniform2f(p.size, t.width.toFloat(), t.height.toFloat())
        GLES20.glUniform1f(p.time, 20 + clock % 3_600_000 / 1000f + t.seed)
        GLES20.glUniform3fv(p.ink, 5, rgb[t.look.ink], 0)
        GLES20.glEnableVertexAttribArray(0)
        GLES20.glVertexAttribPointer(0, 2, GLES20.GL_FLOAT, false, 0, triangle)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, 3)
        if (EGL14.eglSwapBuffers(display, surface) && !t.drawn) { t.drawn = true; t.shown() }
    }
}
