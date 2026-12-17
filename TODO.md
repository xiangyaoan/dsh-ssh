# TODO — dsh-ssh

改进清单。勾选项已完成；未勾选项按优先级排列，欢迎提 PR。

## 发版流程

- **每次发布前递增 `package.json` 的 `version`。** DSH 插件管理器用版本号判断"这是一个包的更新"；版本不变时，用 git URL 重新 `install_bundle` 会返回 `ambiguous-install`，且不会自动重载运行中的插件。
- 递增规则按语义化版本：只修 bug 用 patch，加功能用 minor，破坏性变更用 major。
- 同步更新 `CHANGELOG.md`，并打 git tag（`v1.0.1` 形式）。

## 安全

- [x] 密码 / 私钥口令进 `ctx.credentials`，`connections.json` 和 localStorage 不存明文
- [x] AI 每条命令和原始输入都要用户在面板确认；120 秒不操作自动拒绝
- [x] 每连接「允许 AI 工具使用此连接」开关
- [x] 确认卡片完整显示即将执行的命令
- [ ] 可选：按命令模式自动放行（如只读命令 `ls`/`cat`/`status`），减少确认疲劳
- [ ] 可选：确认卡片显示命令的"风险提示"（含 `rm`/`sudo`/`>` 重定向时高亮）
- [ ] 会话空闲超时自动断开

## 功能

- [x] 密码 + 私钥两种认证
- [x] 多会话，tab 切换
- [x] xterm.js 真终端
- [ ] 支持 `~` 展开的私钥路径（当前需要绝对路径）
- [ ] 支持 ssh-agent / `~/.ssh/config` 里已有的 Host 别名
- [ ] 跳板机（ProxyJump）
- [ ] 文件上传 / 下载（SFTP）
- [ ] 会话输出搜索 / 复制

## 健壮性

- [x] 工具返回值全部收敛为确定 JSON 值（协议拒绝 `undefined`）
- [x] 确认门：`created` 事件在 `resolve` 接好之后再发，同步决定的监听器不会卡住
- [x] 重启不丢密码：页面没发密码时 Host 保留已存的
- [ ] `ssh_run` 的完成判定目前靠"输出静默"，长时间无输出的命令（如 `sleep 100`）会被判为仍在运行；考虑用唯一标记 + `echo` 包裹
- [ ] 连接断开后的自动重连
