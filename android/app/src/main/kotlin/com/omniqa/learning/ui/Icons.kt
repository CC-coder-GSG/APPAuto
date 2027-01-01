package com.omniqa.learning.ui

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** 线条图标，24 格，与手机网页同一套画法。 */
enum class Glyph(private val d: String, private val weight: Float = 1.7f) {
    Sun("M12 16.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4"),
    Book("M12 6.5C10 5 7 4.5 3.5 4.7v13.6C7 18.1 10 18.6 12 20c2-1.4 5-1.9 8.5-1.7V4.7C17 4.5 14 5 12 6.5zM12 6.5V20"),
    Exam("M8.5 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5M9 3.5h6v3H9zM8.8 14l2.2 2.2 4.4-4.7"),
    Review("M4 5h9M4 10h6M4 15h5M4 20h7M13 17.2 19.2 11l2.3 2.3-6.2 6.2-2.9.6z"),
    Me("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5"),
    Back("M20 12H4.5M11 5.5 4.5 12l6.5 6.5"),
    Next("M9 5l7 7-7 7"),
    Prev("M15 5l-7 7 7 7"),
    Search("M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8"),
    Check("M5 12.5l4.5 4.5L19 7.5", 2f),
    Done("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.8 2.8 5.2-5.6"),
    Close("M6.5 6.5l11 11M17.5 6.5l-11 11"),
    File("M6 3.5h8l4.5 4.5v12a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4.5M8.5 12.5h7M8.5 16h5"),
    Link("M14 4.5h5.5V10M19.5 4.5 11 13M17.5 13.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h5"),
    Info("M12 20.8a8.8 8.8 0 1 0 0-17.6 8.8 8.8 0 0 0 0 17.6zM12 11.2v5M12 7.8v.1"),
    Flag("M6 21V4M6 4.5h11.5l-2.3 4 2.3 4H6"),
    Plus("M12 5v14M5 12h14"),
    Circle("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"),
    Square("M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"),
    Minus("M5 12h14"),
    More("M5.5 12h.01M12 12h.01M18.5 12h.01", 3f),
    Up("M5 15l7-7 7 7"),
    Down("M5 9l7 7 7-7"),
    Compass("M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM15.5 8.5l-2 5-5 2 2-5z"),
    Server("M4 5h16v6H4zM4 13h16v6H4zM7.5 8h.01M7.5 16h.01"),
    Bell("M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4"),
    Refresh("M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 3.5v4h-4"),
    Trash("M4.5 6.5h15M9.5 6.5V4h5v2.5M6.5 6.5l.8 13.5h9.4l.8-13.5M10 10.5v5.5M14 10.5v5.5"),
    Pencil("M4.5 19.5l1-4L16 5l3 3L8.5 18.5zM13.5 7.5l3 3"),
    Clip("M19 11.5l-7.2 7.2a4.5 4.5 0 0 1-6.4-6.4l7.6-7.6a3 3 0 0 1 4.3 4.3l-7.4 7.4a1.5 1.5 0 0 1-2.1-2.1l6.6-6.6"),
    Share("M12 15V4M7.5 8 12 3.5 16.5 8M6 11.5H5v9h14v-9h-1"),
    Code("M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM20 14v2.5M14 20h2.5M20 20v-.01"),
    Image("M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15.5 9.5h.01"),
    Folder("M3.5 6a1 1 0 0 1 1-1H10l2 2.5h7.5a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z"),
    Archive("M4 4.5h16V9H4zM5.5 9v10.5h13V9M10 12.5h4"),
    News("M4 5h12.5v14.5H5.5A1.5 1.5 0 0 1 4 18zM16.5 9H20v9a1.5 1.5 0 0 1-3 0M7 8.5h6.5M7 12h6.5M7 15.5h4"),
    Clock("M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2"),
    Warn("M12 4 2.8 19.5h18.4zM12 10v4.5M12 17v.1"),
    Offline("M3 3l18 18M8.5 15.5a5 5 0 0 1 6.5-.4M5.3 12.2a9.5 9.5 0 0 1 4.2-2.3M2.5 9a13.5 13.5 0 0 1 4.3-2.7M12 5.3c3.6 0 7 1.4 9.5 3.7M15.3 10.6a9.4 9.4 0 0 1 3.4 1.6M12 19v.1"),
    Calendar("M4 6h16v14H4zM4 10.5h16M8 3.5v4M16 3.5v4"),
    Spark("M12 3.5l1.9 5.1a2.5 2.5 0 0 0 1.5 1.5l5.1 1.9-5.1 1.9a2.5 2.5 0 0 0-1.5 1.5L12 20.5l-1.9-5.1a2.5 2.5 0 0 0-1.5-1.5L3.5 12l5.1-1.9a2.5 2.5 0 0 0 1.5-1.5z"),
    Copy("M9 9h11v11H9zM15 9V4H4v11h5"),
    Twins("M4 4h10v10H4zM10 14v6h10V10h-6"),
    Translate("M4 6h9M8.5 4v2M11 6c-.8 3.5-3 6.3-6.5 8M6 9c1.2 2.3 3 4 5.5 5M12.5 20l4-9.5 4 9.5M13.8 17h5.4"),
    Eye("M2.8 12S6 5.8 12 5.8 21.2 12 21.2 12 18 18.2 12 18.2 2.8 12 2.8 12zM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z"),
    EyeOff("M4 4l16 16M9.5 6.2c.8-.3 1.6-.4 2.5-.4 6 0 9.2 6.2 9.2 6.2a16 16 0 0 1-2.9 3.6M6.2 7.7C4 9.5 2.8 12 2.8 12S6 18.2 12 18.2c1.6 0 3-.4 4.2-1M10 10a2.8 2.8 0 0 0 4 4"),
    Send("M20.5 3.5 10.5 13.5M20.5 3.5 14 20.5l-3.5-7-7-3.5z"),
    Undo("M9 6 4.5 10.5 9 15M4.5 10.5H15a4.5 4.5 0 0 1 0 9h-4"),
    Library("M5 4h4v16H5zM9 4h4v16H9zM13.8 5l3.8-1 3.4 15.2-3.8.9z"),
    Medal("M12 14.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8.5 13.5 7 20.5l5-2.5 5 2.5-1.5-7M9.8 9l1.6 1.6 2.8-3"),
    Grid("M4 4h4.5v4.5H4zM9.8 4h4.5v4.5H9.8zM15.5 4H20v4.5h-4.5zM4 9.8h4.5v4.5H4zM9.8 9.8h4.5v4.5H9.8zM15.5 9.8H20v4.5h-4.5zM4 15.5h4.5V20H4zM9.8 15.5h4.5V20H9.8zM15.5 15.5H20V20h-4.5z", 1.5f),
    Cut("M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 7.7 20 18M8 16.3 20 6"),
    Pause("M8 5v14M16 5v14", 2f),
    Play("M8 5l11 7-11 7z");

    val vector: ImageVector by lazy {
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).addPath(PathParser().parsePathString(d).toNodes(), stroke = SolidColor(Color.Black), strokeLineWidth = weight, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round).build()
    }
}

@Composable fun Glyph(g: Glyph, size: Dp = 22.dp, tint: Color = LocalContentColor.current, modifier: Modifier = Modifier, label: String? = null) = Icon(g.vector, label, modifier.size(size), tint)
