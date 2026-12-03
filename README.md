# DSH Deck 手机控制

`dsh-deck-phone` 是 DSH Deck 的可选插件。启用后，Deck 中的 Agent 可以使用 Android 手机工具和后台副屏。插件通过本机 Deck Android 服务执行操作，支持跨会话互斥和用户接管通知。

使用 Deck 插件组合包时，手机控制随「DSH Deck」一起安装并默认开启。可在 DSH 插件页打开「DSH Deck」详情，单独关闭「手机控制」。使用独立插件的 Deck 版本可以在 DSH 插件页按包名 `dsh-deck-phone` 安装。使用 `hand_to_user` 请求副屏接管，普通提问使用 DSH 自带的 `ask_user_question`。

## 开发和发布

使用 Node.js 22 或更新版本运行 `npm test`。测试会检查服务端入口语法及 npm 包中的 DSH 补丁和本地化文件。

更新 `package.json` 和 `CHANGELOG.md` 后，推送与包版本一致的 `v` 标签。GitHub Actions 会运行测试，使用 npm Trusted Publishing 发布带 provenance 的 npm 包，并创建 GitHub Release。
