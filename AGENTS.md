# dsh-warp-prism — 项目约定

## 项目记忆：GitHub issues（issues-as-memory）

本仓有远程仓（`kamasylvia/dsh-warp-prism`），项目记忆、进度、计划的唯一事实源 = GitHub issues。

- **Ledger**：`Development ledger`（已置顶/pin，#1）。正文只做精选索引：活跃 backlog 链接 + 一行一条的重要教训（带归属 issue 链接）。
- **新工作 issue 先行**：先开 issue 再动手；一个 issue 一个主题。正文结构：
  - 顶部引用行概览
  - `## Goal`（可勾选清单）
  - `## Status`（现状 + 日期）
  - `## Acceptance`（checkbox 验收标准）
  - `## References`（文件/外部资料）
- **方案演进 = 编辑 issue 正文**，保持与最新设计一致；被取代的草稿加状态注记。
- **教训以评论贴到归属 issue 下**：蒸馏过、带实测数字的结论，不放原始日志。
- **commit 关联**：`Fixes #N` / `Closes #N`（默认分支自动关闭）/ `Refs #N`。
- **agent 自管理**：`gh issue ...` / `gh issue comment ...` 属日常开发循环，无需逐次授权。
- 本地 `TODO.md` / `LESSONS.md` 在本仓退役；新内容一律进 issues。

## 代码约定

- 统一术语 **probe / 探机**（星灵风：探机即跑任务的本地 CLI 助手；代码标识 worker/probe 混用过渡中，详见 issue；不再使用 foreman / 工头、苦力；CHANGELOG 历史条目除外）。
- 配置键：`proxyWorkers` / `modelWorkers` / `effortWorkers` / `defaultWorker` / `order`（旧键不兼容）。
- 工具契约：`warp_worker`，参数 `worker`。
- 状态目录：`$DSH_HOME/warp-prism`；会话目录 `worker-sessions/`。
- 测试：`npm test`（node:test）。改动提交前必须绿。
- 配置写盘只在 `lib/store.js`；`config.yml` 是唯一事实源，改动即时热加载。

## 提交

- Conventional Commits，subject ≤72 字符，body 说明 what + why；破坏性变更标 `BREAKING CHANGE:`。
- 相关变更合并为一个提交，禁止空提交/wip。
