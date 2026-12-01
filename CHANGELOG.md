# Changelog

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
