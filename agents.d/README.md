# agents.d

自配工头目录（运行时）：`~/.dsh/orchestration/agents.d/*.yml`。

- 包内 `samples/` 只放**模板**，复制出去改名即用（不要直接启用 samples 目录）。
- 字段：`id/displayName/command/spawnArgs` 必填；`resumeArgs`（须含 `{session}` 占位，不写=无续轮，每次新会话）；`sessionIdPattern`（缺省匹配 omp/pi 系 JSONL session 行）；`answerSelector`（缺省 `agent_end`）；`env`；`probeArgs`（缺省 `--version`）。
- `experimental: true` = resume/答案语义未经实测；跑通再删。
- YAML 解析失败**必须**指明文件+行，不静默跳过；错一个文件只记 `loadErrors`，不影响其他工头。
