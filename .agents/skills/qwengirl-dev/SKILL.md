---
name: qwengirl-dev
description: 开发、调试、部署「林知夏 · 夏夏」AI 女友小程序（Node 服务 + 网页前端 + Android WebView APK）。当需要改功能、修 bug、导入酒馆角色卡、处理远程访问/隧道 502、更新服务器或 GitHub 仓库时使用。
---

# 林知夏 · 夏夏 开发与运维

项目位置：`<project>\app`（运行目录）、`<project>\android`（APK 工程）、`<project>\github-repo`（GitHub 仓库副本）、`<project>\进度记录.md`（每次改动追加记录）。

## 架构速查

- `app/server.js`：单文件 HTTP 服务（默认 3456，`PORT`/`HOST` 可配），所有 `/api/*` 路由、聊天、记忆、好感、角色卡、TTS、访问密码。
- `app/core/`：增强层（`promptkit` 提示词、`memorykit` 记忆、`worldbook` 世界书、`cardkit` 角色卡、`outputkit` 输出契约、`diag`、`selftest`、`regression` 历史 bug 回归测试、`zipkit` 备份）。
- `app/public/`：`index.html`、`app.js`、`style.css`、`console.html`、`images/`、`stickers/`。静态文件每次从磁盘读，改完刷新即生效（服务端改动才要重启）。
- `app/data/`：运行时数据（不入库）。`config.json`、`characters.json`、`characters/<id>/{character,look,chat,memory,state,diary,card,worldbook}.json`、`mem/`、`voices/`、上传的图片视频。
- `android/`：`MainActivity.java`（WebView，`DEFAULT_URL` 是默认服务器地址）、`build.sh`（aapt2→javac→d8→zipalign→apksigner，工具在 `<work>/android`）。

## 开发流程

1. 改代码前先读相关片段（`server.js` 很大，多处改过）。
2. 语法与自测：`cd app && node -c server.js && node -c public/app.js && npm test`（`core/selftest.js` 38 项 + `core/regression.js` 117 项，全过）。
3. 破坏性测试只在副本：`<work>/apptest`（`PORT=3457 node server.js`），同步文件用 `cp`。
4. 浏览器验证用无头 Chrome + CDP（脚本模板 `<work>/cdp-*.js`，Chrome 在 `C:/Program Files/Google/Chrome/Application/chrome.exe`）。
5. 改完追加 `进度记录.md`。

## 部署到服务器（Altare 免费沙箱）

- SSH：`ssh -p 2222 root@your-server.example.com`（解析到 `your-server-ip`；公钥 `<ssh-key>` 已加）；直连超时时走本地代理：`ssh -o ProxyCommand="node <work>/sshproxy.js %h %p" -p 2222 root@your-server.example.com`。程序在 `<app-dir>/app`；Node 22 在 `/opt/node`。
- 公网地址：`https://your-server.example.com`（Altare Tunnel，转发到沙箱 `localhost:3456`）；访问密码在服务器本地配置里（不入库）。
- 启停脚本（沙箱无 systemd）：`bash <app-dir>/start.sh`（服务+隧道+保活守护）、`stop.sh`、`status.sh`、`clean.sh`、`restart-tunnel.sh`。
- 更新代码：`cat server.js | ssh ... 'cat > <app-dir>/app/server.js'`（scp 走代理容易卡住，用 ssh 流式写文件更稳；前端文件放 `public/`）；然后 `ssh ... 'bash <app-dir>/start.sh'`（**单独执行**，别在同一条命令里带 `qwengirl-watch`/`altr tunnel`/`node server.js` 字样）。
- 不要用本地 `data/` 覆盖服务器 `data/`（服务器是线上数据）；只传代码文件。

## 常见问题与对策

- **隧道 502**：Altare 边缘随机丢包（约 5%~10%）。已有兜底：前端 GET 重试 3 次、发消息带 `reqId` 幂等重试、`index.html` 守护刷新、APK `onReceivedHttpError` 自动 reload。不要靠保活请求解决。
- **隧道地址变了**：快速隧道重启时旧隧道还在线会新建一条。只保留一条隧道（`altr tunnel ls`，多余的 `echo y | altr tunnel rm <name>`），重启隧道前等 6 秒（`restart-tunnel.sh` 已处理）；`start.sh` 里隧道已在跑就不动它。
- **静态文件被边缘缓存**：`serveStatic` 用 `Cache-Control: no-store`，`index.html` 里 `app.js`/`style.css` 带 `?v=YYYYMMDD`，改前端后升版本号。
- **视频不显示/加载慢**：用 ffmpeg 压到 720p CRF30（`-vf scale=-2:720 -c:v libx264 -crf 30 -preset veryfast -movflags +faststart -an`），原文件备份到 `<work>/orig-videos/`。
- **聊天发送失败**：先看服务器日志 `<app-dir>/logs/server.log`；再测模型接口（服务器上 `node -e "fetch(...)"`，curl 会被 Cloudflare 拦 UA）；服务端 `/api/chat` 已 try/catch 返回 502 + 具体错误，`callLLM` 60s 超时。
- **酒馆角色卡导入**：PNG 读 `tEXt`/`iTXt`/`zTXt` 的 `chara`/`ccv3`（优先 V3），JSON 支持 V1/V2/V3；导入时 `stStripHtml` 去 HTML（保留 `<START>`）、`stFillMacros` 替换 `{{char}}`/`{{user}}`；世界书 entries 支持数组/对象、keys 数组/逗号串、position 字符串/数字。
- **访问密码**：`config.accessPassword`，HMAC Cookie `qw_auth`；`save.config()` 是白名单，新增配置字段记得加进去。
- **衣橱自动换装**：`autoPickOutfit(force)` 按角色当地日期一天换一次（`state.outfitDate`），开关 `config.autoOutfit.enabled`，手动接口 `POST /api/wardrobe/random`；`/api/state`、`scheduleTick`、`doChat`、`loadCharacterData`、启动时都会触发。
- **async 路由抛错会挂起请求**：新路由记得 try/catch 返回 JSON 错误。

## Windows / Git Bash 注意

- 没有 `rg`/`python`/`unzip`/`strings`；用 `grep`、`node`、JDK `jar`。
- `pkill -f "模式"` 的模式若出现在当前命令行会自杀 → 把启停逻辑写进服务器脚本再执行。
- Windows curl 的 `/tmp`、`~` 路径不可靠 → 用 `<work>/tmp` 下的相对路径或 `cygpath -w`。
- `.js` 关联 WScript，不能双击 `server.js`，用 `启动.bat`。
- PowerShell 的 `$_` 在 bash 单引号里才安全。

## 更新 GitHub

- 仓库：`https://github.com/mengqiai-pixel/qwengirl`（公开，MIT）。
- 本地副本：`<project>/github-repo`（`app/` 代码 + `android/` 源码 + `docs/` + `.agents/skills/` + README/LICENSE/.gitignore；不含 `data/`、keystore、APK）。
- 流程：把改动同步到 `github-repo/` → `cd github-repo && git add -A && git commit -m "..." && git push`，带代理：`export HTTPS_PROXY=http://127.0.0.1:7897 HTTP_PROXY=http://127.0.0.1:7897`。
- `gh` 在 `<work>/bin/gh/bin/gh.exe`（已登录 `mengqiai-pixel`）。

## 验证清单

- `node -c server.js`、`node -c public/app.js`、`node core/selftest.js` 通过。
- 副本上冒烟/CDP 无 JS 报错。
- 服务器 `status.sh` 正常、公网页面 200、登录流程正常。
- 线上数据未被测试污染（测试消息/角色已删）。
- `进度记录.md` 已更新。
