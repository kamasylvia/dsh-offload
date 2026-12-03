/**
 * Warp Prism preset 的 persona + 工具 restrict 叠加（preset 行 workers-prompt；persona
 * 经 agent.ctx 按会话覆盖，不全局注册）。
 *
 * - persona 静态双模式一句话（折跃优先，塔台模式为例外）。
 * - restrict 动态按 mode：relay 模式硬禁到只剩转交工具（模型想自干都没工具）；
 *   orchestrator 模式不限制（模型可直接干活 + 调子代理工具拆任务）。
 * - 每次同步都从 config.yml 实时读 mode（设置页切换新会话/工具刷新后生效）。
 * - 只碰 composedPreset === 'warp-prism' 的会话；dsh-omp-mode 子仓不动。
 *
 * @module dsh-warp-prism/prompt
 */

import { DEFAULT_CONFIG, readConfig, resolveStateDir } from './store.js';
import { debug } from './debug.js';

/** preset id（与 cordis.patch.yml 的 preset-warp-prism.config.id 必须一致）。 */
const PRESET_ID = 'warp-prism';

/** 折跃下模型可见的全部工具（交接系 + 提问；存在才留）。 */
const RELAY_TOOL_ALLOWLIST = Object.freeze([
  'warp_probe',
  'ask_user_question',
]);

/** preset 备注名（systemPrompt 段）。 */
function personaTextOf(config) {
  const r = { ...DEFAULT_CONFIG.review, ...(config?.review ?? {}) };
  return [
    '你是 DSH 折跃门：用户的活折跃给本地 CLI 探机（Probe：跑任务的命令行助手），DSH 只做映射与搬运。',
    '折跃模式 warp（默认）：收到用户消息直接用 warp_probe 把原话转交不自己干活；查历史也派转交任务。DSH 端模型建议用免费/本地/快速/小/便宜模型，思考强度越低越好（最好 off）——重活由探机承担。',
    '塔台模式 tower（设置页 mode=orchestrator）：DSH 当控制塔，负责拆解、计划与审核；所有消耗大量 token 的活（侦查、执行）都交给探机除非用户另有任务分派。多路复审默认关；设置页开启或本会话开关打开后，本轮只要派发过 warp_probe 就必须调用 warp_probe_review 闭环否则轮次会被硬门禁拦住。',
    `多路复审（lane = 已启用探机，≥${r.minValidLanes} 条有效 lane）：连续 ${r.cleanStreakClose} 轮 0 实际违反才闭环；≥${r.minVotes} 路同判才算实际违反（单路需塔台实测属实，修但不计数）；同根故障用 subagent 补位（原 lane 号 + b）；总轮次 ≤${r.maxRounds}；同类问题连续 ${r.staleRounds} 轮未消即停转人工。分歧逐项实测核验不按票数照单全修。`,
  ].join('\n');
}

function readConfigSafe() {
  try {
    return readConfig(resolveStateDir(''));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/** Reserved PTC transport name: restrict() throws when named. */
const RUN_CODE_NAME = 'run_code';

function safeDispose(dispose) {
  if (typeof dispose !== 'function') return;
  try {
    dispose();
  } catch {
    // 会话 teardown 时 scope 已展开，忽略。
  }
}

function safePreset(shadowCtx, agent) {
  try {
    return shadowCtx.agentPresets.composedPreset(agent.ctx);
  } catch {
    return null;
  }
}

function loggerOf(ctx) {
  const source = ctx?.logger;
  return {
    warn: (message) => {
      try {
        source?.warn?.(message);
      } catch {
        // 日志永不打断同步。
      }
    },
  };
}

/**
 * 行插件不声明顶层注入：persona 不再全局注册（会与其它 persona 插件撞
 * `deployment:persona-prefix`，且会泄漏到所有 preset），改为 warp-prism preset
 * 会话经 agent.ctx 覆盖（壳报错信息指明的正路）。
 */
export function apply(ctx, config = {}) {
  const relayPersonaEnabled = config.relayPersona ?? true;
  const logger = loggerOf(ctx);
  debug('prompt.apply', { relayPersonaEnabled });

  ctx.inject(['tools', 'agents', 'agentPresets'], (shadowCtx) => {
    try {
      const presetApi = shadowCtx.agentPresets;
      debug('prompt.presets.default', { defaultId: presetApi?.defaultId ?? null });
      const pending = presetApi?.list?.();
      if (pending && typeof pending.then === 'function') {
        pending
          .then((rows) => debug('prompt.presets.list', { rows: rows.map((r) => ({ id: r.id, name: r.name, broken: r.broken ?? null })) }))
          .catch((error) => debug('prompt.presets.error', { error: String(error?.message ?? error) }));
      }
    } catch (error) {
      debug('prompt.presets.error', { error: String(error?.message ?? error) });
    }
    const tracked = new Map();
    let disposed = false;
    let syncing = 0;
    let queue = Promise.resolve();
    let reloadTimer;

    const enqueue = (task) => {
      const run = queue.then(() => {
        if (disposed) return undefined;
        return task();
      });
      queue = run.catch(() => undefined);
      return run;
    };

    const withPresetKey = async (fn) => {
      const lease = await shadowCtx.agentPresets.acquireScope(PRESET_ID);
      try {
        if (disposed) return undefined;
        return await fn(lease.key);
      } finally {
        await lease[Symbol.asyncDispose]();
      }
    };

    const detachAgent = (agent) => {
      const entry = tracked.get(agent);
      if (entry === undefined) return;
      tracked.delete(agent);
      safeDispose(entry.restriction);
      entry.restriction = undefined;
      safeDispose(entry.persona);
      entry.persona = undefined;
    };

    const readMode = () => {
      try {
        return readConfig(resolveStateDir('')).mode;
      } catch {
        return 'relay';
      }
    };

    // 思考强度不碰：用户自己选（2026-12-02 删锁 low 逻辑）。

    const applyRestriction = (agent, entry) => {
      safeDispose(entry.restriction);
      entry.restriction = undefined;
      if (readMode() !== 'relay') return; // orchestrator：不限
      let names;
      try {
        names = new Set(shadowCtx.tools.definitions(agent).map((tool) => tool.name));
      } catch {
        return;
      }
      const allow = RELAY_TOOL_ALLOWLIST.filter((toolName) => toolName !== RUN_CODE_NAME && names.has(toolName));
      if (allow.length === 0) return;
      try {
        entry.restriction = agent.ctx.tools.restrict({ allow });
      } catch (error) {
        logger.warn(`warp-prism-prompt: restrict 失败: ${String(error?.message ?? error)}`);
      }
    };

    const ensurePersona = (agent, entry) => {
      if (!relayPersonaEnabled || entry.personaUnsupported) return;
      const text = personaTextOf(readConfigSafe());
      // 文案相同就不重建；mode/review 变了（watch 触发同步）就地换 persona。
      if (entry.persona !== undefined && entry.personaText === text) return;
      if (entry.personaText !== text) {
        safeDispose(entry.persona);
        entry.persona = undefined;
      }
      const sysPrompt = agent.ctx?.systemPrompt;
      if (!sysPrompt || typeof sysPrompt.section !== 'function') {
        entry.personaUnsupported = true;
        debug('prompt.persona-skipped', { reason: 'no agent.ctx.systemPrompt' });
        logger.warn('warp-prism-prompt: agent.ctx 无 systemPrompt，persona 未注入');
        return;
      }
      let order;
      try {
        order = sysPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX');
      } catch {
        order = undefined;
      }
      try {
        entry.persona = sysPrompt.section({
          name: 'deployment:persona-prefix',
          ...(order === undefined ? {} : { order }),
          text,
          interpolate: false,
        });
        entry.personaText = text;
      } catch (error) {
        entry.persona = undefined;
        logger.warn(`warp-prism-prompt: persona 注册失败: ${String(error?.message ?? error)}`);
      }
    };

    const syncAgentsWithKey = (agents, presetKey) => {
      if (disposed || presetKey === undefined) return;
      syncing++;
      try {
        for (const agent of agents) {
          if (disposed) return;
          if (shadowCtx.agentPresets.composedPreset(agent.ctx) !== PRESET_ID) {
            detachAgent(agent);
            continue;
          }
          let entry = tracked.get(agent);
          if (entry === undefined) {
            entry = { restriction: undefined, persona: undefined, cleanupRegistered: false };
            tracked.set(agent, entry);
          }
          if (!entry.cleanupRegistered) {
            entry.cleanupRegistered = true;
            try {
              agent.ctx.effect(() => () => {
                tracked.delete(agent);
              }, 'warp-prism-prompt.agent-cleanup');
            } catch {
              detachAgent(agent);
              continue;
            }
          }
          applyRestriction(agent, entry);
          ensurePersona(agent, entry);
        }
      } finally {
        syncing--;
      }
    };

    shadowCtx.on('agent/created', async ({ agent }) => {
      debug('prompt.agent/created', { preset: safePreset(shadowCtx, agent) });
      await enqueue(() => withPresetKey((key) => syncAgentsWithKey([agent], key)));
    });

    shadowCtx.on('session/event', (session, event) => {
      if (disposed || event?.type !== 'agent-preset/selected') return;
      let agent;
      try {
        agent = shadowCtx.agents.get(session.id);
      } catch {
        return;
      }
      if (agent === undefined) return;
      if (shadowCtx.agentPresets.composedPreset(agent.ctx) !== PRESET_ID) {
        syncing++;
        try {
          detachAgent(agent);
        } finally {
          syncing--;
        }
        return;
      }
      void enqueue(() => withPresetKey((key) => syncAgentsWithKey([agent], key))).catch((error) => {
        shadowCtx.logger.warn(`warp-prism-prompt: 预设切换同步失败: ${String(error?.message ?? error)}`);
      });
    });

    let changeScheduled = false;
    shadowCtx.on('tools/change', () => {
      if (disposed || syncing > 0 || tracked.size === 0 || changeScheduled) return;
      changeScheduled = true;
      queueMicrotask(() => {
        changeScheduled = false;
        if (disposed || tracked.size === 0) return;
        syncing++;
        let remaining = [];
        try {
          for (const agent of [...tracked.keys()]) {
            if (shadowCtx.agentPresets.composedPreset(agent.ctx) !== PRESET_ID) detachAgent(agent);
            else remaining.push(agent);
          }
        } finally {
          syncing--;
        }
        if (remaining.length === 0) return;
        void enqueue(() => withPresetKey((key) => syncAgentsWithKey(remaining, key))).catch((error) => {
          shadowCtx.logger.warn(`warp-prism-prompt: tools/change 同步失败: ${String(error?.message ?? error)}`);
        });
      });
    });

    shadowCtx.on('agent/disposed', ({ agent }) => {
      syncing++;
      try {
        detachAgent(agent);
      } finally {
        syncing--;
      }
    });

    shadowCtx.effect(() => () => {
      disposed = true;
      syncing++;
      try {
        for (const agent of [...tracked.keys()]) detachAgent(agent);
      } finally {
        syncing--;
      }
    }, 'warp-prism-prompt.shadow-cleanup');

    /**
     * 模式热切：watch config.yml，设置页改 mode 后就地对每个活跃 warp-prism 会话
     * 重算 restrict + persona + 思考强度（restrict 的 disposer 换新，旧的即撤）。
     * 不 watch 的话只能等下一次 tools/change 或新会话，切了等于没切。
     */
    try {
      const { watch } = process.getBuiltinModule('node:fs');
      const { join } = process.getBuiltinModule('node:path');
      const file = join(resolveStateDir(''), 'config.yml');
      const watcher = watch(file, { persistent: false }, () => {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          if (disposed || tracked.size === 0) return;
          let remaining = [];
          syncing++;
          try {
            for (const agent of [...tracked.keys()]) {
              if (shadowCtx.agentPresets.composedPreset(agent.ctx) !== PRESET_ID) detachAgent(agent);
              else remaining.push(agent);
            }
          } catch {
            // agentPresets 查询失败：这轮跳过，下轮再说。
          } finally {
            syncing--;
          }
          if (remaining.length === 0) return;
          void enqueue(() => withPresetKey((key) => syncAgentsWithKey(remaining, key))).catch((error) => {
            shadowCtx.logger.warn(`warp-prism-prompt: 模式热切同步失败: ${String(error?.message ?? error)}`);
          });
        }, 120);
      });
      watcher.unref?.();
      shadowCtx.effect(() => () => {
        clearTimeout(reloadTimer);
        try {
          watcher.close();
        } catch {
          // 已关闭。
        }
      }, 'warp-prism-prompt.config-watch');
    } catch {
      // 无 fs.watch 或文件不存在：模式切换退化为下次会话生效。
    }

    // 启动时已存在的会话（apply 内永不同步 acquireScope）。
    queueMicrotask(() => {
      if (disposed) return;
      let live = [];
      try {
        live = shadowCtx.agents.list().filter(
          (agent) => shadowCtx.agentPresets.composedPreset(agent.ctx) === PRESET_ID,
        );
      } catch {
        return;
      }
      if (live.length === 0) return;
      void enqueue(() => withPresetKey((key) => syncAgentsWithKey(live, key))).catch((error) => {
        shadowCtx.logger.warn(`warp-prism-prompt: 存量会话附加失败: ${String(error?.message ?? error)}`);
      });
    });
  });
}
