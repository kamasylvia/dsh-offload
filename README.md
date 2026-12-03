# dsh-warp-prism（折跃棱镜）

**让大肥鱼摸鱼的 DSH 插件：活甩给本地 CLI 苦力，DSH 只负责养膘。**

DSH 只当壳和传声筒，活全甩给本地 CLI 苦力（omp / pi / codex / kilo / claude）。透传模式给大肥鱼大幅加速——以 `omp` 为例，同等任务 10 倍以上；干完自动接回来继续聊。苦力在后台闷头干——你的会话不会断，苦力的记忆也不会丢。

- **双模式**（设置页或右栏单选，默认透传）：透传下 preset 工具被 restrict 硬禁到只剩 `warp_worker` + `ask_user_question`；编排模式下 DSH 可直接干活、拆子任务。透传可指定**默认苦力**（卡片头「设为默认」），模型省略 `worker` 时直接转给它。
- **透传加速**：DSH 端只做传声筒，建议用免费/本地/快速/小/便宜模型，思考强度越低越好（最好 off）；重活全在苦力侧。以 `omp` 为例，同等任务 10 倍以上。
- **编排角色**：DSH 当参谋长/指挥家/导演/塔台/主厨，负责拆解、计划与审核；所有重 token 的活（侦查、执行）交给苦力，除非用户另有分派。
- **多路复审（独立开关仅编排模式）**：**默认关**。设置页的开关只决定**新会话**默认；已开会话在右栏「折跃棱镜」页单独开关。开启后，本轮只要派发过 `warp_worker`，轮次关闭前会被 `agent/turn-stopping` 拦住必须调用 `warp_review` 闭环（轮次/票数/停滞由插件代码判定不依赖任何外部 skill）。lane = 已启用苦力，**用不同 CLI/不同模型 的苦力做 lane，互补覆盖更全面**；`连续清洁轮数`（3）、`定罪票数`（2）、`最少有效路数`（4）、`最大轮次`（5）、`无进展轮数`（3）可调。
- **苦力**：首次装/升级自动种一个 `omp`（`agents.d/omp.yml`，与其它苦力同权，可删/改名；删掉后不会再种）。会话级绑定：首轮 spawn 取 JSONL session 行 id，后续 `--resume` 续轮。其余本机 CLI（pi/codex/kilo/claude…）在设置页点「添加」扫描加入走 `warp_worker` 分发（`worker` 参数选苦力）。苦力名称可选：留空跟外包的 agent 走，也可自定义/重命名。目录跟 orca 适配名单走（43 种；headless 已验证的直接用，其余标「待适配」占位）。
- **模式热切**：改 `mode` 即时生效，**已开着的会话也立刻换**——`lib/prompt.js` watch `config.yml`，一变就对每个活跃 preset 会话重算 tool restrict、persona 与思考强度，不用新开会话、不用重启。
- **热加载**：加/删苦力即时生效——`syncProviders` 撤销旧 provider、补注册新的，`warp_worker` 的描述与 `worker` 参数说明同轮刷新（模型下一轮就看见新 id）。`sessions.json` 里已有会话保持原绑定。
- **同一 CLI 可加多个**：扫描候选不再排除已存在的 CLI；加第二个 `omp` 自动分配 `omp-2`，两个苦力各走独立会话；苦力之间不限并发。
- **记忆**：全在苦力侧；DSH 只存 `sessions.json` 的 id 映射（原子写盘，重启还在）。
- **两个入口**：设置模态框侧栏「折跃棱镜」（`settings.section`，全量配置）+ 右栏「折跃棱镜」标签页（`sidebarRightTabs` + `sidebar.right.pane.tab`，会话内切模式，点一下即落盘）+ 会话头部「折跃棱镜」按钮（打开右栏页）。表单读 `GET /api/warp-prism/state`、写 `PUT /api/warp-prism/config`。

旧 `dsh-omp-mode` 子仓、`dsh-subagent-omp`、ptc 托管块、app.asar 一概不动。

## 安装

1. 在桌面端 profile `package.json` 加依赖并启用 bundle：
   ```json
   "dependencies": { "dsh-warp-prism": "link:/Volumes/Ext SSD/Documents/Development/dsh/dsh-warp-prism" }
   ```
   `dsh.profile.bundles` 追加 `"dsh-warp-prism"`。
2. 重启桌面端。状态目录 `~/.dsh/warp-prism/` 自动建出（`config.yml`/`agents.d/`）；之后设置页或右栏「折跃棱镜」改模式/加删苦力都**即时生效**，不用再重启。
3. 加苦力：设置页/右栏「折跃棱镜」→「添加」→ 选本机 CLI 即加（自动纳入 enabled 并热注册，**不用重启**）。名称可留空（跟 CLI 默认名），也可当场填或事后「重命名」。
4. 回滚：删上面两行，重启桌面端即回（本插件不写别处状态）。

**回滚 = 卸载即回**：`sessions.json` 等只躺在 `~/.dsh/warp-prism/`，删目录即清。

## 验证（实测步骤）

前置：桌面端已装本包并重启；会话选用 `折跃棱镜（透传/编排）` preset。

1. **转交全链路（omp）**：在折跃棱镜会话发一句话任务，DSH 经 `warp_worker`（worker=omp）转交；追问一句引用上文的，命中同一苦力会话（续轮）。检查 `~/.dsh/warp-prism/sessions.json` 有映射；**重启桌面端再追问，仍续轮**（持久化验证）。
2. **restrict dump**：透传模式下模型可见工具只剩 `warp_worker/ask_user_question`（切编排模式则全量）。
3. **模式热切**：在一个已开着的折跃棱镜会话里，从右栏「折跃棱镜」页（或设置页）把 `透传 → 编排`，不新开会话——**当前会话下一轮**即可直接干活（工具从 3 个变全量）。反向切回来同样即时。
4. **重复加苦力**：设置页/右栏点「添加」→ 再选一次 `OMP`，得到 `omp-2`；两个 `omp` 行都在，各自「测试」可独立连通。
5. **改名**：任一苦力点「重命名」，留空回落 CLI 默认名；改完即时生效。
6. **mock**：`npm test`（`node --test test/*.test.js`）覆盖 Config schema 五字段、行/文件合并、YAML 行号报错、答案提取、config 往返、唯一 id 分配、改名路由。

## resume 语义（已实测，打死不写死未测的）

| 苦力 | spawn | resume | 会话 id 来源 | 状态 |
|---|---|---|---|---|
| omp | `omp -p --mode json`（stdin 任务） | `omp -p --mode json --resume {session}` | JSONL 首行 `{"type":"session",…,"id"}` | ✅ 已测 |
| pi（扫描目录） | `pi -p --mode json` | 同上 + `--session {session}` | 同左 | ✅ 已测（需显式 `--model`，见下） |
| codex/kilo/claude（扫描目录） | 见 `lib/scan.js` 目录 | 见目录 | 见目录 | ⚠️ experimental 未实测 |

pi 注意：默认模型名会过期，必须显式 `--model`；`~/.pi/agent/auth.json` 的 key 不认，必须 `export OPENCODE_API_KEY=…`（`omp token opencode-go --raw` 可取）再启动桌面端。

## 布局

- `lib/index.js` — host：Config（手写 descriptor，零依赖）+ provider 注册（provider 名 = 苦力 id）+ `warp_worker` 分发工具 + HTTP API + 行/文件同源。
  `lib/schema.js` — Config 描述与校验（与真 schemastery 结构对拍，模块加载必不挂）。
- `lib/prompt.js` — preset 行插件：persona 一句话 + relay restrict。
- `lib/workers.js` — YAML 加载/校验（错误必带文件:行）+ 二进制探测。
- `lib/runner.js` — spawn/resume/答案提取（不限并发）。
- `lib/store.js` — `config.yml`/`sessions.json` 读写（旧 `maxConcurrency`/`broadcast_*` 键读到即忽略）。
- `lib/http.js` + `lib/client.js` — 设置页 API + 设置侧栏「折跃棱镜」表单（`settings.section`）。
- `lib/scan.js` — 本机 CLI 扫描目录（跟 orca 适配名单走 43 种：19 种 headless 已验证，24 种 `headless:false` 占位）+ 连通性测试。
