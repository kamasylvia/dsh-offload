# agents.d

自配工头目录（运行时）：`~/.dsh/offload/agents.d/*.yml`。

- 包内 `samples/` 只放**模板**，复制出去改名即用（不要直接启用 samples 目录）。
- 页面上加苦力不用手写 YAML：设置页/右栏「外包」→「重新扫描」→ 下拉选 CLI 即可。
- **同一 CLI 可加多次**（多个 omp 各走独立会话）：第二个自动命名 `omp-2`，以此类推；也可手写多份 YAML 用不同 `id` + 同一 `command`。
- 改完的 YAML **即时生效**（文件热加载），不用重启桌面端。
- 字段：`id/displayName/command/spawnArgs` 必填；`resumeArgs`（须含 `{session}` 占位，不写=无续轮，每次新会话）；`sessionIdPattern`（缺省匹配 omp/pi 系 JSONL session 行）；`answerSelector`（缺省 `agent_end`）；`env`；`probeArgs`（缺省 `--version`）。
- `experimental: true` = resume/答案语义未经实测；跑通再删。
- YAML 解析失败**必须**指明文件+行，不静默跳过；错一个文件只记 `loadErrors`，不影响其他工头。
