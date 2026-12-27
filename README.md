# 林知夏 · 夏夏

一个跑在自己电脑上的 AI 女友小程序：Node 服务 + 网页界面 + Android WebView APK。
支持多角色、长期记忆、好感度、主动消息、语音朗读、衣橱形象照、表情包、日记、角色书（世界书）、酒馆角色卡导入导出，以及远程访问。

## 功能

- **多角色**：每个角色有独立的人设、性格、场景、说话风格、对话示例、开场白、日程、衣橱、聊天记录、记忆、日记、状态。
- **酒馆角色卡**：支持导入 SillyTavern 导出的 PNG（`chara` / `ccv3` 内嵌数据）和 JSON（V1 / V2 / V3）角色卡，自动带出人设、开场白、对话示例、角色书；也能导出 PNG / JSON 角色卡。
- **角色书（世界书）**：关键词命中才注入的设定条目，支持常驻、次要关键词、优先级、顺序、扫描深度、前后位置，兼容酒馆 World Info 格式导入导出。
- **角色卡（说话方式）**：把「她怎么说话」拆成自称、称呼、口头禅、小动作、底线等可执行字段。
- **记忆**：对话自动抽取事实，分核心 / 重要 / 日常三级；每 12 轮重要事实自动进入「她记着的事」；支持 RAG 检索。
- **好感度**：聊天、礼物、互动都会影响好感度；支持每轮自动加好感（步长、每日上限可配）。
- **主动消息**：早安 / 晚安 / 沉默提醒，按角色日程显示「她此刻在做什么」。
- **语音**：Edge 神经语音朗读（免费），支持自定义克隆声音（GPT-SoVITS，可选）。
- **形象照与衣橱**：上传图片或视频作为形象照 / 造型，支持拖拽排序、编辑描述、删除；图片形象照带缓慢缩放平移动效。
- **表情包**：内置 emoji 表情，可单独发送，也可以和文字一起发。
- **聊天操作**：重新生成、编辑、删除、导出 TXT、清空聊天记录。
- **访问密码**：远程访问时打开网页先输密码，接口带 Cookie 鉴权。
- **安卓 APK**：WebView 封装，支持在 App 内修改服务器地址、上传文件、录音权限。

## 目录结构

```
app/                 Node 服务 + 网页前端
  server.js          主服务（HTTP 接口、聊天、记忆、好感、角色卡、TTS 等）
  edge-token.js      Edge TTS 鉴权
  core/              增强层：提示词组装、记忆、世界书、角色卡、输出契约、诊断、自测
  public/            网页界面（index.html / app.js / style.css / console.html / 图片 / 表情）
  data/              运行时数据（角色、聊天、记忆、配置、声音等，不入库）
android/             Android WebView 工程（手动构建脚本，不依赖 Gradle）
```

## 快速开始

需要 Node.js 18+（推荐 22）。

```bash
cd app
node server.js
```

打开 <http://127.0.0.1:3456>，在「设置 → 模型接口」里填一个 OpenAI 兼容的接口地址、模型名和 API Key（例如 [Inferway](https://inferway.ai/) 的 `https://api.inferway.ai/v1`，模型 `qwen/qwen4-35b-a3b-uncensored`）。

Windows 上也可以双击 `app/启动.bat` 启动（不要直接双击 `server.js`）。

环境变量：`PORT`（默认 3456）、`HOST`（默认 0.0.0.0）。

## 数据目录

所有数据都在 `app/data/` 下（已加入 `.gitignore`，不会上传）：

- `config.json`：模型接口、TTS、好感度、访问密码等配置
- `characters.json`：角色列表与当前角色
- `characters/<id>/`：`character.json`（人设）、`look.json`（形象照与衣橱）、`chat.json`、`memory.json`、`state.json`、`diary.json`、`card.json`、`worldbook.json`、`mem/`（记忆库）
- `voices/`：自定义声音
- `stickers.json`、`images/` 等

## 远程访问

- 设置 → 存档 → 访问密码：设置后打开网页需要先输入密码，接口用 HMAC Cookie 鉴权。
- 公网访问可以用隧道（如 Altare Tunnel、Cloudflare Tunnel）把本机 3456 端口映射出去；安卓 App 里可以随时修改服务器地址。

## 安卓 APK

`android/build.sh` 用 `aapt2 → javac → d8 → zipalign → apksigner` 手动构建，需要 Android SDK build-tools 34 和 JDK 17（路径在脚本顶部配置）。签名用的 keystore 不入库，首次构建会自动生成。

## 自测

```bash
cd app
node core/selftest.js
```

## 文档与技能

- [项目经验总结](docs/项目经验总结.md)：架构、关键决策、踩过的坑与解决办法、验证清单。
- [qwengirl-dev skill](.agents/skills/qwengirl-dev/SKILL.md)：可复用的开发/调试/部署流程（Capy、Claude Code 等支持  的代理可直接使用）。

## 说明

- 本项目只负责界面、记忆、提示词和本地服务，模型能力由你配置的 OpenAI 兼容接口提供。
- 请遵守你所在地区的法律法规，合理使用。
