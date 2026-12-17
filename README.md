# @xiangyaoan/dsh-ssh

DSH 的 SSH 终端插件。在左侧栏保存 SSH 主机，打开交互式终端；**你和 AI 共享同一个会话**——你敲的命令 AI 能看到输出，AI 要执行命令必须先在面板里经你确认，所有操作实时显示在终端里。

## 功能

- **连接管理**：名称、主机、端口、用户名，密码或私钥认证（私钥支持口令）。
- **凭据安全**：密码和私钥口令存进 DSH 凭据库（`dsh-ssh/<连接 id>`），不写入 `connections.json`，也不进页面 localStorage。
- **多会话**：一个主机可同时开多个终端，tab 切换。
- **真终端**：xterm.js 渲染，`vim`/`top` 这类全屏程序正常工作。
- **人和 AI 共享 PTY**：AI 的命令写进你正在看的那个 shell，cwd、环境变量、sudo 状态天然共享。
- **确认门**：AI 每条命令提交后挂起，面板弹出卡片显示命令内容，你点「允许」才执行，点「拒绝」或 120 秒不操作则不执行。
- **每连接授权**：只有勾选「允许 AI 工具使用此连接」的连接，AI 才能操作。

## AI 工具

| 工具 | 作用 |
|---|---|
| `ssh_connections` | 列出已共享的连接（不含密码） |
| `ssh_sessions` | 打开新会话，或列出当前会话 |
| `ssh_run` | 在会话里执行一条命令，**等待用户确认**，返回输出 |
| `ssh_input` | 发送原始按键（Ctrl+C、回答 y/n 提示等），**同样需要确认** |

## 安装

```bash
# 在 DSH 里安装
install_bundle  C:\path\to\dsh-ssh
```

或从 git URL 安装。依赖 `ssh2`（纯 JS 可用，无需原生构建）和 `xterm`。

## 使用

1. 左侧栏点「SSH 终端」→「新增连接」，填写主机信息，勾选「允许 AI 工具使用此连接」，保存。
2. 点「连接」打开终端。你可以直接在里面敲命令。
3. 让 AI 操作时，它会调 `ssh_run` 提交命令；面板底部弹出确认卡片，点「允许」后命令才真正执行。

## 开发

```bash
pnpm install
node build-client.cjs       # 从 client.src.js + vendor/ 生成 client.js
node credentials.test.js   # 凭据同步
node gate.test.js          # 确认门
node e2e.test.mjs          # 端到端，需要 127.0.0.1:2222 有 SSH 服务器，否则跳过
```

**不要直接改 `client.js`**，它是由 `client.src.js` 生成的。xterm.js 的 UMD 源码和样式内联在 bundle 里：DSH 的 `/plugins/<pkg>/assets/` 路由只服务图片和字体，不服务 `.js`/`.css`，所以第三方库必须进 bundle 本身。

## 许可

MIT
