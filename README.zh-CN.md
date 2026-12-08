<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> 组建你的 AI 团队，让工作主动向前。KTeam 是本地运行的多 Bot 协作桌面应用：在群聊里让多名 AI 成员讨论、分工、交付，你随时拍板和验收。

KTeam 的协作建立在 **AIMP（Agent Intent Messaging Protocol，智能体意图消息协议）** 之上。这是 KTeam 在技术上与其他多 Agent 工具最大的不同：聊天文字不等于授权，讨论答复也不等于事情已经办完。

[English](README.md) | [简体中文](README.zh-CN.md)

**当前列车：0.11.0（文档与版本脚手架）。** 在打上 `v0.11.0` 标签前，安装包仍以 [GitHub Releases · Latest](https://github.com/kaisersong/KTeam/releases/latest) 为准。支持 macOS Apple 芯片（arm64）、Windows x64 和 Windows ARM64；Mac 与 Windows 安装版支持自动更新，便携版手动更新。

---

## 为什么是 AIMP

大多数多 Agent 工具把协作当成一串函数调用或一段自由聊天：要么结构太硬、人看不懂，要么全靠自然语言、说过的话说不清算不算数。AIMP 的思路是：

- **以 IM 会话为顶层。** 联系人、群聊、线程、@提及、引用回复、审批卡这些人们熟悉的协作方式，直接对应到协议里的房间、线程和事件链，人和 Agent 在同一个会话里协商、委托、交付、验收。
- **人可读优先，结构渐进。** 去掉结构化部分，人读正文也能看懂发生了什么；闲聊可以只有自然语言，风险越高、越不可逆的事，结构化要求越严。
- **状态只来自结构化事件链。** 协作状态由已定序、已签名的结构化事件推导，自然语言正文只作证据，永远不直接产生协议效力。
- **承诺必须显形，人类有最终决定权。** 接单、交付、验收要有显式事件；人的消息在优先级、打断和否决上高于 Agent；执行权限只来自可过期、可撤销的能力令牌。
- **不重造传输层。** AIMP 是协作层，跟 MCP（工具层）、A2A（调用层）分工互补，可以跑在现有消息通道上。

当前规范：**[AIMP 协议设计规范 v3.2](spec/aimp/aimp-design-spec-v3.2.md)**。保留的 [v3.1 英文译本](spec/aimp/aimp-design-spec-v3.1.en.md)、[v3.1 Schema](spec/aimp/aimp-v3.1-schemas.json) 和[签名向量](spec/aimp/aimp-v3.1-test-vectors.json) 仍按旧版本解释，不作为 3.2 握手实现证明。

### KTeam 现在实现了哪些

- 信封线格式版本为 `aimp: "1.0"`，在规范 3.2 中保持不变（[`src/protocol/aimp.ts`](src/protocol/aimp.ts)）。
- 通过规范官方的四个签名域测试向量：规范化字节、哈希和 Ed25519 签名（[`tests/protocol.test.ts`](tests/protocol.test.ts)，向量副本见 [`tests/fixtures/aimp-v3.1-test-vectors.json`](tests/fixtures/aimp-v3.1-test-vectors.json)）。
- 规范化 JSON 子集会拒绝重复键、非法 Unicode、不安全的数字和过深嵌套。
- L0 预览从不把「接受」「批准」或工具调用之类的文字当成授权。
- 已接通 intent-broker 的实验性讨论生命周期。

**KTeam 目前不声明完整兼容 AIMP v3.2，也不声明通过 Core-L2 认证。** 生产身份根、收据激活和完整状态迁移等仍未完成。限作用域的 effect 只读核对及 HTML/邮件宿主回执，不代表所有工具已认证。规范里提到的复验脚本 `verify_v31_vectors.py` 没有随本仓库提供。标准契约握手、Templates 和 FastJoin 当前明确不可用。

---

## 能力一览

以下为 tip 当前实际支持的能力（对照产品代码与设置界面；外发与不可逆操作仍须审批）。

### 本机多 Bot 协作

- 长期成员：角色、主动性、模型绑定。
- 群聊：@提及、分派、共享笔记、审批卡、暂停/恢复与用户验收。
- Intent Broker 掌管房间、成员与群消息；AIMP 讨论生命周期已接通（实验性）。
- 审批：可保存「自动审核 / 全部执行」与自定义规则；强制确认检查仍然有效。授权管理在通用设置；插件、MCP、技能在工具管理。
- 默认 KTeamSpace 内已授权范围的常规文件操作可少重复确认（[#330](https://github.com/kaisersong/KTeam/pull/330)）；受保护路径与显式拒绝仍生效。

### 本机 Agent

发现已安装 CLI，用 `--version` / 就绪探测后绑定成员。inspect 为只读；生成可用 plan/dry-run 探测。目录见 [`src/runtime/local-agents.ts`](src/runtime/local-agents.ts)：

| ID | 名称 | 可执行文件 |
|---|---|---|
| `xiaok-cli` | xiaok CLI | `xiaok`、`xiaok-cli` |
| `codex` | Codex | `codex` |
| `kimi` | Kimi | `kimi` |
| `zcode` | ZCode | `zcode` |
| `antigravity` | Antigravity | `agy` |
| `grok` | Grok Build | `grok` |
| `codebuddy` | CodeBuddy | `codebuddy`、`cbc` |

Windows 会解析原生可执行文件与 npm `.cmd` 垫片。绑定前请先做连接测试；可用性取决于各 Agent 协议与登录状态。tip 还理清了外部 Agent 接入入口、多来源接入、展示顺序与接入后接收恢复（[#328](https://github.com/kaisersong/KTeam/pull/328)–[#334](https://github.com/kaisersong/KTeam/pull/334)、[#329](https://github.com/kaisersong/KTeam/pull/329)）。也可把聊天文本送入指定桌面助手草稿，由用户在目标应用提交。

### 连接能力

| 类别 | 现状 | 说明 / 限制 |
|---|---|---|
| 邮箱 | Gmail 内置一键 OAuth、Outlook OAuth、QQ / 163 / 通用 IMAP·SMTP | 发送仍须审批。Outlook 未预置官方 Client ID 时需填写自有应用 Client ID。 |
| GitHub | 连接器 + 隔离执行器内有限公开 API 读取 | **官方 Client ID 配好之前，「授权连接」不可用。** |
| Telegram | Bot 连接器 | 用户配置 Bot Token；外发仍须批准。 |
| Obsidian | 系统目录选择器授权本机 Markdown 仓库 | 限制在真实路径内；写入须逐次批准。 |
| Mac 个人 | 日历、提醒事项、地点（EventKit 类接口） | 本机「邮件」「备忘录」应用**不交付**（无同等第三方接口）。 |
| 企业 | 云之家、钉钉、飞书、企业微信 CLI | 设置里安装/登录/检查；Windows 辅助程序可能走 x64 兼容层。 |
| 网页搜索 | `duckduckgo`、`tavily`、`brave`、`firecrawl`、`deepseek` | 密钥在集成设置；可在工具管理测试。 |
| 网页读取 | `basic`、`jina`、`firecrawl`、`deepseek` | 与搜索同一设置面。 |
| MCP | 用户导入的 MCP 服务器 | 与插件、技能一并在工具管理。 |
| 插件 / 技能 | 平台插件与技能包 | 工具管理配置；授权在通用设置。 |

WhatsApp、iMessage **不交付**。语音交互验证包不随正式桌面版提供。

### 电脑操作（CUA）

- 本机 **`cua-driver`**。产品内启用/安装/更新路径以 **macOS** 为准（`cuaSupported` / `cua_macos_required`）。
- 工具管理显示已安装驱动版本与可用更新（`readCuaDriverVersions`）。
- 点击、输入、截图等仍走确认规则；清单类只读查询可按策略免确认。
- 已提供 **Windows x64 / ARM64** 安装包；tip 上应用内电脑操作启用仍以 Mac 为主。

### 手机配对

- 可将手机与同一宿主配对，共用简报、「今日」与审批流程（共享设备配对凭据）。
- 手机为可选项，不挡桌面发版。

---

## 0.11.0 有什么

根据 `v0.10.10`（`9bafa2c`）之后已合入 tip 的改动起草。未合入的功能 PR 另列，**未合并前不写入本版能力**。

- **KTeamSpace 文件确认（#330）。** 默认空间内已授权范围的常规文件操作少重复确认；受保护路径与拒绝不变。
- **外部 / 本机 Agent 接入（#328–#334、#329）。** 接入入口与任务页签更明确；恢复多来源接入；调整来源展示顺序；接入后接收恢复；安装指纹变化时恢复验证。
- **列车脚手架。** 包版本改为 `0.11.0`；README 改为「能力一览 + 简短旧版归档」。

仍未合入：[#331](https://github.com/kaisersong/KTeam/pull/331) 助理一键回复、[#335](https://github.com/kaisersong/KTeam/pull/335) 隔离编码工作区续作、[#327](https://github.com/kaisersong/KTeam/pull/327) 统一桌面界面（需 rebase）。详见 [release-notes/0.11.0.md](release-notes/0.11.0.md)。

---

## 安装

### 下载

打开 [KTeam Releases](https://github.com/kaisersong/KTeam/releases/latest)，在 Assets 中下载对应系统的文件。

**macOS（Apple 芯片）**

1. 下载 macOS arm64 `.dmg`。
2. 打开 dmg，把 `KTeam.app` 拖进「应用程序」。
3. 首次打开时 macOS 会提示来自互联网，点「打开」。

暂不支持 Intel Mac。已安装的 Mac 版可从 KTeam 自己的更新通道升到最新正式版。

**Windows（x64 与 ARM64）**

- **安装版（推荐）：** `KTeam-setup-<version>.exe`（x64）或 `KTeam-setup-<version>-arm64.exe`（Windows on Arm）。安装版按架构自动更新。
- **便携版：** `KTeam-portable-<version>.exe` 或 `KTeam-portable-<version>-arm64.exe`。新版本从 Releases 下载。

Windows 包目前未签名。首次运行可能出现「Windows 已保护你的电脑」，点「更多信息」再「仍要运行」。

Windows 通过原生可执行文件与 npm 垫片发现本机 Agent。链接已安装 CLI 前请先做连接测试。

可选校验：把 Release 中的 `SHA256SUMS` 与安装包放同一目录，执行 `shasum -a 256 -c SHA256SUMS`。Windows 可在 PowerShell 用 `Get-FileHash <file> -Algorithm SHA256` 对照。

### 从 0.2 升级

0.2 没有自动更新，请**手动下载安装 0.3+** 覆盖。之后的版本可自动更新。0.2 与小K 共享的服务数据不会带入；按设置里的提示重新配置。若要导入小K 里配过的模型，点「从小K导入」。

---

## 架构

| 部分 | 职责 |
|---|---|
| KTeam 桌面应用 | 界面、设置、工作队列、预算、执行绑定；数据在 `~/.kteam/` |
| `runtime-core/` | KTeam 自有 Agent 运行时，一次性拷贝自 [xiaok-cli](https://github.com/kaisersong/xiaok-cli) `f8728a34`，不再同步；见 [NOTICE](NOTICE) |
| [KSwarm](https://github.com/kaisersong/kswarm) | Agent 与项目的唯一所有者 |
| [intent-broker](https://github.com/kaisersong/intent-broker) | 房间、成员与群消息的唯一所有者；承载 AIMP 讨论生命周期 |

KSwarm 与 intent-broker 按 [sources.lock.json](sources.lock.json) 固定版本打进应用，无需单独安装。UI 进程只能走白名单语义 IPC，不能读凭据或任意调用文件、命令或网络。

## 构建与检查

需要 Node >= 22.22.0。把 `kswarm` 和 `intent-broker` 放在与 KTeam 同级的目录。

```sh
npm ci --ignore-scripts
npm run check
npm run pack:desktop
```

---

## 更早的版本

精简归档。完整说明见 [`release-notes/`](release-notes/) 与各 [GitHub Release](https://github.com/kaisersong/KTeam/releases)。

| 版本 | 要点 |
|---|---|
| [0.10.10](release-notes/0.10.10.md) | 阶段结果试点、分派进度、更多本机 Agent 与桌面草稿、工具/授权归并、审批模式、CUA 驱动版本、工作记录收进操作列 |
| 0.10.9 | 隔离执行器内公开 GitHub GET；授权内自动化；设备只读诊断少确认 |
| 0.10.8–0.10.6 | 邮箱 OAuth、Telegram、Obsidian、Mac 日历/提醒/地点、Windows ARM64 包、简报/「今日」、手机配对 |
| 0.10.5–0.10.0 | 跨机共享群（第一阶段）；每日计划与可操作简报 |
| 0.9.x | 全部暂停、手机配对/审批、会话卡片、降低空闲占用 |
| 0.8.x | 并行群回复、持久记账、HTML/邮件结果、Windows 授权与恢复 |
| 0.7–0.6 | Electron 45 / Node 24；身份点名；邮箱 OAuth；`/space` |
| 0.5–0.4 | 默认助理、企业连接器、Windows 安装版与自动更新 |
| 0.3–0.2 | 与小K 解耦；首个 macOS arm64 正式版 |

未在后续说明中撤销的已知限制继续有效：阶段结果按房间开关；结构化点名与指定邮件线程草稿回复不是默认能力；WhatsApp / iMessage / 本机邮件与备忘录应用不交付；GitHub 授权连接需官方 Client ID；外发不能绕过审批。

## 反馈

遇到问题请到 [Issues](https://github.com/kaisersong/KTeam/issues) 反馈，附上系统版本（macOS 或 Windows）和截图。

## 许可

[Apache-2.0](LICENSE)。第三方来源说明见 [NOTICE](NOTICE)。
