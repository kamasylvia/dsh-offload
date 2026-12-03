# dsh-warp-prism（折跃棱镜）

**En Taro Tassadar。DSH 不再亲征——它升起折跃棱镜，把整支部队折跃到战场，探机在前线闷头干，执政官只负责养膘。**

DSH 只当折跃门，活全折跃给本地 CLI 探机（Probe：你的机械哨兵，如 `omp` / `pi` / `codex` / `kilo` / `claude`）。折跃模式给执政官大幅加速——以 `omp` 为例，同等任务 10 倍以上；干完自动折跃回来继续聊。探机在前线闷头干——你的水晶塔（会话）不会断，探机的记忆也不会丢。

## 星灵设定对照（给没打过星际的新执政官）

| 本插件词 | 星灵出处 | 一句话人话 |
|---|---|---|
| 折跃模式 warp | 折跃棱镜/折跃门：把部队瞬间送到战场 | 整句话原样甩给探机，DSH 不插手、不拆解，只做传送门 |
| 塔台模式 tower | 控制塔/指挥中心：坐镇后方发号施令 | DSH 当指挥官，自己也能干，还会把任务拆开分给多个探机 |
| 卡拉·斩断 severed | 终局之战斩断卡拉灵能链接 | 探机各干各的互不通气，适合互不依赖的杂活并行 |
| 卡拉·保留 joined | 保留卡拉：星灵通过灵能链接共享感知 | 探机之间互通进度，适合有依赖的任务链 |
| 探机 Probe | 神族基础工人：采集水晶、建建筑、啥杂活都干 | 跑任务的命令行助手，脏活累活全归它 |
| 多路复审 lanes | 多线侦察：派几路探机分别探，票数够了才定罪 | 同一目标派多台探机独立审查，≥2 路同判才算真问题 |

- **双模式**（设置页或右栏单选，默认折跃）：折跃下 preset 工具被 restrict 硬禁到只剩 `warp_probe` + `ask_user_question`（执政官只管开门，不许亲自下场）；塔台模式下 DSH 可直接干活、拆子任务（升空当指挥官）。折跃可指定**默认探机**（卡片头「设为默认」），模型省略 `probe` 时直接转给它。
- **折跃加速**：DSH 端只做折跃门，建议用免费/本地/快速/小/便宜模型，思考强度越低越好（最好 off）；重活全在探机侧。以 `omp` 为例，同等任务 10 倍以上。
- **塔台角色**：DSH 当控制塔，负责拆解、计划与审核；所有重 token 的活（侦查、执行）交给探机除非用户另有任务分派。
- **多路复审（独立开关仅塔台模式）**：**默认关**。设置页的开关只决定**新会话**默认；已开会话在右栏「折跃棱镜」页单独开关。开启后，本轮只要派发过 `warp_probe`，轮次关闭前会被 `agent/turn-stopping` 拦住必须调用 `warp_probe_review` 闭环（轮次/票数/停滞由插件代码判定不依赖任何外部 skill）。lane = 已启用探机，**用不同 CLI/不同模型 的探机做 lane，互补覆盖更全面**；`连续清洁轮数`（3）、`定罪票数`（2）、`最少有效路数`（4）、`最大轮次`（5）、`无进展轮数`（3）可调。
- **探机**：首次启动若 `agents.d/omp.yml` 不存在则按内置目录种一份（删掉后不再种，`.seeded` 标记保证）。会话级绑定：首轮 spawn 取 JSONL session 行 id后续 `--resume` 续轮。其余本机 CLI（pi/codex/kilo/claude…）在设置页点「添加」扫描加入走 `warp_probe` 分发（`probe` 参数选探机）。探机名称可选：留空跟该 CLI 自带名走，也可自定义/重命名。目录共 43 种：仅 `omp` 已实测（`experimental: false`），其余 18 种 `experimental: true` 待你点「测试」验证，24 种 `headless: false` 是占位（加得进、跑起来直接拒单，标「待适配」）。
- **模式热切**：改 `mode` 即时生效，**已开着的会话也立刻换**——`lib/prompt.js` watch `config.yml`，一变就对每个活跃 preset 会话重算 tool restrict、persona 与思考强度，不用新开会话、不用重启。
- **热加载**：加/删探机即时生效——`syncProviders` 撤销旧 provider、补注册新的，`warp_probe` 的描述与 `probe` 参数说明同轮刷新（模型下一轮就看见新 id）。`sessions.json` 里已有会话保持原绑定。
- **同一 CLI 可加多个**：扫描候选不再排除已存在的 CLI；加第二个 `omp` 自动分配 `omp-2`，两个探机各走独立会话；探机之间不限并发。
- **记忆**：全在探机侧；DSH 只存 `sessions.json` 的 id 映射（原子写盘，重启还在）。
- **两个入口**：设置模态框侧栏「折跃棱镜」（`settings.section`，全量配置）+ 右栏「折跃棱镜」标签页（`sidebarRightTabs` + `sidebar.right.pane.tab`，会话内切模式，点一下即落盘）+ 会话头部「折跃棱镜」按钮（打开右栏页）。表单读 `GET /api/warp-prism/state`、写 `PUT /api/warp-prism/config`。

## 安装

1. 在桌面端 profile `package.json` 加依赖并启用 bundle：
   ```json
   "dependencies": { "dsh-warp-prism": "link:/Volumes/Ext SSD/Documents/Development/dsh/dsh-warp-prism" }
   ```
   `dsh.profile.bundles` 追加 `"dsh-warp-prism"`。
2. 重启桌面端。状态目录 `~/.dsh/warp-prism/` 自动建出（`config.yml`/`agents.d/`）；之后设置页或右栏「折跃棱镜」改模式/加删探机都**即时生效**，不用再重启。
3. 加探机：设置页/右栏「折跃棱镜」→「添加」→ 选本机 CLI 即加（自动纳入 enabled 并热注册，**不用重启**）。名称可留空（跟 CLI 默认名），也可当场填或事后「重命名」。
4. 回滚：删上面两行，重启桌面端即回（本插件不写别处状态）。

**回滚 = 卸载即回**：`sessions.json` 等只躺在 `~/.dsh/warp-prism/`，删目录即清。

## 验证（实测步骤）

前置：桌面端已装本包并重启；会话选用 `折跃棱镜（折跃/塔台）` preset。

1. **转交全链路（omp）**：在折跃棱镜会话发一句话任务，DSH 经 `warp_probe`（probe=omp）转交；追问一句引用上文的，命中同一探机会话（续轮）。检查 `~/.dsh/warp-prism/sessions.json` 有映射（`{probe, probeSession}` 字段）；**重启桌面端再追问，仍续轮**（持久化验证）。
2. **restrict dump**：折跃模式下模型可见工具只剩 `warp_probe/ask_user_question` 共 2 个（切塔台模式则全量）。
3. **模式热切**：在一个已开着的折跃棱镜会话里，从右栏「折跃棱镜」页（或设置页）把 `折跃 → 塔台`，不新开会话——**当前会话下一轮**即可直接干活（工具从 3 个变全量）。反向切回来同样即时。
4. **重复加探机**：设置页/右栏点「添加」→ 再选一次 `OMP`，得到 `omp-2`；两个 `omp` 行都在，各自「测试」可独立连通。
5. **改名**：任一探机点「重命名」，留空回落 CLI 默认名；改完即时生效。
6. **mock**：`npm test`（`node --test test/*.test.js`，126 用例）覆盖 Config schema 五字段、行/文件合并、YAML 行号报错、答案提取、config 往返、唯一 id 分配、改名路由。

## resume 语义（目录即代码：`lib/scan.js` CLI_CATALOG 为准；已实测仅 omp，其余都当未实测，下表为 0.7.0 快照）

| 探机 | spawn | resume | 会话 id 来源 | 状态 |
|---|---|---|---|---|
| omp | `omp -p --mode json`（stdin 任务） | `omp -p --mode json --resume {session}` | JSONL 首行 `{"type":"session",…,"id"}` | ✅ 已测（唯一 `experimental: false`，其余 42 种一律未实测） |
| pi | `pi -p --mode json` | 同上 + `--session {session}` | 同左 | ❌ 未实测（目录参数仅占位，需显式 `--model`，见下） |
| codex | `codex exec --json -`（stdin 任务） | `codex exec resume {session} -` | `"thread_id":"…"`,答案取 `item.completed` | ❌ 未实测（目录参数仅占位） |
| kilo | `kilo run --format json`（argv 任务） | 同上 + `--session {session}` | 首行顶层 `"sessionID":"ses_…"`（大写 D），答案取 `text` 事件 | ❌ 未实测（目录参数仅占位） |
| claude | `claude -p --output-format stream-json --verbose` | 同上 + `--resume {session}` | `"session_id":"…"`,答案取 `assistant` 事件（`result` 事件无 text） | ❌ 未实测（目录参数仅占位） |
| 其余 13 种 experimental | 见 `lib/scan.js` 目录 | 见目录 | 见目录 | ❌ 未实测 |
| 24 种 `headless: false` 占位 | —（不起子进程，派遣/测试直接拒单） | — | — | 标「待适配」，只占位 |

pi 注意：默认模型名会过期必须显式 `--model`；`~/.pi/agent/auth.json` 的 key 不认，必须 `export OPENCODE_API_KEY=…`（`omp token opencode-go --raw` 可取）再启动桌面端。

## 布局

- `lib/index.js` — host：Config（手写 descriptor，零依赖）+ provider 注册（provider 名 = 探机 id）+ `warp_probe` 分发工具 + HTTP API + 行/文件同源。
  `lib/schema.js` — Config 描述与校验（与真 schemastery 结构对拍，模块加载必不挂）。
- `lib/prompt.js` — preset 行插件：persona 一句话 + relay restrict。
- `lib/workers.js` — YAML 加载/校验（错误必带文件:行）+ 二进制探测。
- `lib/runner.js` — spawn/resume/答案提取（不限并发）。
- `lib/store.js` — `config.yml`/`sessions.json` 读写（旧 `maxConcurrency`/`broadcast_*` 键读到即忽略）。
- `lib/http.js` + `lib/client.js` — 设置页 API + 设置侧栏「折跃棱镜」表单（`settings.section`）。
- `lib/scan.js` — 本机 CLI 扫描目录（共 43 种：仅 omp 已实测，18 种 experimental 待验证，24 种 `headless:false` 占位）+ 连通性测试。
