# dsh-warp-prism（折跃棱镜）

**En Taro Tassadar!!! 大肥鱼不再亲征 —— 它升起折跃棱镜，把整支部队折跃到战场，探机在前线闷头干，执政官只负责养膘。**

DSH 只当折跃门，活全折跃给本地 CLI 探机（Probe：你的机械哨兵，如 `omp` / `pi` / `codex` / `kilo` / `claude`）。折跃模式给执政官大幅加速——以 `omp` 为例，同等任务 10 倍以上；干完自动折跃回来继续聊。探机在前线闷头干——你的水晶塔（会话）不会断，探机的记忆也不会丢。

## 星灵设定对照（给没打过星际的新执政官）

| 本插件词 | 星灵出处 | 一句话人话 |
|---|---|---|
| 折跃模式 warp | 折跃棱镜/折跃门：把部队瞬间送到战场 | 整句话原样甩给探机，DSH 不插手、不拆解，只做传送门 |
| 塔台模式 tower | 控制塔/指挥中心：坐镇后方发号施令 | DSH 当指挥官，自己也能干，还会把任务拆开分给多个探机 |
| 卡拉·斩断 severed（塔台） | 终局之战斩断卡拉灵能链接 | 探机各干各的互不通气，适合互不依赖的杂活并行 |
| 卡拉·保留 joined（塔台） | 保留卡拉：星灵通过灵能链接共享感知 | 探机之间互通进度，适合有依赖的任务链 |
| 卡拉·保留 joined（折跃，默认） | 同生共死：折跃门掐断，战场上的探机一起停 | DSH 停则探机被中止（CLI 探机杀子进程，pi 走 SDK `session.abort()`；省 token），上下文保留下次同会话可续 |
| 卡拉·斩断 severed（折跃） | 各过各的：折跃门关了，前线自己打 | DSH 停不影响探机（旧行为），跑完照常写映射 |
| 探机 Probe | 神族基础工人：采集水晶、建建筑、啥杂活都干 | 跑任务的命令行助手，脏活累活全归它 |
| 多路复审 lanes | 多线侦察：派几路探机分别探，票数够了才定罪 | 同一目标派多台探机独立审查，≥2 路同判才算真问题 |

- **双模式**（设置页或右栏单选，默认折跃）：折跃下 preset 工具被 restrict 硬禁到只剩 `warp_probe` + `ask_user_question`（执政官只管开门，不许亲自下场）；塔台模式下 DSH 可直接干活、拆子任务（升空当指挥官）。折跃可指定**默认探机**（卡片头「设为默认」），模型省略 `probe` 时直接转给它。
- **卡拉**：塔台卡拉（斩断=各干各的/保留=互通进度）仅塔台模式显示；折跃卡拉（保留=**同生共死**/斩断=各过各的，默认保留）仅折跃模式显示。保留档：DSH 取消即 kill 探机子进程（省 token），已吐输出照常提 session id 写映射不断联，取消文案与失败区分（灰字"已中断"非红字"失败"）；斩断档：不透 signal，DSH 停探机照跑（旧行为）。**内置 `pi` 恒等同「保留」**：它走 SDK 在 DSH 进程内运行，DSH 停必然一起停，「斩断」只对 `omp` 等 CLI 子进程探机有效（设置页卡拉行有同样说明）。
- **折跃加速**：DSH 端只做折跃门，建议用免费/本地/快速/小/便宜模型，思考强度越低越好（最好 off）；重活全在探机侧。以 `omp` 为例，同等任务 10 倍以上。
- **模型与思考强度：不归本插件管（强烈建议用 magpie 这类软件统一管理）**。插件不再提供每探机的模型/思考强度配置项，也不往 CLI 透传 `--model` / `--thinking`；探机用自己配置文件里的默认（`omp` 的 `~/.omp/agent/config.yml` 模型角色、`pi` 的 `~/.pi/agent` 模型角色、`kilo`/`claude` 各自的 settings）。**强烈建议**用 magpie 这类统一管理本地 CLI 模型/思考强度的软件来切换，插件只管"派给谁"，不管"用什么模型、想多深"——这样同一台探机的模型策略只有一处事实源，不会插件/CLI 两边打架。
 - **折跃省流（建议关的插件）**：折跃下 restrict 只禁得住工具，禁不住各插件的被动注入（`agent/pre-step` 记忆召回、`llm/stream` 压缩拦截、system prompt 段），开了就是每轮烧 token。折跃本就 0 上下文，建议关掉 `billion-context`、dsh-prime-memory（`dsh-memory`）这类压缩/记忆插件；切回塔台再按需打开。本插件管不了别的 bundle 开关，只能手动。
- **多路复审（独立开关仅塔台模式）**：**默认关**。设置页的开关只决定**新会话**默认；已开会话在右栏「折跃棱镜」页单独开关。开启后，本轮只要派发过 `warp_probe`，轮次关闭前会被 `agent/turn-stopping` 拦住必须调用 `warp_probe_review` 闭环（轮次/票数/停滞由插件代码判定不依赖任何外部 skill）。lane = 已启用探机，**用不同 CLI/不同模型 的探机做 lane，互补覆盖更全面**；`连续清洁轮数`（3）、`定罪票数`（2）、`最少有效路数`（4）、`最大轮次`（5）、`无进展轮数`（3）可调。
- **探机（pi 内置走 SDK，omp 走 MCP 桥，首位默认）**：`pi` 是内置探机（`builtin: true`，卡片标「内置」排 #1）：不可删、不可改名、不可停用，只留代理开关，每次启动按目录覆写 `agents.d/pi.yml`；折跃未指定 probe 时默认走 pi（显式设默认后跟显式）。SDK 直调（`lib/pi-sdk.js`：in-process `createAgentSession`，不断联映射照写；认证只用你自己的 `~/.pi/agent/auth.json`，插件不注入 key、不选模型），不再 `spawn` 子进程——`--session-dir` 隔离/`pureArgs` 加速等 argv 拼装术全扔掉；`omp` 等保持 CLI spawn。首次启动若 `agents.d/omp.yml` 不存在则按内置目录种一份（删掉后不再种，`.seeded` 标记保证）。会话级绑定：首轮 spawn 取 JSONL session 行 id后续 `--resume` 续轮。其余本机 CLI（pi/codex/kilo/claude…）在设置页点「添加」扫描加入走 `warp_probe` 分发（`probe` 参数选探机）。探机名称可选：留空跟该 CLI 自带名走，也可自定义/重命名。目录共 43 种：`pi`/`omp` 已接 warp 桥工具（pi=SDK customTools `warp_state/warp_steer/warp_local`；omp=MCP `mcp__warp_*` 经 `.omp/mcp.json` project 层自动注入）；`pi`（SDK 首轮+续轮）与 `omp`（CLI resume）均已实测（`experimental: false`），其余 17 种 `experimental: true` 待你点「测试」验证，24 种 `headless: false` 是占位（加得进、跑起来直接拒单，标「待适配」）。
- **模式热切**：改 `mode` 即时生效，**已开着的会话也立刻换**——`lib/prompt.js` watch `config.yml`，一变就对每个活跃 preset 会话重算 tool restrict 与 persona，不用新开会话、不用重启。
- **热加载**：加/删探机即时生效——`syncProviders` 撤销旧 provider、补注册新的，`warp_probe` 的描述与 `probe` 参数说明同轮刷新（模型下一轮就看见新 id）。`sessions.json` 里已有会话保持原绑定。
- **同一 CLI 可加多个**：扫描候选不再排除已存在的 CLI；加第二个 `omp` 自动分配 `omp-2`，两个探机各走独立会话；探机之间不限并发。
- **记忆**：全在探机侧；DSH 只存 `sessions.json` 的 id 映射（原子写盘，重启还在）。
- **三个入口**：设置模态框侧栏「折跃棱镜」（`settings.section`，全量配置）+ 右栏「折跃棱镜」标签页（`sidebarRightTabs` + `sidebar.right.pane.tab`，会话内切模式，点一下即落盘）+ 会话头部「折跃棱镜」按钮（打开右栏页）。表单读 `GET /api/warp-prism/state`、写 `PUT /api/warp-prism/config`。

## 安装

1. 在桌面端 profile `package.json` 加依赖并启用 bundle：
   ```json
   "dependencies": { "dsh-warp-prism": "link:/path/to/dsh-warp-prism" }
   ```
   `dsh.profile.bundles` 追加 `"dsh-warp-prism"`。
2. `link:` 安装要在该目录先 `npm install`（本包有运行时依赖：pi SDK / MCP SDK / typebox / undici）；从 npm 装则自动带上。然后重启桌面端。状态目录 `~/.dsh/warp-prism/` 自动建出（`config.yml`/`agents.d/`）；之后设置页或右栏「折跃棱镜」改模式/加删探机都**即时生效**，不用再重启。
3. 加探机：`pi` 已内置常驻不用加；设置页/右栏「折跃棱镜」→「添加」→ 选其它本机 CLI 即加（自动纳入 enabled 并热注册，**不用重启**）。名称可留空（跟 CLI 默认名），也可当场填或事后「重命名」。
4. 回滚：删上面两行，重启桌面端即回。状态只在 `~/.dsh/warp-prism/`；唯一写到别处的是派遣 `omp` 时在任务 cwd 注入 `.omp/mcp.json`（连同 `.omp/.gitignore` 把该文件挡在 git 外），删掉即净。

**回滚 = 卸载即回**：`sessions.json` 等只躺在 `~/.dsh/warp-prism/`，删目录即清。

## 验证（实测步骤）

前置：桌面端已装本包并重启；会话选用 `折跃棱镜（折跃/塔台）` preset。

1. **转交全链路**：在折跃棱镜会话发一句话任务，DSH 经 `warp_probe` 转交（省略 `probe` 即走默认探机 `pi`；`pi`/`omp` 均已实测）；追问一句引用上文的，命中同一探机会话（续轮）。检查 `~/.dsh/warp-prism/sessions.json` 有映射（`{probe, probeSession}` 字段）；**重启桌面端再追问，仍续轮**（持久化验证）。
2. **restrict dump**：折跃模式下模型可见工具只剩 `warp_probe/ask_user_question` 共 2 个（切塔台模式则全量）。
3. **模式热切**：在一个已开着的折跃棱镜会话里，从右栏「折跃棱镜」页（或设置页）把 `折跃 → 塔台`，不新开会话——**当前会话下一轮**即可直接干活（工具从 2 个变全量）。反向切回来同样即时。
4. **重复加探机**：设置页/右栏点「添加」→ 再选一次 `OMP`，得到 `omp-2`；两个 `omp` 行都在，各自「测试」可独立连通。
5. **改名**：任一探机点「重命名」，留空回落 CLI 默认名；改完即时生效。
6. **mock**：`npm test`（`node --test test/*.test.js`，145 用例）覆盖 Config schema 五字段、行/文件合并、YAML 行号报错、答案提取、config 往返、唯一 id 分配、改名路由。

## 探机适配状态（目录即代码：`lib/scan.js` CLI_CATALOG 为准；已实测 `pi` / `omp`，其余 41 种都当未实测，下表只列已测的）

| 探机 | spawn | resume | 会话 id 来源 | 状态 |
|---|---|---|---|---|
| pi | 不 spawn：SDK `createAgentSession()`（in-process） | `SessionManager.findById` 续轮（SDK） | `session.sessionManager.getSessionId()` | ✅ 已测（`experimental: false`） |
| omp | `omp -p --mode json`（stdin 任务） | `omp -p --mode json --resume {session}` | JSONL 首行 `{"type":"session",…,"id"}` | ✅ 已测（`experimental: false`） |

其余 41 种（17 种 `experimental: true` + 24 种 `headless: false` 占位）一律未实测：参数以 `lib/scan.js` 目录为准，用前先点设置页「测试」验证；`headless: false` 的加得进、跑起来直接拒单（标「待适配」）。适配指引见 [#9](https://github.com/kamasylvia/dsh-warp-prism/issues/9)：三步认领→验证（测试 ok + 真实续轮）→摘标，贴 `spawn/resume` + `messageVia` + `sessionIdPattern`/`answerSelector` + `modelArgs`/`effortArgs` 实测结论再提 PR。

## 布局

- `lib/index.js` — host：Config（手写 descriptor，不依赖 schemastery）+ provider 注册（provider 名 = 探机 id）+ `warp_probe` / `warp_probe_review` 工具 + HTTP API + 行/文件同源。
  `lib/schema.js` — Config 描述与校验（与真 schemastery 结构对拍，模块加载必不挂）。
- `lib/prompt.js` — preset 行插件：persona 一句话 + relay restrict。
- `lib/workers.js` — YAML 加载/校验（错误必带文件:行）+ 二进制探测。
- `lib/runner.js` — CLI 探机 spawn/resume/答案提取（不限并发）+ omp 的 `.omp/mcp.json` 注入。
- `lib/pi-sdk.js` — pi 探机 SDK 直调（in-process `createAgentSession`，不 spawn；续轮走 `SessionManager.findById`）。
- `lib/pi-tools.js` — pi SDK customTools：`warp_state` / `warp_steer` / `warp_local`。
- `lib/mcp-server.js` — omp 等 CLI 探机的 MCP 服务（stdio，三工具与 pi customTools 同源）。
- `lib/review.js` — 多路复审计票/轮次/停滞判定。
- `lib/gc.js` — 孤儿会话清理。
- `lib/debug.js` — 诊断日志（事件/探机/退出码，不记任务正文）。
- `lib/store.js` — `config.yml`/`sessions.json` 读写（旧 `maxConcurrency`/`broadcast_*` 键读到即忽略）。
- `lib/http.js` + `lib/client.js` — 设置页 API + 设置侧栏/右栏「折跃棱镜」表单（`settings.section` + `sidebarRightTabs`）。
- `lib/scan.js` — 本机 CLI 扫描目录（共 43 种：`pi`/`omp` 已实测，17 种 experimental 待验证，24 种 `headless:false` 占位）+ 连通性测试。
