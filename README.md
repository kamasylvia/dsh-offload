# dsh-orchestration

DeepSeek Harness 双模式编排插件：DSH 当 UI 壳，活外包给本地 CLI 工头。

- **双模式**（设置页单选，默认传声筒）：传声筒下 preset 工具被 restrict 硬禁到只剩 `subagent_omp` + `subagent_foreman` + `ask_user_question`；编排模式下 DSH 可直接干活、拆子任务。
- **工头**：内置仅 `omp`（会话级绑定：首轮 spawn 取 JSONL session 行 id，后续 `--resume` 续轮）。其余 CLI（pi/codex/kilo/claude/自定义）用户自写 `agents.d/*.yml`，走 `subagent_foreman` 分发（`foreman` 参数选工头）。
- **记忆**：全在工头侧；DSH 只存 `sessions.json` 的 id 映射（原子写盘，重启还在）。
- **广播**：per-agent 开关默认全关。开→尝试经 agents 服务通知同会话其他 agent；无此 API 时记 `broadcast.log` 可审计，不伪造送达。
- **设置入口**：设置模态框侧栏「编排」（`settings.section` 挂载，同桌宠配置写法）。表单读 `GET /api/orchestration/state`、写 `PUT /api/orchestration/config`。旧 sidebar 独立面板已删（壳无此 slot，空白页根因）。

旧 `dsh-omp-mode` 子仓、`dsh-subagent-omp`、ptc 托管块、app.asar 一概不动。

## 安装

1. 在桌面端 profile `package.json` 加依赖并启用 bundle：
   ```json
   "dependencies": { "dsh-orchestration": "link:/Volumes/Ext SSD/Documents/Development/dsh/dsh-orchestration" }
   ```
   `dsh.profile.bundles` 追加 `"dsh-orchestration"`。
2. 重启桌面端。状态目录 `~/.dsh/orchestration/` 自动建出（`config.yml`/`agents.d/`）；设置页改插件行表单（模式/工头/广播/并发数）。
3. 自配工头：复制包内 `agents.d/samples/*.yml` 到 `~/.dsh/orchestration/agents.d/` 改名即用；在设置表单 `enabled` 加 id 后**重启**桌面端。
4. 回滚：删上面两行，重启桌面端即回（本插件不写别处状态）。

**回滚 = 卸载即回**：`sessions.json` 等只躺在 `~/.dsh/orchestration/`，删目录即清。

## 验证（实测步骤）

前置：桌面端已装本包并重启；会话选用 `Orchestration` preset。

1. **转交全链路（omp）**：在 Orchestration 会话发一句话任务，DSH 经 `subagent_omp` 转交；追问一句引用上文的，命中同一工头会话（续轮）。检查 `~/.dsh/orchestration/sessions.json` 有映射；**重启桌面端再追问，仍续轮**（持久化验证）。
2. **restrict dump**：传声筒模式下模型可见工具只剩 `subagent_omp/subagent_foreman/ask_user_question`（切编排模式则全量）。用设置页或 `config.yml` 切 `mode`，新会话生效。
3. **YAML 红线**：往 `agents.d/` 扔坏文件（如列表缩进错），桌面端日志报 `<文件>:<行>` 且 omp 派遣不受影响；修好重启。
4. **mock**：`npm test`（`node --test test/*.test.js`）覆盖 Config schema 六字段、行/文件合并、YAML 行号报错、答案提取、队列串行、config 往返。

## resume 语义（已实测，打死不写死未测的）

| 工头 | spawn | resume | 会话 id 来源 | 状态 |
|---|---|---|---|---|
| omp | `omp -p --mode json`（stdin 任务） | `omp -p --mode json --resume {session}` | JSONL 首行 `{"type":"session",…,"id"}` | ✅ 已测 |
| pi（样例） | `pi -p --mode json --model opencode-go/beam-free` | 同上 + `--session {session}` | 同左 | ✅ 已测（样例，需 `OPENCODE_API_KEY` 在环境） |
| codex/kilo/claude（样例） | 见各样例 | 见各样例 | 见各样例 | ⚠️ experimental 未实测 |

pi 注意：默认模型名会过期，必须显式 `--model`；`~/.pi/agent/auth.json` 的 key 不认，必须 `export OPENCODE_API_KEY=…`（`omp token opencode-go --raw` 可取）再启动桌面端。

## 布局

- `lib/index.js` — host：Config（手写 descriptor，零依赖）+ provider 注册（provider 名 = 工头 id）+ `subagent_foreman` 分发工具 + HTTP API + 广播 + 行/文件同源。
  `lib/schema.js` — Config 描述与校验（与真 schemastery 结构对拍，模块加载必不挂）。
- `lib/prompt.js` — preset 行插件：persona 一句话 + relay restrict。
- `lib/foremen.js` — YAML 加载/校验（错误必带文件:行）+ 二进制探测。
- `lib/runner.js` — spawn/resume/答案提取 + 每工头串行队列（maxConcurrency 可配）。
- `lib/store.js` — `config.yml`/`sessions.json`/`subscriptions.json` 读写。
- `lib/http.js` + `lib/client.js` — 设置页 API + 设置侧栏「编排」表单（`settings.section`）。
- `agents.d/samples/` — pi（已测）/codex/kilo/claude（experimental）。
