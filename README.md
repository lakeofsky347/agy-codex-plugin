# Codex Delegate

让 Antigravity 使用本机已登录 ChatGPT 的 Codex CLI。随插件提供的启动器能把账号可见的模型载入 Antigravity 自己的模型菜单，供会话和原生 Swarm worker 选择。平时从 Dock 打开的 Google 账号会话也可以通过插件的 MCP 工具委派任务。

## 在模型菜单中选择 Codex

安装后，在 Antigravity 新会话中输入 **`/codex-models`**，或点击 Codex Delegate 插件详情页的同名提示。它会列出实际找到的 Codex CLI、模型 ID 和此安装位置的启动器路径。若查询只得到旧缓存，回复会标明原因。

每次打开启动器，插件都会通过 `codex app-server` 的 `account/read` 和分页的 `model/list` 读取当前账号的可见模型，并把实时清单交给 Antigravity 网关。登录失效或模型查询失败时，启动器会显示原因。[Codex App Server](https://developers.openai.com/codex/app-server/) · [Google 网关配置](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/connect-enterprise-gateway)

**macOS 桌面**。复制 `/codex-models` 返回的 `Antigravity-Codex.command` 路径。等当前任务结束，用 ⌘Q 完全退出 Antigravity，在 Finder 按 ⇧⌘G 粘贴路径并打开。保持启动器的终端窗口打开，在对话输入框下方打开模型菜单。窗口使用原来的 Antigravity 配置和项目。从 Dock 正常重开即可回到常用的 Google 模型目录。

**CLI**。在项目目录执行 `/codex-models` 给出的启动命令。默认安装路径的例子如下，第一条显示 Antigravity 实际识别的模型，第二条使用目录里的一个 ID 启动对话。

```bash
node ~/.gemini/config/plugins/codex-delegate/dist/agy-codex.mjs models
node ~/.gemini/config/plugins/codex-delegate/dist/agy-codex.mjs --model gpt-6.2-sol
```

在网关会话中可直接提出这样的要求，把示例 ID 换成菜单里实际出现的型号。

```text
/swarm 让 gpt-6.2-astra 担任 verifier，读取项目的测试说明，把验收命令发给 @coordinator。协调员收到消息后汇总。
```

原生分派会在 Swarm 成员表里显示该 worker 的模型。Codex 返回工具请求，由 Antigravity 执行读写、权限确认和消息板操作。启动器使用随机回环端口和一次性网关密钥，Codex 自己管理 ChatGPT 登录凭据。设置 `CODEX_DELEGATE_TRACE=1` 可在启动器终端查看实际请求的模型 ID、调用的工具名和完成状态。

**目录范围**。Google 的网关配置作用于整个客户端进程，此启动器提供该进程的 Codex 模型目录。Google 公开的插件扩展点未提供向个人账号的 Gemini / Claude 菜单动态追加模型的接口。原生 Swarm 可以指定菜单里已有的模型。名为 Orchestrator 的 Google 模型使用 Google 定义的规划和执行组合。[插件扩展点](https://antigravity.google/docs/build-plugins/) · [Swarm 的模型选择](https://antigravity.google/docs/swarm) · [Google 的 Orchestrator 模型](https://antigravity.google/docs/models)

## 在 Google 账号会话中通过 MCP 委派

- **Swarm 混合编队管理（Builder + Verifier）**：
  - **模型目录与限流查询（`codex_models` 或 `codex_swarm` 的 `models` 操作）**：通过 `codex app-server` 读取当前 ChatGPT 登录态下可用的 Codex 模型列表（及 `low`～`ultra` 推理档位）和窗口配额状态；严格剥离 `OPENAI_API_KEY` / `CODEX_API_KEY`，仅使用本地 ChatGPT 订阅态。
  - **可写构建节点与 Git Worktree 隔离**。构建节点须先在花名册绑定 `sandbox: "workspace-write"`，并使用 `swarm{action:"add", workspace:"share"}` 分配独立工作副本。绑定时省略 `workspace`，首次调用会固定实际目录。后续轮次沿用该目录，单轮可传 `sandbox: "read-only"` 临时降为只读。
  - **Git 写入范围**。Codex 在分配的工作副本里改文件、运行测试并提交到该副本的分支。链接式工作树的专用 Git 目录与公共 Git 元数据目录都会通过 `--add-dir` 加入写入范围，供 Git 写入索引、对象和引用。按分配的分支和文件范围提交可保留主工作区及父分支的独立性。提交依赖本机 Git 作者身份及仓库 hooks。
  - **Swarm 消息板协作**。Swarm worker 收到 `@name` 消息后，直接调用预加载的 `mcp_codex-delegate_worker_codex_swarm_turn`，把任务内容放在 `prompt` 中。Antigravity 管理后台任务的 `toolSummary`，Codex 完成后由 worker 在消息板汇报结果。
  - **动态换模、上下文分叉与持久化**。用 `codex_swarm` 的 `configure` 指定下一轮的模型和推理档位，用 `fork_from` 从已有 Codex 会话分叉。花名册与累计用量保存在 `${PLUGIN_DATA}/swarms/<swarm_id>.json`。并发限制、运行状态和取消由执行任务的 MCP 进程管理，同一编队的运行中任务应在发起任务的 Antigravity 客户端管理。
- **零轮询后台唤醒与只读二审**：
  - 保留独立的 `codex-auditor` 子智能体与 `codex_consult` / `codex_review` 只读工具，统一采用 `background: "always"` 与 `timeoutSeconds: 660` 响应式唤醒，支持 `output_schema`、`AbortSignal` 进程组取消联动、`stderr` 故障透传与 `${PLUGIN_DATA}/history.jsonl` 审计日志。

## 安装与更新

需要 Antigravity App 或 CLI（`agy`）、本机 Node.js 22+，以及已用 ChatGPT 登录的 Codex CLI。网关使用 Codex 实验性的动态工具协议，已在 Codex CLI 0.171.0 上验证。可以从 GitHub 安装已发布的构建。

```bash
codex login status
agy plugin install https://github.com/lakeofsky347/agy-codex-plugin
```

也可以从 [GitHub Releases](https://github.com/lakeofsky347/agy-codex-plugin/releases) 下载版本 ZIP，解压后直接安装。运行文件已随包提供。

```bash
unzip codex-delegate-0.4.0.zip -d codex-delegate-0.4.0
agy plugin install ./codex-delegate-0.4.0
```

从本地源码构建后安装，可在仓库根目录运行以下命令。

```bash
codex login status
npm ci && npm run build
agy plugin validate --strict .
agy plugin install .
```

更新后，在 Antigravity 中开启新会话。若现有 App 进程仍加载旧版 MCP 工具声明，在插件面板关闭再开启 Codex Delegate，确认版本后重试。

## 使用方式

### 1. 在 Google 账号的 `/swarm` 中委派给 Codex

```text
/swarm 列出本机 ChatGPT 可用的 Codex 模型；用 gpt-6.2-sol（high）作为 auth-builder 在 share worktree 实现登录校验修复并提交，再用只读 Codex verifier 交叉审查。
```

绑定后，`codex_swarm status` 应显示实际的 `session_id` 和大于零的 `turns_completed`，可据此核实 Codex 是否执行过任务。若通用 `call_mcp_tool` 返回 `not enabled`，让 worker 直接调用 `mcp_codex-delegate_worker_codex_swarm_turn`，并使用 `prompt` 参数提交任务。

### 2. 单会话代码审查与只读审计

```text
/codex-delegate 用本地 Codex 审查当前未提交的 Git 改动，并核实最关键的三个风险点。
```

```text
派 codex-auditor 子智能体并行检查 src/ 下的并发控制与错误处理，返回带行号证据的二审结论。
```

### 3. 插件组件清单

| 组件 | 名称 | 说明 |
| --- | --- | --- |
| **Rule** | `rules/codex-swarm.md` | `model_decision` 按需触发，指导 Swarm Coordinator 用 `codex_swarm` 管理 Codex 构建/审校节点。 |
| **Skill** | `codex-swarm-worker` | Swarm 宿体 Worker 专用协议（`disable-model-invocation: true`），负责零轮询消息转发。 |
| **Skill** | `codex-delegate` | 通用工作流入口，涵盖 Swarm 编队、Subagent 委派与直接工具调用。 |
| **Skill** | `codex-models` | 在会话中查询本机 Codex 模型并找到已安装的桌面和 CLI 启动器。 |
| **Subagent** | `codex-auditor` | 只读审计子智能体（Flash），在独立上下文调用 Codex 并核验 `file:line` 引用。 |
| **MCP 工具** | `codex_models` | 只读发现本机 CLI 路径、登录态、模型来源和推理档位。 |
| **MCP 工具** | `codex_swarm` | 前台控制面：`models` / `status` / `bind` / `configure` / `release`。 |
| **MCP 工具** | `codex_swarm_turn` | 按 `member` 在后台续用或分叉 Codex 会话，支持 `workspace-write`。 |
| **MCP 工具** | `codex_consult` / `codex_review` | 独立只读分析与原生 Git 审查工具。 |

## 开发验证

```bash
npm test
agy plugin validate --strict .
```

`npm test` 会重新打包 `dist/mcp-server.mjs`，并通过替身进程验证：`app-server` 模型与 ChatGPT 鉴权检查、`workspace-write` + Git worktree `--add-dir` 并发读写与锁一致性、`configure` 保留 `session_id` 热换模、`fork_from` 分叉、`release` 终止、跨重启续问、`codex_review` 校验、`stderr` 诊断与 `notifications/cancelled` 信号回收。

网关回归覆盖账号实时目录、分页、模型精确路由、原生工具的往返、流式输出、退出登录、请求取消和旧缓存。

发布时将构建后的 `dist/` 和插件改动一起提交，再运行 `npm run package`。该命令从当前 Git 提交生成 `release/codex-delegate-<版本>.zip`，包含启动器、两份运行文件、skills、rules、agent 和许可声明。可以直接用 `agy plugin validate --strict` 校验 ZIP。

打包依赖的许可声明见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
