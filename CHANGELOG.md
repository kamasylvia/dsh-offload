# Changelog

## 0.7.5

- BREAKING 去掉每探机「模型 / 思考强度」配置：`config.yml` 不再有 `modelWorkers` / `effortWorkers`，设置页与右栏卡片删掉这两个输入框，`warp_probe` 不再接受 `model` / `effort` 参数，插件也不再往 CLI 透传 `--model` / `--thinking`。老 `config.yml` 里残留的这两个键读到即丢，下次写盘自动清掉（不报错）。
- README 新增「模型与思考强度：不归本插件管」，强烈建议用 magpie 这类统一管理本地 CLI 模型/思考强度的软件切换；插件只管派发目标。
- `pi` 实测通过：SDK 首轮 + 续轮（`SessionManager.findById`）跑通（实测 `PIOK` → 续轮仍 `PIOK`, continued=true），从目录里摘掉 `experimental`（`lib/scan.js`），README 适配表加 `pi` 行（现为 `pi`/`omp` 两种已实测）。
- 清理 pi SDK 里的死代码：`RuntimeCredentials` 走的是未导出深路径（`ERR_PACKAGE_PATH_NOT_EXPORTED`），等于从未生效；连带删掉 `OPENCODE_GO_KEY` 注入、`resolvePiModel` 选模型、`setThinkingLevel`——与「模型/思考强度不归插件管」一致，认证只读 `~/.pi/agent/auth.json`。
- `engines.node` `>=20.11` → `>=22.19`（pi SDK 要求；原声明会让 node 20 装得上但跑不起来）。
- README 与代码对齐：`pi`/`omp` 实测状态与 17 种 experimental 计数、「三个入口」、验证步骤工具数 2、布局补 `pi-sdk/pi-tools/mcp-server/review/gc/debug`、安装需 `npm install`（link 安装）、回滚说明补 `.omp/mcp.json`/`.gitignore` 副作用、「零依赖」改为「不依赖 schemastery」。
- 修探机工作目录取错：DSH 的 agent 没有顶层 `cwd`，工作区在 `agent.session.cwd`；原代码只读 `agent.cwd`，取不到就回落 `process.cwd()`（DSH 安装目录 `~/.dsh/profiles/desktop`，那里的 `node_modules/dsh-warp-prism` 是软链副本）——探机因此在错误目录里干活、读到的是插件自己的 README，答什么都绕着 omp/pi 讲。新增 `workspaceCwdOf()`（`lib/index.js`）供 `warp_probe` / `warp_probe_review` / 复审门禁统一取目录。
- pi 续轮加兜底：`SessionManager.findById` 按 cwd 过滤，工作目录修正后老映射（按旧 cwd 建的）会「找不回」；新增 `findSessionFile()`（`lib/pi-sdk.js`）按文件名在 `probe-sessions/pi` 里捞回，续轮不断。
- 设置页「加载中…」加固（未复现，先消灭卡死态）：`SectionBody` 的 `t` 加本地兜底（宿主 `inject` 不生效时不再整段渲染报错）；`settings.section` 与右栏一样显式透传 `t`；状态请求加 15s 超时，卡住就转错误态并显示「超时（15s 无响应）」而不是永远转圈。
- `dropPiSession` 不再是无调用方的死导出：改为按会话 id 丢弃所有 cwd 下的内存副本（返回丢弃条数），并在 `POST /api/warp-prism/gc` 真删孤儿时调用，避免常驻进程一直攥着已回收会话。
- 设置页「卡拉（折跃）」行加说明：内置 `pi` 走 SDK 在 DSH 进程内运行，DSH 停必然一起停，对 pi 恒等同「保留」；「斩断」只对 `omp` 等 CLI 子进程探机有效。README 同步。
- 修「清理孤儿会话」成功提示被吞：`gcOrphans` 先 `say(结果)` 再 `load()`，而 `load()` 用整体替换把 `message` 清回空串。`load()` 改为函数式合并（保留 message/tone 与展开态/选择器/改名态，服务器实测结果打底不覆盖正在跑的状态）；`say()` 也改函数式，避免异步回调拿旧 state 覆盖新数据。
- 清理孤儿会话的提示改口径：0 条也报「清理成功：没有孤儿会话」（绿色），有则「清理成功，已清理 N 个孤儿会话」；顺带补上 zh 缺的 `gcDone`/`gcSessions` 两个键（之前中文会直接显示键名）。
- `npm test` 145 pass。

## 0.7.4

- 修 warp_steer 只写不读（递话石沉大海）：`lib/index.js` 在 `agent/turn-stopping` 收割 `steer.json` 并 `agent.steer()` 喂回；队列逻辑抽成 `drainSteerQueue`（`lib/store.js`，读后清空、非 JSON 行原样递）。pi 与 omp 两侧写入方回执文案同步改真。
- 修 typebox 依赖靠传递：`typebox` 进 dependencies，删掉按 pi 内部 chunk 路径兜底的脆弱写法（pi 升级即失效）；缺失时抛明确安装提示。
- 内置 pi 是初始默认探机：`DEFAULT_CONFIG.enabled/order` = `['pi','omp']`，`cordis.patch.yml` 同步；`mergeConfig` 与设置页校验都强制内置探机留在 enabled（老 config.yml 只有 omp 自动补 pi，不用手改），卡片启用开关对内置探机禁用。
- 依赖落地：`npm install` 后 `@earendil-works/pi-coding-agent` / `typebox` / `@modelcontextprotocol/sdk` / `undici` 全部可解析；`npm test` 140 pass。
- omp MCP 注入不再脏用户仓库：注入时同写 `.omp/.gitignore`（`mcp.json`），已有规则保留、重复注入不重复追加（实测 `git check-ignore` 命中，`.omp/mcp.json` 不进版本库）。实测 omp 19.4.1 确实加载 `.omp/mcp.json`（marker server 被 spawn），路径本身不变。
- 去掉插件侧硬绑的 `OPENCODE_GO_KEY` 注入：pi SDK 自己读 `~/.pi/agent/auth.json`、缺省再吃进程 env（`lib/pi-sdk.js` `ensureRuntime`），插件层把别家 key 当它用是多余耦合。

## 0.7.3

- 折跃 pi 探机 SDK 工具面补齐（Refs #13）：`getSession` 显式挂 `DefaultResourceLoader` + `extensionFactories`（`createCodemodeExtension({mode:'on'})`、`createToolSearchExtension()`、`createMcpExtension()`，见 pi SDK `examples/sdk/14-codemode-mcp.ts`），`SettingsManager.applyOverrides({defaultTools:['+codemode','+tool_search']})` 激活注册态 inactive 的二者，`createAgentSession` 后调 `session.bindExtensions({})` 触发 `session_start` 连 MCP（失败抛错不静默）；文件扩展（`todo.ts`、`subagent/`）由 loader 按 `getAgentDir()` 自动发现，不 vendor。实测 `getActiveToolNames()`：`read, bash, edit, write, codemode, tool_search, subagent, todo, mcp, mcp__1mcp, warp_state, warp_steer, warp_local`；真调用验证：`codemode` 数 `lib/*.js`=15 对，`mcp`（1mcp `web_search`）答 Paris 对；`npm test` 135 pass。

## 0.7.0

- BREAKING 星灵改名：模式/工具/API 全换星灵词（枚举值不动，老 config.yml 直接用）。
  - 模式中文：透传 → **折跃**（warp mode；DSH 只做折跃门原话转交）；编排 → **塔台**（tower mode；DSH 当控制塔做拆解/计划/审核）
  - 卡拉（Khala）：`independent` → **斩断**（探机各干各的不互通）；`cooperative` → **保留**（探机互通进度）。普通用户理解：斩断 = 各干各的，保留 = 互相通气。
  - 苦力 → **探机**（Probe：跑任务的命令行助手）；工具 `warp_worker` → `warp_probe`（参数 `worker` → `probe`，老参数名仍兼容）；`warp_review` → `warp_probe_review`（参数 `workers` → `probes`，老参数名仍兼容）
  - 设置 API：`/api/warp-prism/workers|worker/rename|worker/remove` → `/api/warp-prism/probes|probe/rename|probe/remove`（老路径留别名不断线）
  - 版本 0.7.0；`npm test` 127 pass
  - 折跃 pi 切 SDK：`lib/pi-sdk.js`（`createAgentSession`+`prompt`+`waitForIdle`+事件收答案，`noTools:'all'` 折跃门语义；`SessionManager.findById/open` 续轮；`session.abort` 同生共死；`RuntimeCredentials.setRuntimeApiKey` 注入 key；opencode-go `x-opencode-session` 头内建；`def.sdk` 标记分流，omp 等保持 spawn；`@earendil-works/pi-coding-agent` 进 dependencies；**端到端已驗：首轮 SDK-POC-OK + 续轮记忆全对，需经终端代理，`ProxyAgent` 注入已进 `dispatchPi`，`undici` 进 dependencies**）
  - omp 走 MCP 桥：`lib/mcp-server.js`（stdio 三工具 warp_state/warp_steer/warp_local 与 pi customTools 同源）；派发 omp 时写 `.omp/mcp.json` project 层注入 `warp` server（幂等只增不改）
  - pi 内置常驻：`builtin: true`（目录即事实源每次覆写 `agents.d/pi.yml`）；删除/改名后端 403 + 前端隐藏按钮；卡片标「内置」只留启用/代理/模型开关；置顶 #1 + 折跃未显式设默认时默认走 pi
  - 折跃同生共死：`runChild` 接 AbortSignal（DSH 取消即 kill 探机子进程，已吐 stdout 照常提 session id 写映射不断联）；`warp_probe` 透 signal + 取消文案与失败区分；折跃卡拉 `khalaRelay`（joined 默认/ severed 各过各的）进折跃模式设置页（塔台卡拉不动，枚举值不动老 config 直接用）

## 0.6.7

- BREAKING 改名：`dsh-offload` → `dsh-warp-prism`（折跃棱镜；目录、包名、patch layer id、preset id、设置 API、工具名、UI 文案同步改）。
  - 包名/preset：`dsh-offload` → `dsh-warp-prism`；preset id `offload` → `warp-prism`（UI 名 `Offload` → `折跃棱镜`）
  - layer 名：`subagent-offload` → `warp-prism`；`offload-prompt` → `warp-prism-prompt`
  - 工具名：`subagent_worker` → `warp_worker`；`offload_review` → `warp_review`；用户可见报错里的「设置 → 外包」→「设置 → 折跃棱镜」
  - 设置 API：`/api/offload/*` → `/api/warp-prism/*`；状态目录 `~/.dsh/offload/` → `~/.dsh/warp-prism/`（`migrateLegacyStateDir` 自动搬，一次性）
  - 升级：桌面端 profile `package.json` 的依赖与 `dsh.profile.bundles` 里 `dsh-offload` 改 `dsh-warp-prism`（link 路径同步改），跑 `dsh plugin --profile desktop install` 后重启桌面端

## 0.6.6

- **调用 CLI 的代理本插件自己配**：`proxyUrl` 统一地址 + 每苦力开关（`proxyWorkers[id]`），开关缺省跟随“有地址即走代理”；只注入 CLI 子进程 env（标准六件套），不碰 DSH 的代理。`mergeConfig`/热加载/watcher 全透传；测试走同 env，测出来即跑起来。
- **模型透传给 CLI**：`subagent_worker` 加可选 `model` 参数（首项缺省空串 = 不传用 CLI 默认）；卡片行内下拉（input + datalist，首项不传）配默认模型，测试/派遣都带。目录给 17 个可用 CLI 补 `modelArgs`（codex 用 `-m`），amp/crush 不支持传了直接拒单报错。
- **不支持传模型测试报清楚**：`POST /test` 带 model 时该苦力无 `modelArgs` 直接 fail（`清空模型再测`），不 hanging。

## 0.6.5

- **kilo 答案事件定死 `text`**：真机实测事件表 `step_start|text|step_finish`（`health.json` 落盘为证），`answerSelector: text`；`sessionIdPattern` 已是大写 D（首行顶层就有 `"sessionID":"ses_…"`）。
- **scan 透传 `messageVia`**：`available` 之前漏了该字段重加的 kilo 拿的是无 argv 旧模板；补上后重加即带 `messageVia: argv`。
- **删/加即清前端测试残字**：`state.testing[id]` 随删卡清掉、加卡清掉同 id——health.json 后端清了前端内存也得清否则重加直接复活旧红字（修“重加又出现 fail”）。
- **kilo hang 改判 30s**：本机复现 `kilo run` 在 `> code · iceman-contributor-free` 后零输出永不退出（stdin/TTY/`--auto` 都一样），测试超时 90s→30s 并区分零输出/有输出；`health.json` 存全文 `raw`（8k 截断）下次直接看案发现场。
## 0.6.4

- **增/删苦力清旧健康账**：`dropHealth`——重加回来的同 id 苦力不再复活上次的红/绿，先显示未知（修“没测试就显示 fail”）；删苦力人走账清。
- **测试中该卡其它控件全灰**：`running` 时重命名/删除/开关一并 disabled（之前只灰测试按钮）。
- **无答案报错附事件类型**：`collectEventTypes` 把该 CLI 输出里出现过的事件 type 全列出来改 `answerSelector` 不用再猜；kilo `sessionIdPattern` 改大写 D（SDK 里两处独立引用 `part.sessionID`/`properties.sessionID`）。
- **设置页底显示插件版本**：`GET state` 带 `pluginVersion`，底部「已绑定会话」行后缀 `· vX.Y.Z`，一眼确认宿主跑的是哪版。

## 0.6.3

- **改名/删除走独立 path**：宿主按 path 去重注册，同 path 多 method（POST/PATCH/DELETE 共用 `/api/warp-prism/workers`）后注册的永撞车——重启也好不了。改名 `POST /api/warp-prism/worker/rename`、删除 `POST /api/warp-prism/worker/remove`，id 走 JSON body；对照测试加 path 唯一断言。修重启后依然删不掉 kilo.

## 0.6.2

- **绿点只认实测**：`--version` 探针只证明二进制存在不再点绿灯；没点过「测试」的苦力一律显示未知（`health.json` 无记录）；点过才跟实测结果走二进制没了则判不可用。实测结果落盘 `health.json`（`recordTestResults`）设置页重进/重启还在并回显上次结果；测完当场合并 `lastTest` 不用重进。
- **kilo/opencode 任务走位置参数**：`kilo run` 只认 argv，任务走 stdin 等于发空任务（退 0 无答案）；新增 `messageVia: argv`（`taskInput` 派遣与连通性测试同走），目录里 kilo/opencode 模板已改；`testConnectivity` 无答案报错附输出首行，下次一眼区分环境/适配。存量 `kilo.yml` 需删掉重加（或手加一行 `messageVia: argv`）。
- **全目录适配审计**：codex resume 补 `-`（否则续轮任务丢失）+ `answerSelector` 改 `item.completed`（`--json` 无 `thread_end` 事件，源码核对）；claude 答案改 `assistant` 事件（`result` 事件无 text）；crush/amp 去掉不存在的 `-p`（`run`/`-x`，源码与文档核对）；goose/copilot/gemini/qwen/cursor-agent 切 `messageVia: argv`（`-t`/`-p` 必须带值，man 页与官方文档核对）。未装的 8 个仍标 experimental，待真机点「测试」验证。对照测试锁进 `test/scan.test.js` 的目录审计用例。
- **苦力名单跟 orca 走**：目录对齐 orca 适配名单（43 种；`devin` 云端无本地 CLI、`claude-agent-teams` 走 `orca claude-teams` 编排故不收录）。新增 prime-agent/cline/hermes/opencode2/grok（`--help`/文档已核：prime-agent 同 pi stdin，cline 裸位置参数，hermes `-z` 脚本模式，opencode2 同 opencode，grok `-p`+argv）；其余 24 种（codebuddy/openclaude/autohand/ante/trae/mimo-code/qoder/qoder-cn/antigravity/kiro/aug/freebuff/codebuff/command-code/continue/droid/kimi/mistral-vibe/rovo/openclaw/muse/dsh/zcode/jcode）以 `headless:false` 占位——扫得出、加得进、跑起来直接拒单（不起子进程不 hanging），UI 标「待适配」。`qwen/cursor` 二进制名与 orca resume 表对拍一致（`qwen`/`cursor-agent`），copilot/prime-agent/qwen resume 补 orca 同款参数。

## 0.6.1

- **路由撞车不断链**：热重载/多 scope 并发 apply 时旧实例路由残留（`already registered`）只跳过该条后续 `test/gc/DELETE/PATCH` 照装；跳过名单记 `state.routeSkipped` 并落盘 `routes-status.json`。修 2026-12-02 实测「测试 404 `not found`」。
- **测试失败不再误报保存失败**：新增 `testFailed` 文案；非 JSON 响应直接报 `HTTP <status> 非 JSON`。

## 0.6.0

- **「添加」按钮常驻**：不再依赖先扫描；点开就地列出本机 CLI 候选，选中即加；「重新扫描」移到「添加」右边，组头只留计数。
- **苦力名称可选**：新增/改名都可留空，缺省跟外包的 agent（`command`）走；所有苦力行内可「重命名」（`PATCH /api/warp-prism/workers`，内置改名种子 `agents.d/<id>.yml` 落盘）；内置「删除」置灰不可点。
- **移除单苦力并发限制**：删掉 `ForemanQueue`，同一苦力的多个任务可并行；`sessions.json` 改为同步读-改-写防并发互覆。
- **移除广播**：host 描述与 README 里的广播残留一并清掉（编排模式的合作模式已取代）。
- **移除自配苦力**：不再展示 `agents.d/*.yml` 路径，删除包内 `agents.d/samples` 与 README；苦力统一由设置页添加。

## 0.5.0

- **模式热切**：改 `mode` 立刻作用于**已开着的会话**，不再只对新会话生效。`lib/prompt.js` 现在 watch `config.yml`（120ms 去抖），一变就对每个活跃 offload 会话重算 tool restrict、persona 与思考强度（旧的 effect disposer 撤销，换新的）。
- **右栏入口**：新增 `sidebarRightTabs` + `sidebar.right.pane.tab` 的「外包」标签页，会话里边聊边切模式；`conversation.session.header.utilities` 加一个「外包」按钮直接打开。右栏形态下切模式/编排方式**点一下即落盘**（无需再按保存），窄容器有专门的紧凑样式。
- **同一 CLI 可重复添加**：`scanCliAgents` 不再排除已存在的 CLI；新增 `uniqueId()` 自动分配 `omp` / `omp-2` / `omp-3`…，`POST /workers` 允许不带 id 由后端分配。每个苦力独立会话与独立串行队列。
- **删除两项调参**：`maxConcurrency`（并发数）与 `broadcast`（广播）从 Config schema、`config.yml`、HTTP 校验、设置页 UI 一并移除——前者固定串行（防本地单会话引擎过载），后者实测无 sibling 投递 API 只剩 `broadcast.log`，价值不足。旧配置文件的这两个键读到即忽略、写回时自动清掉。
- `lib/store.js` 去掉 `subscriptions.json` 读写（`readSubscriptions`/`writeSubscriptions`/`syncSubscriptions`）。
- 新增 `uniqueId` 与 suggestedId 的测试；config 测试对齐五字段 schema。

## 0.4.1

- **加/删苦力不再需要重启桌面端**。三处断链一次修完：
  - `lib/index.js` 的 `subagent_foreman.execute` 引用了从未声明的 `enabledSet`——每次调用都抛 `ReferenceError`，自定义苦力根本派不出去。改为运行时读 `state.config.enabled`（热加载后已换新对象，不缓存）。
  - `subagent_foreman` 的描述与 `foreman` 参数说明原在 apply 时一次性生成，新加的 id 模型看不见。改为 `syncProviders` 每轮就地重算，启用列表一变同轮刷新。
  - `POST /api/warp-prism/workers` 只写 `agents.d/<id>.yml` 不动 `enabled`，`DELETE` 也不摘；现在两者都经 `commitConfig()` 写回 `config.yml` 并触发热注册/卸载。
- `commitConfig()` 统一「写盘 → 重读 → 同步 `_lastWritten` → 队列并发 → 订阅 → syncProviders」，避免 watcher 把自家写入当外部改动再跑一轮。
- `config.yml` 的 watcher 现在 enabled 变化也调 `syncProviders`（原来只打一句「需重启」）。
- `assertWrite` 增加 `{ body: false }`：DELETE 没有请求体，不再被 content-type 检查拦成 415。
- README 与设置页文案同步去掉「需重启」。

## 0.4.0

- BREAKING 改名：`dsh-foremen` → `dsh-offload`（目录、包名、patch layer id、preset id、设置 API、状态目录同步改）。理由：`foremen`（工头）强调"谁指挥谁"，而透传模式恰恰不做指挥，名不副实；`offload`（外包）对两个模式都成立——透传是原样外包，编排是拆解后外包。npm 上 `dsh-tower` / `dsh-router` / `dsh-crew` / `dsh-conductor` / `dsh-dispatch` / `dsh-relay` / `dsh-handoff` 均已被同领域插件占用。
  - 包名/preset：`dsh-foremen` → `dsh-offload`；preset id `foremen` → `offload`（UI 名 `Foremen` → `Offload`）
  - 设置 API：`/api/foremen/{state,config}` → `/api/offload/{state,config}`；请求头 `x-dsh-foremen-action` → `x-dsh-offload-action`
  - 状态目录：`~/.dsh/foremen/` → `~/.dsh/offload/`；调试日志环境变量 `DSH_FOREMEN_DEBUG_FILE` → `DSH_OFFLOAD_DEBUG_FILE`
  - 迁移：`cp -R ~/.dsh/foremen/. ~/.dsh/offload/`（`sessions.json` 原样拷入即续轮不断），随后删旧目录
  - 领域词 `foreman`（工头）不变：工具名 `subagent_omp` / `subagent_foreman`、配置 `enabled` 列表、YAML `agents.d/*.yml` 语义均照旧
- 中文模式标签改为「透传」「编排」（原「传声筒」「编排者」），UI 标题「工头（透传 / 编排）」。内部枚举值仍是 `relay` / `orchestrator`。

## 0.3.5

- 修复执行链：`refreshForemen()` 之前从未被调用，`state.foremen` 永远为空，`subagent_omp` 报“未知工头 omp”。现在 apply 时启动加载，provider.start 与 subagent_foreman 都先 await `foremenReady`。

## 0.3.4

- 修复 preset 卡死：`preset-foremen.plugins` 不再重复挂载 `dsh-foremen/prompt`。prompt 注入 `agentPresets`，在 preset 内部挂载会形成循环，导致 foremen preset broken、UI 不可选、新会话回退 ptc。prompt 仍由全局行挂载，按 composedPreset 过滤。

## 0.3.3

- 诊断增强：prompt 行启动时记录 agentPresets 默认与完整名册（含 broken 原因），用于定位 preset 未生效。

## 0.3.2

- 修 EPIPE：子进程在 stdin 写入前退出时，stdin 的 error 事件不再让整次派遣抛异常。
- 加 `~/.dsh/foremen/debug.log` 诊断：apply / prompt / agent.created / provider.start/done / runner.spawn/exit，只记事件与规模，不记任务正文。

## 0.3.1

- 修复 foremen-prompt 行异常：persona 段不再全局注册 `deployment:persona-prefix`（与其它 persona 插件撞名，且会泄漏到所有 preset），改为 foremen preset 会话经 `agent.ctx` 按会话覆盖；行插件不再声明顶层 `systemPrompt` 注入。

## 0.3.0

- BREAKING 改名：`dsh-orchestration` → `dsh-foremen`（远程仓库同步改名；npm 上 `dsh-orchestration` 已被他人占用）。包名/preset id（`orchestration`→`foremen`）/设置 API（`/api/foremen/*`）/状态目录（`~/.dsh/foremen/`）同步改；旧 `~/.dsh/orchestration/sessions.json` 拷到新目录即迁移。工具名 `subagent_omp`/`subagent_foreman` 不变。

## 0.2.5

- 设置页美化：抄 dsh-pet-cfg__ 体系（--dsw-alias-* token，深浅色通吃），fieldset 裸边框换卡片 + 12px 说明字 + 紧凑行距。

## 0.2.4

- 根因定位：routes-status.json 实锤两路都抛 cannot get property connection without inject。改走 scope.inject([connection]) + effect 托管（preset-editor 同款正路）。

## 0.2.3

- 修复设置页 404：HTTP 路由改 raw ctx + inject scope 双路安装（preset-editor 只用 scope.connection，本插件 raw ctx 疑似拿不到）；每次尝试记 routes-status.json用户 cat 即知哪路通。mock 覆盖双路 + GET/PUT 全链路。

## 0.2.2

- 设置表单渲染空白修复：registration 改 generator + yield（对齐 dsh-pet）；hooks 从 react 解构；渲染外包 try/catch 出错显示红字不再空白。

## 0.2.1

- 设置入口改挂 settings.section（设置模态框侧栏「编排」，抄 dsh-pet）：旧 sidebar 面板空白是壳无此 slot。表单走自家 HTTP API。
- Config 改手写 descriptor（零运行时依赖）：top-level await 解析 schemastery 一旦失败整个 host 模块挂掉（config.yml 未生成、运行状态未运行的疑因），现模块加载必不挂；测试与真库结构对拍。

## 0.2.0

- 设置页改原生：删 sidebar 独立面板（包无 slot 声明，挂不上致空白）；模式/工头/广播/并发数全做成插件行 Config schema 字段；client.js 只留 locale。

## 0.1.0

- 首版：传声筒/orchestrator 双模式 + omp 内置工头（spawn/resume/答案回填实测）+ 自配 YAML + 设置页 + sessions.json 持久化。
- 替代 dsh-subagent-omp（one-shot 无会话）；dsh-omp-mode 子仓不动。
