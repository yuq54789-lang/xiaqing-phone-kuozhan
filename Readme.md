# 夏青Phone 国内直链全家桶 & MCP 联网套件

一套为 **夏青Phone** 打造的国内社交链接直读、分享卡片预览、AI 联网搜索与 Termux 本地解析套件。

## 📦 仓库文件一览（请勿混装）

| 文件名 | 类型 | 放到哪里 | 核心作用 |
| :--- | :--- | :--- | :--- |
| `xq-cn-link-reader-v1.5.9.js` | 夏青Phone 扩展 | **扩展中心 → 导入** | 小红书 / 抖音 / B站 / 公众号 / X 链接直读（含配图、视频抽帧与热评）、7 平台分享卡片与悬浮窗预览、插话漏读补救与失败链接防重复弹窗 |
| `xq-mcp-connector-v1.3.3.js` | 夏青Phone 扩展 | **扩展中心 → 导入** | 连接本地与远程 Streamable HTTP / SSE MCP 服务器，支持日常聊天按需主动分享、AI 搜完自动顺手看图再分享（0 额外次数）、跨轮记忆与防漏代码兜底 |
| `xhs-server-v2.6.0.js` | Termux 本地服务端 | **Termux 运行（勿导扩展中心）** | 手机本机 `127.0.0.1:8787` 解析服务 + 本地 B站 MCP + 万能远程 MCP 跨域中转（`/mcp-proxy`） |

> **提示**：通过 GitHub 链接导入扩展时，请点进单个扩展 `.js` 文件后点击 **`Raw`** 复制原始直链，分别导入上面前 2 个扩展；`xhs-server-v2.6.0.js` 不是前端扩展，只需放到 Termux 中运行。

---

## ✨ 主要功能

### 1. 国内链接全家桶直读（`xq-cn-link-reader-v1.5.9.js`）
- **5 平台链接直读（1 次 AI 请求）**：发小红书、抖音、B站、微信公众号（走本地 Termux）及 **X / Twitter**（免开 Termux，需梯子）链接给 AI，自动抓正文、Base64 压缩配图/视频抽帧与热门评论区。
- **单轮多链 & 插话补救**：单轮支持最多连发 10 条链接依次解析（总图安全封顶 12 张防卡顿）；AI 回复中途插发的漏读链接，下一轮自动按自定义回看条数（`关闭 / 4 / 8 / 12 / 20 条`）补读，解析失败的链接自动标记跳过，不再反复弹窗提示。
- **7 平台分享卡片 + 内置悬浮窗**：支持小红书、抖音、B站、公众号、微博、X、Instagram 卡片渲染；用户自己发出的链接卡片采用「纯被动刷新」零抢跑机制，不干扰多链解析。

### 2. MCP 连接（`xq-mcp-connector-v1.3.3.js`）
- **日常聊天按需主动分享 + 搜完自动看图（0 额外次数）**：允许 AI 在日常聊天中自然触发搜索并分享真实链接；搜到小红书、抖音、B站、公众号或 X 链接时，后台自动顺手拉取最多 3 张 Base64 配图、正文与前 5 条热评塞入当前回复，防止 AI 看标题脑补。
- **省次与稳定**：支持 `搜 关键词` / `/s 关键词` 省次前缀搜索、可调单轮最大搜索轮数（`1 / 2 / 3 轮`）、跨轮搜索记忆，以及拦截 `<mcp_call>` 和 Gemini 原生 `Malformed function call: call:...` 漏代码兜底。

### 3. Termux 本地服务端（`xhs-server-v2.6.0.js`）
- **本地解析**：支持小红书、抖音、B站（WBI 签名高赞热评 + 置顶 + 楼中楼）、微信公众号。
- **本地 B站 MCP**：提供 `search_bilibili_videos` 与 `get_bilibili_hot`，返回真实可播 BV 链接。
- **万能 MCP 跨域中转**：内置 `/mcp-proxy?url=<远程MCP地址>`，彻底绕过手机浏览器直连远程 MCP 时的 `Failed to fetch`（CORS）拦截。
- **本机小号 Cookie（可选）**：仅保存在手机本机 `~/xhs-cookies.json`，不上传云端；留空也能正常使用。

---

## 🚀 快速部署指南

### 第一步：启动或更新 Termux 服务端
1. 在 Termux 中确保已安装 Node.js（`pkg install nodejs`），并授予存储权限（`termux-setup-storage`）。
2. 将 `xhs-server-v2.6.0.js` 下载到手机「下载」目录。
3. 在 Termux 中运行以下一键更新命令（会自动选取下载目录里最新的 `xhs-server` 文件覆盖 `~/xhs-server.mjs`）：

```bash
node -e 'const fs=require("fs"),p=require("path"),d=p.join(process.env.HOME,"storage/downloads");const f=fs.readdirSync(d).filter(n=>/xhs.*server.*\.js$/i.test(n)).map(n=>({n,t:fs.statSync(p.join(d,n)).mtimeMs})).sort((a,b)=>b.t-a.t)[0];if(!f){console.log("没找到下载文件");process.exit(1)}fs.copyFileSync(p.join(d,f.n),p.join(process.env.HOME,"xhs-server.mjs"));console.log("已更新为：",f.n)' && node ~/xhs-server.mjs
```

> 建议在 `~/.bashrc` 中添加快捷命令：`alias xhs='node ~/xhs-server.mjs'`，以后直接输入 `xhs` 即可启动。

### 第二步：在夏青Phone 中导入 2 个扩展
打开夏青Phone → **扩展中心** → 顶部 **「＋ 导入」** → 分别导入：
1. `xq-cn-link-reader-v1.5.9.js`
2. `xq-mcp-connector-v1.3.3.js`

进入 **国内链接全家桶** 设置页，确认服务地址为 `http://127.0.0.1:8787` 并点「保存并测试连通」。

### 第三步：配置 MCP 搜索源（按需选 1～2 个即可）
进入 **MCP 连接** → **「＋ 添加服务器」**（建议关闭「链接自动预解析」以避免与本地直读重复）：

- **本地 B站真实视频搜索**（需开 Termux）
  - 地址：`http://127.0.0.1:8787/mcp`
  - 请求头：留空
- **Exa 深度搜索**（免开 Termux，支持浏览器直连）
  - 地址：`https://mcp.exa.ai/mcp`
  - 请求头：留空
- **Tavily 通用 / 海外搜索**（走本地中转，绕过跨域）
  - 地址：`http://127.0.0.1:8787/mcp-proxy?url=https://mcp.tavily.com/mcp/`
  - 请求头：免注册试用填 `X-Tavily-Access-Mode: keyless`；或填官网免费 Key `Authorization: Bearer 你的Key`
- **博查中文搜索**（走本地中转，适合搜小红书 / 抖音 / 微博）
  - 地址：`http://127.0.0.1:8787/mcp-proxy?url=https://mcp.bochaai.com/mcp`
  - 请求头：`Authorization: Bearer 你的Key`

---

## 📖 世界书推荐规则（防编造假链 & 主动分享）

```text
【主动分享真实视频与帖子规则】
1. 主动分享时机：平时聊到具体兴趣话题（如小动物、美食、搞笑日常、音乐、绘画、热门梗），或用户说无聊、想看点好玩的时候，可以偶尔主动调用已连接的搜索工具，找 1 条真实的视频或帖子分享给用户，并附上自然的角色口吻吐槽或安利。
2. 控制频率：不要每轮都发链接，普通日常闲聊正常回复即可；话题对口或间隔几轮再主动分享 1 条。
3. 严禁编造：每次分享链接前必须先调用工具获取真实结果，严禁凭空编造网址、BV号或帖子ID；没搜到合适单条内容时直接自然聊天，不要硬凑链接。
4. 链接格式与分工：直接贴出完整的 https:// 原始链接（不要用文字隐藏网址），优先选单条具体视频/笔记/推文链接。找 B站视频优先用 B站搜索工具，国内帖子优先用博查，海外内容优先用 Tavily。
```

---

## ❓ 常见问题

- **连接远程 MCP 提示 `Failed to fetch`？**
  多数是因为目标服务器未放行浏览器跨域（CORS）。把远程地址前面拼上 `http://127.0.0.1:8787/mcp-proxy?url=` 并保持 Termux 运行即可解决。
- **关闭 Termux 后还能用哪些功能？**
  直连的 **Exa 搜索** 和 **X（Twitter）推文直读/卡片预览** 无需 Termux（需开梯子）；小红书、抖音、B站、公众号直读以及走 `127.0.0.1:8787` 中转的 MCP 需要开启 Termux。
- **小号 Cookie 必须填吗？**
  非必填，全部留空即可使用。仅在 B站热评受限或小红书频繁弹出登录验证时，按需填入小号 Cookie 即可。
