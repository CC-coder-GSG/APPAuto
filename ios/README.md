# QA 学习 iOS App

原生 SwiftUI，最低 iOS 26，界面使用系统的液态玻璃（Liquid Glass）。与安卓 App、手机网页使用同一套平台接口和账号。

功能：今日文章与往期、课程与资料（含附件预览）、考试答题与成绩、出题人统计、译文复核与运行异常（仅管理员）、搜索、每日文章提醒、正文术语注释。出题、批阅和发布成绩仍在网页端。

## 装到自己的 iPhone

需要 Mac、Xcode 27 和 iOS 26 或更高版本的 iPhone。

1. 拉取代码并打开工程：

       git clone -b feat/postgresql-adaptation git@github.com:CC-coder-GSG/APPAuto.git
       open APPAuto/ios/QALearn.xcodeproj

   已有仓库时，在仓库目录执行 `git fetch && git switch feat/postgresql-adaptation && git pull`。
2. iPhone 用数据线连接 Mac，在手机上点“信任”；在“设置 → 隐私与安全性 → 开发者模式”中打开开发者模式（会重启）。
3. Xcode 左侧选中 QALearn 工程 → 目标 QALearn → Signing & Capabilities，确认 Team 是自己的账号。提示标识符已被占用时，把 Bundle Identifier 改成别的名字。
4. 顶部选择自己的 iPhone，按 Command + R。
5. 首次打开若提示“不受信任的开发者”，到“设置 → 通用 → VPN 与设备管理”中信任。

免费 Apple 账号签名的 App 7 天后失效，需要重新安装；付费开发者账号为一年。要发给组员，需要付费账号并使用 TestFlight。

## 需要知道的

- 默认连接 https://qa.geonest.site，可在登录页或“我的”中修改。平台须为包含“每日文章”的版本，否则首页不显示文章。
- 手机端共用一个登录：同一账号在另一台手机登录后，这一台会退出，网页端不受影响。
- 提醒由 iOS 安排后台检查，时间不保证准点；从多任务界面划掉 App 后系统不再后台检查。
- 未交卷的答案和未保存的复核修改只存在本机，删除 App 会丢失。

## 开发

工程文件由 [XcodeGen](https://github.com/yonaskolb/XcodeGen) 根据 `project.yml` 生成，增删文件后运行 `xcodegen`，并把 `QALearn.xcodeproj` 一起提交。

| 目录 | 内容 |
|---|---|
| `QALearn/Core` | 接口、数据模型、草稿与登录保存、Markdown、提醒 |
| `QALearn/Views` | 各页面；`Components.swift` 是共用控件 |
| `tools` | `topic-art.cjs` 从网页的画面代码生成 `Views/TopicArt.swift`；改画面只改 `frontend/js/topic-art.js`，再运行 `node ios/tools/topic-art.cjs` |
| `QALearn/Resources` | 颜色（明暗两套）和 Icon Composer 图标 |
| `Tests` / `UITests` | 单元测试 / 端到端流程 |

单元测试按 Command + U。界面测试会真实交卷和复核，只接受 127.0.0.1 上的测试服务器，没有指定时自动跳过：

    TEST_RUNNER_SERVER=http://127.0.0.1:端口 xcodebuild test -project QALearn.xcodeproj -scheme QALearn -destination 'name=iPhone 17 Pro'

玻璃效果只用在导航、标签栏、操作条和按钮上，正文和列表用实色卡片，保证可读性。
