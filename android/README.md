# QA 学习安卓 App

原生 Kotlin + Jetpack Compose，最低 Android 8.0。与 iOS App、手机网页使用同一套平台接口和账号，功能、文字和操作规则与 iOS 一致。1.x 版是显示手机网页的外壳，2.0 起换成原生，包名不变，可以直接覆盖安装。

功能：

- 学习：今日与往期文章、对照阅读、术语注释、课程与资料、附件预览、搜索、每日提醒
- 考试：答题、成绩；出题、预览、开始与结束、批阅、发布成绩
- 创作：新建和编辑课程、上传附件（文件或照片）、用分享码生成与获取文件、关联答题
- 管理（仅管理员）：学习安排、译文复核、疑似重复、推送过的文章、AI 出题、书籍上传与分节、来源与备稿、运行异常
- 历史主题与考核：旧版学习中心留下的资料、考核和成绩

## 构建与安装

需要 JDK 17 以上和 Android SDK 36。

```powershell
cd android
.\gradlew.bat testDebugUnitTest assembleRelease
```

发给组员用 `app/build/outputs/apk/release/app-release.apk`（体积小、运行快）；自己调试用 `assembleDebug`。两种包目前都用打包电脑上的调试签名，所以覆盖安装时要用同一台电脑打包，否则需要先卸载旧版，没交卷的答案和草稿会丢失。

## 需要知道的

- 首次打开连接 `https://qa.geonest.site`，可在登录页或“我的”中修改；内网地址要带端口，例如 `192.168.2.229:8000`。从 1.x 升级时沿用原来的服务器地址和提醒开关，需要重新登录一次。
- 手机端共用一个登录：同一账号在另一台手机登录后，这一台会退出，网页端不受影响。
- 每日提醒默认关闭，在“我的”里打开。由系统安排检查时间，不保证准点；App 被“强行停止”后不再检查。管理员还会收到需要处理的告警。
- 在微信、企业微信、文件管理里打开 EPUB 时可以选“QA 学习”，核对后再上传（仅管理员）。
- 未交卷的答案，以及没保存的课程、题目、批阅和复核修改只存在本机，卸载会丢失。书籍的授权依据不存手机。
- PPT、Word 由平台转成 PDF 后在 App 内查看，需要平台服务器装有 LibreOffice；没有安装时可用手机上的其他应用打开。

## 开发

| 目录 | 内容 |
|---|---|
| `core` | 接口、数据模型、草稿与登录保存、Markdown、提醒；`AppModel` 管登录状态、共用数据和页面栈 |
| `ui` | 各页面；`Parts.kt` 是共用控件，`Theme.kt` 是明暗两套颜色和字号 |
| `tools` | `topic-art.cjs` 从网页的画面代码生成 `ui/TopicArt.kt`；改画面只改 `frontend/js/topic-art.js`，再运行 `node android/tools/topic-art.cjs` |
| `test` / `androidTest` | 单元测试 / 端到端流程 |

- 页面不用导航库：每个标签一个 `Screen` 栈，`kept` 存这一页的数据、滚动位置和没填完的表单。取数据用 `screen.scope`，离开页面就取消；提交、上传用 `model.scope`，离开页面也会做完。
- 固定说明放进标题或选项旁的说明图标（`Tip`），不在页面上写解释句；状态、错误原因和操作后果直接显示。
- 动态封面共用一个绘制线程，最多占一半时间；页面滑动时暂停（`HoldArt`），系统关闭动画时只画一帧。

端到端流程会真实交卷、复核和上传，只接受 127.0.0.1 上的测试服务器，没有指定时自动跳过：

```powershell
.\gradlew.bat assembleDebug assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb reverse tcp:端口 tcp:端口
adb shell am instrument -w -e server http://127.0.0.1:端口 com.omniqa.learning.test/androidx.test.runner.AndroidJUnitRunner
```

需要电子书的用例另加 `-e book /data/local/tmp/书.epub`，文件先用 `adb push` 放进去。
