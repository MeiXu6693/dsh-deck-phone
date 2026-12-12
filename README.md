# DSH Deck 手机控制

`dsh-deck-phone` 是 DSH Deck 的独立插件：启用后，Deck 中的 Agent 可以使用 Android 手机工具和后台副屏。插件通过本机 Deck Android 服务执行操作，支持跨会话互斥和用户接管通知。

它是单独的 npm 包，不内嵌在 `dsh-deck-bridge` 里。Deck 客户端会把它和 `dsh-deck-bridge`、`dsh-deck-touch` 分别安装，三个插件各自注册、各自升级。在 DSH 插件页的「手机控制」条目里可以单独停用或重新启用；停用后会话里不再出现 `mcp__deck_phone__*` 工具。

使用 `hand_to_user` 请求副屏接管，普通提问使用 DSH 自带的 `ask_user_question`。

## 兼容性

插件通过 `@deepseek-ai/dsh-mcp-client` 注册工具，所以 `peerDependencies` 跟着 DSH 一起走：`>=0.2.2-rc.5 <0.4.0`。DSH 的插件兼容性门禁只认 `engines.dsh` 和 `@deepseek-ai/dsh*` peer 范围，peer 范围没盖住当前 DSH 时，插件行会在启动预检里被强制 disable（日志里是 `incompatible with dsh ...`），插件页里也就启用不了。升级到新的 DSH 主版本时要同步放宽这个范围。

## 开发和发布

使用 Node.js 22 或更新版本运行 `npm test`。测试会检查服务端入口语法及 npm 包中的 DSH 补丁和本地化文件。

更新 `package.json` 和 `CHANGELOG.md` 后，推送与包版本一致的 `v` 标签。GitHub Actions 会运行测试，使用 npm Trusted Publishing 发布带 provenance 的 npm 包，并创建 GitHub Release。
