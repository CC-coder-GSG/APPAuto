# QA 学习安卓 App

全屏显示平台的 `/mobile` 页面，与 iOS App 使用同一套账号、内容和接口。页面改动随平台更新，不用重装 App；只有外壳改动才需要重新打包。

## 构建

```powershell
cd android
.\gradlew.bat assembleDebug testDebugUnitTest
```

输出文件：`app/build/outputs/apk/debug/app-debug.apk`。覆盖安装时要用同一台电脑打包（签名一致），否则需要先卸载旧版。

## 服务器地址

首次打开直接使用 `https://qa.geonest.site`，公司内外都能用。需要改用别的地址时，在登录页或“我的”里点服务器地址；连接失败时也会出现同样的页面。填写后先测试能否连上再保存，内网地址要带端口，例如 `192.168.2.229:8000`。

## 外壳负责什么

| 文件 | 内容 |
|---|---|
| `MainActivity` | 全屏与挖孔区、软键盘、WebView、附件下载与打开、给页面用的接口 |
| `ServerPanel` / `ServerCheck` | 服务器设置与连接失败页、地址整理与连接测试 |
| `PaperView` | 设置页和启动封面的动态背景 |
| `Reminder` | 每日文章提醒，规则与 iOS 端一致 |

- 页面一直铺到状态栏、挖孔和手势条下面。外壳通过 `window.onInsets("上,右,下,左")` 告诉页面这些区域的尺寸，页面用 `--sat` 等变量避让；连接的平台还是旧版页面时，外壳自动留出边距。
- 每日文章提醒默认关闭，在“我的”里打开。时间由系统安排，不保证准点；App 被“强行停止”后不再检查。
- PPT、Word 等文件由平台转成 PDF 后在 App 内查看，需要平台服务器装有 LibreOffice；没有安装时可下载后用手机上的其他应用打开。
