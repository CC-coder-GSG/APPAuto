package com.omniqa.learning.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** 配色与 iOS 的资源目录、手机网页一致：暖白纸面、橙色强调。 */
@Immutable data class Palette(
    val canvas: Color, val surface: Color, val sunken: Color, val text: Color, val soft: Color, val accent: Color, val onAccent: Color, val good: Color, val bad: Color, val line: Color, val dark: Boolean,
)
private val light = Palette(Color(0xFFF6F3EF), Color.White, Color(0xFFEDE8E2), Color(0xFF1B1714), Color(0xFF645C55), Color(0xFFC74A09), Color.White, Color(0xFF2C6E49), Color(0xFFB3261E), Color(0x1F3A2A1C), false)
private val dark = Palette(Color(0xFF110F0D), Color(0xFF1F1B18), Color(0xFF2B2622), Color(0xFFF3EDE7), Color(0xFFB3A89E), Color(0xFFF07A42), Color(0xFF2A0F02), Color(0xFF7CC79A), Color(0xFFFF8F85), Color(0x26FFEBDC), true)

private val LocalPalette = staticCompositionLocalOf { light }
val palette: Palette @Composable get() = LocalPalette.current

/** 字号。中文行距比西文大一些才好读。 */
object Type {
    private fun of(size: Int, weight: FontWeight = FontWeight.Normal, line: Float = 1.45f) =
        TextStyle(fontSize = size.sp, fontWeight = weight, lineHeight = line.em, platformStyle = PlatformTextStyle(includeFontPadding = false), lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None))
    val large = of(30, FontWeight.Bold, 1.25f)
    val title = of(25, FontWeight.Bold, 1.32f)
    val title2 = of(21, FontWeight.Bold, 1.35f)
    val title3 = of(18, FontWeight.Bold, 1.4f)
    val head = of(16, FontWeight.SemiBold)
    val body = of(16)
    /** 文章正文。 */
    val read = of(17, line = 1.72f)
    val sub = of(14)
    val foot = of(13)
    val small = of(12)
}
fun TextStyle.bold() = copy(fontWeight = FontWeight.Bold)
fun TextStyle.semi() = copy(fontWeight = FontWeight.SemiBold)
fun TextStyle.medium() = copy(fontWeight = FontWeight.Medium)
fun TextStyle.line(h: TextUnit) = copy(lineHeight = h)

@Composable fun Theme(night: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val p = if (night) dark else light
    val scheme = if (night) darkColorScheme(
        primary = p.accent, onPrimary = p.onAccent, background = p.canvas, onBackground = p.text, surface = p.surface, onSurface = p.text, onSurfaceVariant = p.soft, surfaceVariant = p.sunken, secondaryContainer = p.accent.copy(alpha = 0.22f).over(p.surface), onSecondaryContainer = p.accent,
        surfaceContainer = p.surface, surfaceContainerHigh = p.surface, surfaceContainerHighest = p.sunken, surfaceContainerLow = p.surface, outline = p.soft, outlineVariant = p.line, error = p.bad,
    ) else lightColorScheme(
        primary = p.accent, onPrimary = p.onAccent, background = p.canvas, onBackground = p.text, surface = p.surface, onSurface = p.text, onSurfaceVariant = p.soft, surfaceVariant = p.sunken, secondaryContainer = p.accent.copy(alpha = 0.14f).over(p.surface), onSecondaryContainer = p.accent,
        surfaceContainer = p.surface, surfaceContainerHigh = p.surface, surfaceContainerHighest = p.sunken, surfaceContainerLow = p.surface, outline = p.soft, outlineVariant = p.line, error = p.bad,
    )
    MaterialTheme(scheme) { CompositionLocalProvider(LocalPalette provides p, LocalContentColor provides p.text, LocalTextStyle provides Type.body, content = content) }
}

private fun Color.over(under: Color) = Color(red * alpha + under.red * (1 - alpha), green * alpha + under.green * (1 - alpha), blue * alpha + under.blue * (1 - alpha))
