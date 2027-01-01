---
name: qwengirl-dev
description: 开发、调试、部署「林知夏 · 夏夏」AI 女友小程序（Node 服务 + 网页前端 + Android WebView APK）。当需要改功能、修 bug、导入酒馆角色卡、处理远程访问/隧道 502、更新服务器或 GitHub 仓库时使用。
---

# 林知夏 · 夏夏 开发与运维

项目位置：`app/`（运行目录）、`android/`（APK 工程）、`docs/`（项目经验总结）。

## 架构速查

- `app/server.js`：单文件 HTTP 服务（默认 3456，`PORT`/`HOST` 可配），所有 `/api/*` 路由、聊天、记忆、好感、角色卡、TTS、访问密码。
- `app/core/`：增强层（`promptkit` 提示词、`memorykit` 记忆、`worldbook` 世界书、`cardkit` 角色卡、`outputkit` 输出契约、`diag`、`selftest`、`regression` 历史 bug 回归测试、`reliability` 可靠性/媒体测试、`authtest` 认证测试、`voicetest` 语音链路测试、`zipkit` 备份、`storekit` 原子写入与备份轮换、`mediakit` 媒体生成独立模块、`authkit` 密码哈希/会话/限速、`voicekit` 语音链路编排、`asrkit` 语音识别、`scenekit` 场景↔动作规则、`scenemedia` 场景发图规则）。
- `app/public/`：`index.html`、`app.js`、`style.css`、`console.html`、`images/`、`stickers/`。静态文件每次从磁盘读，改完刷新即生效（服务端改动才要重启）。
- `app/data/`：运行时数据（不入库）。`config.json`、`characters.json`、`characters/<id>/{character,look,chat,memory,state,diary,card,worldbook}.json`、`mem/`、`voices/`、上传的图片视频。
- `android/`：`MainActivity.java`（WebView 壳，`DEFAULT_URL=""` 首次打开弹服务器地址对话框）、`UrlPolicy.java`（纯 Java 地址策略：只允许 https、本地 HTTP 开关、域名白名单、危险协议拦截）、`res/xml/{network_security_config,backup_rules,data_extraction_rules}.xml`、`test/UrlPolicyTest.java`（桌面 JDK 单测）、`build.sh`（aapt2→javac→d8→zipalign→apksigner）。当前 APK v1.13（versionCode 14）。

## 开发流程

1. 改代码前先读相关片段（`server.js` 很大，多处改过）。
2. 语法与自测：`cd app && node -c server.js && node -c public/app.js && npm test`（`core/selftest.js` 38 项 + `core/regression.js` 166 项 + `core/reliability.js` 35 项 + `core/authtest.js` 48 项 + `core/voicetest.js` 56 项，全过；没有 `../android` 时 voicetest 为 52 项）。
3. 破坏性测试只在副本目录（`PORT=3457 node server.js`），同步文件用 `cp`。
4. 浏览器验证用无头 Chrome + CDP。
5. 改完追加进度记录。

## 部署到服务器（以 Altare 免费沙箱为例）

- 服务器地址、SSH 端口、公网隧道地址、访问密码等属于**个人运维信息，不要写进公开仓库**；部署时在本地私有笔记里维护。
- 启停脚本（沙箱无 systemd）：`start.sh`（服务+隧道+保活守护）、`stop.sh`、`status.sh`、`clean.sh`、`restart-tunnel.sh`。
- 更新代码：用 `ssh` 流式写文件（`cat server.js | ssh ... 'cat > <app>/server.js'`）比 `scp` 更稳；前端文件放 `public/`；然后单独执行 `bash start.sh` 重启（别在同一条命令里带 `qwengirl-watch`/`altr tunnel`/`node server.js` 字样，否则 `pkill` 会杀掉当前会话）。
- 不要用本地 `data/` 覆盖服务器 `data/`（服务器是线上数据）；只传代码文件。

## 常见问题与对策

- **隧道 502**：免费隧道边缘随机丢包（约 5%~10%）。已有兜底：前端 GET 重试 3 次、发消息带 `reqId` 幂等重试、`index.html` 守护刷新、APK `onReceivedHttpError` 自动 reload。不要靠保活请求解决。
- **隧道地址变了**：快速隧道重启时旧隧道还在线会新建一条。只保留一条隧道（`altr tunnel ls`，多余的 `echo y | altr tunnel rm <name>`），重启隧道前等 6 秒（`restart-tunnel.sh` 已处理）；`start.sh` 里隧道已在跑就不动它。
- **静态文件被边缘缓存**：`serveStatic` 用 `Cache-Control: no-store`，`index.html` 里 `app.js`/`style.css` 带 `?v=YYYYMMDD`，改前端后升版本号。
- **视频不显示/加载慢**：用 ffmpeg 压到 720p CRF30（`-vf scale=-2:720 -c:v libx264 -crf 30 -preset veryfast -movflags +faststart -an`），原文件先备份。
- **聊天发送失败**：先看服务器日志；再测模型接口（服务器上 `node -e "fetch(...)"`，curl 会被 Cloudflare 拦 UA）；服务端 `/api/chat` 已 try/catch 返回 502 + 具体错误，`callLLM` 60s 超时。
- **酒馆角色卡导入**：PNG 读 `tEXt`/`iTXt`/`zTXt` 的 `chara`/`ccv3`（优先 V3），JSON 支持 V1/V2/V3；导入时 `stStripHtml` 去 HTML（保留 `<START>`）、`stFillMacros` 替换 `{{char}}`/`{{user}}`；世界书 entries 支持数组/对象、keys 数组/逗号串、position 字符串/数字。
- **访问密码与会话**：`core/authkit.js`——密码用 scrypt 加盐慢哈希存 `config.accessPasswordHash`（旧明文 `config.accessPassword` 启动/登录成功时自动迁移，`save.config()` 只写哈希）；会话是随机 token，服务端 `data/sessions.json` 只存 sha256(token) 与过期时间（30 天），`/api/logout` 撤销当前会话、`/api/logout-all` 撤销全部；改密码/清密码时 `sessions.revokeAll()` 并给当前请求发新会话；登录限速 `createRateLimiter`（同 IP 10 分钟内失败 5 次锁 5 分钟，第 3/4 次递增延迟，返回 429 + Retry-After，记录到 `data/auth-log.json` 和日志）；Cookie 带 `HttpOnly; SameSite=Lax; Max-Age`，HTTPS（`x-forwarded-proto: https` 或 TLS）下加 `Secure`。`save.config()` 是白名单，新增配置字段记得加进去。密码只存在服务器本地配置里，不要提交、不要写进文档。
- **语音链路**：`core/voicekit.js` 编排——主链路 → 备用链路 → 只发文字。线上（Altare 沙箱）主链路是 Edge TTS（`zh-CN-XiaoxiaoNeural`，无需本地引擎），本地电脑默认也是 Edge TTS，GPT-SoVITS 克隆声音只在本地（`../tts-engine`，线上没装，`available()` 直接跳过）；链路：`custom:*` → gpt-sovits → edge → baidu → google；`baidu:*` → baidu → edge → google；`google:*` → google → edge → baidu；edge → edge → baidu → google。每个供应商有超时（edge 20s / baidu·google 10s / gpt-sovits 30s）、重试上限（1 次，gpt-sovits 0 次）、熔断（连续失败 3 次停用 60 秒，冷却后自动重试）；常用语音按 `sha256(voice|rate|pitch|text)` 缓存在 `data/tts-cache/`（最多 200 条 / 50MB，LRU）；日志写 `data/tts-log.json`（最近 100 条，只记供应商/耗时/结果/字数/声音，不记文本内容和密钥）；`/api/tts` 返回 `X-TTS-Provider`/`X-TTS-Cached`，全部失败返回 502 `{textOnly:true}` + `X-TTS-Fallback: text`；`/api/tts/status` 看熔断/缓存/日志；前端 `speak()` 失败回退浏览器朗读，再不行只显示文字并节流提示；语音输入按钮始终可见，权限拒绝/无麦克风/网络失败/不支持时给 toast 提示，文字输入不受影响。
- **衣橱自动换装**：`autoPickOutfit(force)` 按角色当地日期一天换一次（`state.outfitDate`），开关 `config.autoOutfit.enabled`，手动接口 `POST /api/wardrobe/random`；`/api/state`、`scheduleTick`、`doChat`、`loadCharacterData`、启动时都会触发。
- **async 路由抛错会挂起请求**：新路由记得 try/catch 返回 JSON 错误。
- **数据可靠性**：所有 JSON/数据写入走 `storekit.writeFileAtomic`（临时文件 + fsync + rename，上一版留 `.bak`）；读取走 `storekit.readJSONSafe`（损坏/为空时回退 `.bak` 并修好主文件）；启动时和每 6 小时 `storekit.snapshotDir(DATA, { keep: 12 })` 自动备份到 `data/backups/`（只含状态 JSON/角色数据，不含图片视频语音）；`/api/backups*` 可列出/立即备份/校验/恢复，CLI `node core/storekit.js snapshot|list|verify|restore <dataDir>`。
- **安卓 WebView 安全策略（APK v1.13）**：默认只允许 HTTPS（`usesCleartextTraffic="false"` + `network_security_config` 基础配置禁明文，仅 `localhost`/`127.0.0.1`/`10.0.2.2` 允许明文）；App 内「允许本地 HTTP 调试」开关（`prefs allow_http`，默认关）只对这三个本地主机生效，局域网 IP 的 http 不可用（本地调试用 `adb reverse tcp:3456 tcp:3456` + `http://127.0.0.1:3456`，或 HTTPS 隧道）。`MIXED_CONTENT_NEVER_ALLOW`；`setAllowFileAccess/ContentAccess/FileAccessFromFileURLs/UniversalAccessFromFileURLs(false)`；`setJavaScriptCanOpenWindowsAutomatically(false)`、`setSupportMultipleWindows(false)`、`setGeolocationEnabled(false)`、`setSaveFormData(false)`；`shouldOverrideUrlLoading` 用 `UrlPolicy.shouldBlockInWebView`——只在自己服务器域名（保存地址的 host）内加载，外部 http/https/mailto/tel 交系统浏览器，`javascript:/file:/content:/intent:/data:/blob:` 直接拦截；`onPermissionRequest` 只对可信来源授予 `RESOURCE_AUDIO_CAPTURE`（先申请 `RECORD_AUDIO` 运行时权限），`onShowFileChooser` 只在当前页 host 可信时打开选择器，`onGeolocationPermissionsShowPrompt` 拒绝，`onCreateWindow` 拒绝；`WebView.setWebContentsDebuggingEnabled` 仅在 `FLAG_DEBUGGABLE` 时开（release 关）；`allowBackup="false"` + `fullBackupContent`/`dataExtractionRules` 排除 sharedpref/database/file/external；`android:debuggable="false"`。服务器地址首次打开为空 → 弹对话框（`UrlPolicy.normalizeServerUrl` 校验：https 或本地 http，拒绝 userinfo/空格/非法端口/危险协议），连不上 2 次重试后弹同一对话框。UA 带 `ZhixiaApp/1.13`。单测：`cd android && javac -d build/test java/com/qwengirl/zhixia/UrlPolicy.java test/UrlPolicyTest.java && java -cp build/test com.qwengirl.zhixia.UrlPolicyTest`（53 项）。注意：`http://10.0.2.2:3456` 不是安全上下文，`getUserMedia` 语音输入在本地 http 下不可用（用 `127.0.0.1` 或 HTTPS）。
- **安卓语音输入与断网恢复（APK v1.13）**：WebView 不支持 Web Speech API，所以 `MainActivity` 用 `addJavascriptInterface(new VoiceBridge(this), "ZhixiaNative")` 暴露 `ping()`（返回 `zhixia-bridge`）、`version()`、`voiceReady()`、`startVoiceInput()`/`stopVoiceInput()`（`VoiceBridge` 必须是 `public static` 类，私有内部类反射调用会静默失败）；前端加载时先 `ping()` 握手，旧版 App 提示「当前 App 版本过旧，请安装新版 APK」，内部用系统 `SpeechRecognizer`（`zh-CN`、部分结果、`RECORD_AUDIO` 运行时权限、只对可信页面 host 生效；清单需 `<queries><intent><action android:name="android.speech.RecognitionService"/></intent></queries>`，targetSdk 34 包可见性要求）；**`createSpeechRecognizer` 是异步绑定的，立刻 `startListening` 会触发 `ERROR_CLIENT`**，所以创建后延迟 300ms 再开始，`ERROR_CLIENT` 再重试一次，仍失败就退回 `RecognizerIntent.ACTION_RECOGNIZE_SPEECH` 系统语音输入对话框（`startActivityForResult` + `REQ_SPEECH`，结果从 `EXTRA_RESULTS` 取），都失败才报错；`voiceActive` 标记会话是否有效，停止/暂停/结束后忽略迟到回调；错误码带详情回传（`code:原始错误码`，前端 toast 显示「（错误码 N）」）；另有原生录音兜底 `startRecord()`/`stopRecord()`（`AudioRecord` 16k 单声道 PCM16，最长 20s，结束 base64 回传 `window.onNativeRecDone(b64, rate)`，失败 `window.onNativeRecError(msg)`，开始 `window.onNativeRecStart()`）；结果/错误通过 `window.onNativeVoiceResult(text, isFinal)` / `window.onNativeVoiceError(code)` 回传。前端 `app.js` 检测 `window.ZhixiaNative`：**优先走原生桥**（WebView 里即使有 `webkitSpeechRecognition` 也走原生），没有原生桥才用浏览器 `SpeechRecognition`，都没有才提示不支持；原生桥调用后 1.5s 内没收到 `onNativeVoiceStart` 会提示「语音输入没有响应，请直接用文字输入（桥接无响应）」并复位，浏览器识别 2.5s 没 `onstart` 提示「（浏览器识别无响应）」；设置面板「客户端」一栏显示当前 App 版本/语音桥是否正常/系统识别服务是否可用（`#clientInfo`），排查真机问题时先看这一行；错误码映射到 `MIC_ERRORS`（`unavailable`/`busy`/`client`/`server`/`timeout`/`unknown` 等）。设备没有识别服务时 `SpeechRecognizer.isRecognitionAvailable` 为 false → 提示「这台手机没有可用的语音识别服务」。断网恢复：原生侧主框架加载失败且无网络时显示离线覆盖层（「网络已断开 / 恢复后会自动重连」+ 重试按钮），`registerDefaultNetworkCallback` 的 `onAvailable` 自动重连、`onResume` 也会重试；有网络但连不上服务器才弹地址对话框。网页侧 `index.html` 顶部 `#offlineBar` + `offline`/`online` 事件 + SSE `onopen` 隐藏，断网时发送被拦下并提示「网络已断开，恢复后再发送」，恢复后 toast「网络已恢复」并刷新状态/聊天。
- **语音输入兜底（服务端识别 /api/asr，2027-01-01）**：有些手机（无 Google/厂商识别服务的国行 ROM）系统 `SpeechRecognizer` 直接不可用，所以在网页侧加了录音上传识别兜底：`getUserMedia` + `AudioContext`/`ScriptProcessorNode` 录 16k 单声道 16-bit PCM → base64 POST `/api/asr` → `core/asrkit.js` 调 Google speech-api v2（`audio/l16; rate=16000`，返回按行 JSON，取置信度最高 transcript）→ 文字回填输入框。前端降级链：原生桥 → 浏览器 `SpeechRecognition` → 原生录音（APK v1.12 起，`RECORD_BRIDGE`）→ 网页录音；原生报 `unavailable`/`client`/`busy`/`server`/`network`/`language-not-supported`、原生桥 1.5s 无响应、旧版桥、浏览器识别失败/无响应都会自动切到录音识别（提示「改用录音识别：说完再点一次」，再点一次结束并识别，最长 20s 自动结束；录音太短会提示）。WebView 里 `getUserMedia` 走 `MainActivity.onPermissionRequest`（只对可信域名授予 `RESOURCE_AUDIO_CAPTURE`）。`/api/asr` 限制 base64 3MB、PCM < 1600 字节报 400「录音太短」、结果为空返回 `{text:""}`、接口失败 502；日志只记字数与置信度不记文本。设置里「客户端」一行会显示「原生录音可用 / 网页录音可用 / 录音不可用」。断网：原生 `onLost`/`onResume` 无网络时都显示离线覆盖层，`onAvailable` 自动 reload；网页侧 SSE `onerror` 显示红条（连接中断/网络已断开），发送失败若是网络错误会恢复输入框文字并提示「网络已断开，恢复后再发送」，红条显示期间每 4 秒轮询 `/api/state` 自动恢复。本地机器直连不了 Google 时 `/api/asr` 会 502（线上服务器可直连）；可用 `ASR_KEY` 环境变量或 `config.asr.{url,key,lang}` 覆盖。`asrkit.DEFAULT_KEY` 是 Chromium 源码/Chrome 内置、`speech_recognition` 也默认用的公开 speech-api 演示 key（不是私人凭证，Google 随时可能停用）；`tools/check-secrets.js` 对它做了白名单，其它 `AIza…` 仍会被拦。
- **场景 ↔ 动作（状态足迹，2027-01-01）**：`core/scenekit.js` 维护场景动作规则——`ACTIVITY_RULES` 按地点关键词（卧室/客厅/厨房/浴室/阳台/咖啡吧台/卡座/办公室/服装店商场/唱片店/公园/墓园/餐厅/交通）分时段（morning/noon/afternoon/evening/night）给候选动作，`ACTIVITY_BY_CAT` 按场景分类（home/work/out）兜底，`FOREIGN` 列各场景不该出现的动作关键词，`HOME_CHORE` 家务动作只允许出现在 home 类场景；导出 `daypartKey`、`sceneKindOf`、`activityCandidates`、`pickActivity`、`sceneActivityFor(location,{hour,minute,exclude,scenes})`、`activityFitsScene(activity,location,scenes)`。`server.js`：`applyStatus` 在地点变化、未给动作、沿用旧动作（`carriedOver`）、动作与场景不符（`mismatch`）时自动按场景配动作；`POST /api/status/roll` 按当前地点换一个动作（避开当前动作，无地点时用当前活动）；`stateLinesForPrompt()`/`systemPromptLegacy()` 有「此刻状态」时输出「你现在在：X（场景描述）」「你正在：Y」+ 一致性规则 + 「这个场景里你会做的事：…（status.activity 从中选或写同样贴合场景的短句，不超过 15 字）」，有此刻状态时不再叠加日程 `currentActivity`（避免地点和动作打架），有故事支线时不再叠加 `state.now` 地点；`core/promptkit.js` CONTRACT 要求 status 跟着地点换、activity 简短日常 ≤15 字；前端「此刻的她」新增「🎬 换个动作」按钮（`#btnNowRoll` → `/api/status/roll`）并 toast 新动作，切换场景 toast「已切换到 X：动作」。`promptkit.build` 预算收缩改为按优先级从低到高逐块削到 `MIN_KEEP=60` 字底线（不再整块删掉），预算极小才整块舍弃，块清单仍可诊断。测试：`core/regression.js` [22] 场景 ↔ 动作 17 项。
- **亲密模式门槛（2027-01-01）**：`INTIMACY_MIN_AFFECTION = 80`。`POST /api/config` 当 `intimacyMode === true && !config.intimacyMode && state.affection < 80` 直接 400 `{error:'亲密度达到 80 才能开启亲密模式（当前 N）'}`（整请求不生效）；已开启时再保存其它设置不会因低于门槛报错；`/api/import` 里 `config.intimacyMode = !!d.config.intimacyMode && state.affection >= 80` 也不能绕过；`/api/state` 下发 `intimacyMin`。前端打开设置时 `cfgIntimacy.disabled = !st.intimacyMode && affNow < intimacyMin`，`#intimacyHint` 显示「亲密度达到 80 才能开启（当前 X/100）」；保存失败 `alert(j.error)` 不再静默关弹窗。
- **设置菜单手风琴（2027-01-01）**：`app.js` 的 `initSettingsAccordion()` 在启动时把 `#dlgSettings .dlg-grid > .col` 里的每个 `<h3>` 包成 `<section class="set-sec"><h3 class="set-sec-head">…</h3><div class="set-sec-body">…</div></section>`（不删原 DOM，事件处理保留），点标题只展开该节、其余折叠（全局同一时间只有一节 open，默认展开第一节「大模型」）；键盘 Enter/空格可切换；样式在 `style.css` 的 `.set-sec*`（`--card-2`/`--accent-soft` 变量，深浅色通用）。改设置弹窗结构时别改 h3 用法，否则手风琴分组会断。
- **场景发图 + 生图接口可自定义（2027-01-01）**：`core/scenemedia.js` 纯函数——`normalizeConfig`（`sceneMedia: {enabled, chance}`，默认 35%、0~100）、`shouldSend({prevLocation,nextLocation,config,rand,nowMs,lastAt})`（地点真变了 + 开关 + 命中几率 + 冷却 120s）、`canGenerate(config)`（`media.enabled !== false && provider==='openai' && endpoint && model`，mock 占位不算）、`scenePrompt({scene,location,character,outfitLabel})`（优先 `scene.description` 场景描述词，没有就按地点+角色+造型拼）、`mediaPool({gallery,wardrobe,photo})`（相册非回收站 + 衣橱图片/视频 + 形象照）、`pickSource`（生成与相册各一半，只有一种就用那种）、`pickMediaItem`（优先 label/desc 含地点或场景名、避开上一条发过的）、`captionFor`（带地点文案，没地点用无占位模板）。`server.js`：`applyStatus` 在地点变化时调用 `maybeSendSceneMedia(cur.location, nextLocation)`（手动 `/api/status/set`、聊天里模型改地点都触发）；走生成时 `media.enqueue({kind:'image', prompt, deliver:'chat', caption, source:'scene', scene: next})`，`mediakit` 任务多了 `caption/source/scene` 字段，`onUpdate` 用 `job.caption` 当消息文案、`imageSource/videoSource: 'scene'`；走相册/衣橱时直接 `pushMsg('assistant', caption, {image|video, imageId/videoId, imageLabel/videoLabel, imageSource/videoSource:'scene', sceneName})`；`state.lastSceneMediaAt` 记冷却。前端 SSE `media` 失败提示对 `source==='scene'` 不弹窗。生图接口配置在设置「生图 / 视频接口」：`cfgMediaEnabled/cfgMediaProvider(mock|openai)/cfgMediaEndpoint/cfgMediaKey/cfgMediaModel/cfgMediaVideoModel`，保存到 `config.media`（`/api/state` 的 `media` 多了 `endpoint/timeoutMs`）；`sceneMedia` 在「场景发图」：`cfgScenePhoto`、`cfgScenePhotoChance`。**Key 保存规则**：`/api/config` 里 `api.key` / `media.key` 为空或未传时保留旧值，`clearKey: true` 才清除（设置里各有「清除 Key」按钮）；旧前端传 `key:''` 也不会再清掉 Key。
- **媒体生成（生图/生视频）**：独立模块 `core/mediakit.js`（任务队列持久化在 `data/media-jobs.json`，结果文件 `data/media-<id>.<ext>`，供应商 `mock` 占位 / `openai` 兼容接口）；server.js 只做路由 `/api/media/generate|jobs|job/:id|cancel|retry|clear` 和把完成结果推成聊天消息（`image`/`video` 字段）；配置在 `config.media`（provider/endpoint/key/model/videoModel/timeoutMs）。

## Windows / Git Bash 注意

- 没有 `rg`/`python`/`unzip`/`strings`；用 `grep`、`node`、JDK `jar`。
- `pkill -f "模式"` 的模式若出现在当前命令行会自杀 → 把启停逻辑写进服务器脚本再执行。
- Windows curl 的 `/tmp`、`~` 路径不可靠 → 用相对路径或 `cygpath -w`。
- `.js` 关联 WScript，不能双击 `server.js`，用 `启动.bat`。
- PowerShell 的 `$_` 在 bash 单引号里才安全。

## 更新 GitHub

- 仓库：`https://github.com/mengqiai-pixel/qwengirl`（公开，MIT）。
- 仓库内容：`app/` 代码 + `android/` 源码 + `docs/` + `.agents/skills/` + README/LICENSE/.gitignore；不含 `data/`、keystore、APK。
- 流程：把改动同步到仓库副本 → `git add -A && git commit -m "..." && git push`。
- 提交前检查：`node tools/check-secrets.js`（工作区）或 `node tools/check-secrets.js --history`（含 git 历史）；本地已装 pre-commit 钩子（`sh tools/install-hooks.sh` 可重装），发现服务器地址、隧道地址、本机路径、密钥、密码字面量会拦截提交。2027-01-01 补充规则：`Google API Key`（`AIza…` 39 位）、`硬编码 Key/Token 字面量`（`XXX_KEY = '…≥20位'`）；明确公开的常量放在 `PUBLIC_VALUES` 白名单（Chromium 公开 speech-api 演示 key、Edge TTS 公开 Trusted Client Token），其它同类值仍会被拦。`.gitignore` 已排除 `app/data/`、`*.keystore`、`*.apk`、`.env`、`*.bak`、`*.tmp-*`、`进度记录.md` 等。

## 验证清单

- `node -c server.js`、`node -c public/app.js`、`npm test` 通过。
- 副本上冒烟/CDP 无 JS 报错。
- 服务器 `status.sh` 正常、公网页面 200、登录流程正常。
- 线上数据未被测试污染（测试消息/角色已删）。
- 进度记录已更新。
