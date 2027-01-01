# QA 学习 iOS App

原生 SwiftUI，最低 iOS 26，界面使用系统的液态玻璃（Liquid Glass）。与安卓 App、手机网页使用同一套平台接口和账号。

功能与网页端学习中心一致：

- 学习：今日与往期文章、术语注释、课程与资料、附件预览、搜索、每日提醒
- 考试：答题、成绩；出题、预览、开始与结束、批阅、发布成绩
- 创作：新建和编辑课程、上传附件（文件或照片）、用分享码生成与获取文件、关联答题
- 管理（仅管理员）：学习安排（每天篇数、排期、自动通过门槛、板块方向、选文章先读再定）、译文复核、来源与备稿、运行异常
- 历史主题与考核：旧版学习中心留下的资料、考核和成绩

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

App 使用推送功能，必须用付费开发者账号签名（Xcode → Settings → Accounts 登录）；免费账号会提示不支持 Push Notifications。付费账号签名有效期为一年。要发给组员，需要付费账号并使用 TestFlight。

## 需要知道的

- 默认连接 https://qa.geonest.site，可在登录页或“我的”中修改。平台须为包含“每日文章”的版本，否则首页不显示文章。
- 手机端共用一个登录：同一账号在另一台手机登录后，这一台会退出，网页端不受影响。
- 平台配置了苹果推送密钥时，文章发布后几分钟内推送，划掉 App 也能收到（配置方法见 `LEARNING_CENTER.md`）。没有配置时由 iOS 安排后台检查，时间不保证准点，划掉 App 后不再检查。管理员告警始终由后台检查。
- 未交卷的答案，以及没保存的课程、题目、批阅和复核修改只存在本机，删除 App 会丢失。
- 卡片画面由文章编号决定，共 14 种画面、每个主题 3 套配色、3 种版式；没有新文章的日子每天换一篇推荐。手机网页用同一套算法，同一篇文章两端看到同一张图。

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
