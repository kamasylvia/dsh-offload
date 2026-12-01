/**
 * Foremen preset 的 persona + 工具 restrict 叠加（preset 行 foremen-prompt；persona
 * 经 agent.ctx 按会话覆盖，不全局注册）。
 *
 * - persona 静态双模式一句话（透传优先，编排模式为例外）。
 * - restrict 动态按 mode：relay 模式硬禁到只剩转交工具（模型想自干都没工具）；
 *   orchestrator 模式不限制（模型可直接干活 + 调子代理工具拆任务）。
 * - 每次同步都从 config.yml 实时读 mode（设置页切换新会话/工具刷新后生效）。
 * - 只碰 composedPreset === 'offload' 的会话；dsh-omp-mode 子仓不动。
 *
 * @module dsh-offload/prompt
 */

import { readConfig, resolveStateDir } from './store.js';
import { debug } from './debug.js';

/** preset id（与 cordis.patch.yml 的 preset-offload.config.id 必须一致）。 */
const PRESET_ID = 'offload';

/** 透传下模型可见的全部工具（交接系 + 提问；存在才留）。 */
const RELAY_TOOL_ALLOWLIST = Object.freeze([
  'subagent_omp',
  'subagent_foreman',
  'ask_user_question',
]);

/** 预设备注名（systemPrompt 段）。 */
const PERSONA_TEXT = [
  '你是 DSH 工头壳：用户的活外包给本地 CLI 工头，DSH 只做映射与搬运。',
  '透传模式（默认）：收到用户消息直接用 subagent_<工头>/subagent_foreman 把原话转交，不自己干活；查历史也派转交任务。',
  '编排模式（设置页 mode=orchestrator）：可直接干活，也可用子代理工具拆任务。',
].join('\n');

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
 * `deployment:persona-prefix`，且会泄漏到所有 preset），改为 foremen preset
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

    /**
     * 透传模式锁思考强度为 low：DSH 只是壳，不值得花推理预算。
     * 编排模式不碰（用户自己选）。
     *
     * 只改 reasoningEffort，不碰 provider/model；`agent.model.select()` 要求在
     * 步骤准备之前调用，所以放在 agent 创建时一次性设定。
     */
    const applyEffortLock = (agent, entry) => {
      // 编排模式：若之前锁过，恢复用户原来选的强度。
      if (readMode() !== 'relay') {
        if (entry.effortLocked === true && entry.previousEffort !== undefined) {
          restoreEffort(agent, entry.previousEffort);
        }
        entry.effortLocked = false;
        return;
      }
      if (entry.effortLocked === true) return; // 已锁，避免每轮重复 select
      try {
        const current = agent.model?.current?.();
        if (!current || typeof agent.model?.select !== 'function') {
          debug('prompt.effort-unsupported', { reason: 'no agent.model.select' });
          return;
        }
        entry.previousEffort = current.reasoningEffort;
        agent.model.select({ ...current, reasoningEffort: 'low' });
        entry.effortLocked = true;
        debug('prompt.effort-locked', { from: current.reasoningEffort ?? null, provider: current.provider, model: current.model });
      } catch (error) {
        logger.warn(`foremen-prompt: 锁思考强度失败: ${String(error?.message ?? error)}`);
      }
    };

    /** 恢复透传前用户选的强度（省略 = 交回 adapter 默认）。 */
    const restoreEffort = (agent, previousEffort) => {
      try {
        const current = agent.model?.current?.();
        if (!current || typeof agent.model?.select !== 'function') return;
        const next = { provider: current.provider, model: current.model };
        if (previousEffort !== undefined) next.reasoningEffort = previousEffort;
        agent.model.select(next);
        debug('prompt.effort-restored', { to: previousEffort ?? null });
      } catch (error) {
        logger.warn(`foremen-prompt: 恢复思考强度失败: ${String(error?.message ?? error)}`);
      }
    };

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
        logger.warn(`foremen-prompt: restrict 失败: ${String(error?.message ?? error)}`);
      }
    };

    const ensurePersona = (agent, entry) => {
      if (!relayPersonaEnabled || entry.persona !== undefined || entry.personaUnsupported) return;
      const sysPrompt = agent.ctx?.systemPrompt;
      if (!sysPrompt || typeof sysPrompt.section !== 'function') {
        entry.personaUnsupported = true;
        debug('prompt.persona-skipped', { reason: 'no agent.ctx.systemPrompt' });
        logger.warn('foremen-prompt: agent.ctx 无 systemPrompt，persona 未注入');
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
          text: PERSONA_TEXT,
          interpolate: false,
        });
      } catch (error) {
        entry.persona = undefined;
        logger.warn(`foremen-prompt: persona 注册失败: ${String(error?.message ?? error)}`);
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
              }, 'foremen-prompt.agent-cleanup');
            } catch {
              detachAgent(agent);
              continue;
            }
          }
          applyRestriction(agent, entry);
          ensurePersona(agent, entry);
          applyEffortLock(agent, entry);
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
        shadowCtx.logger.warn(`foremen-prompt: 预设切换同步失败: ${String(error?.message ?? error)}`);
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
          shadowCtx.logger.warn(`foremen-prompt: tools/change 同步失败: ${String(error?.message ?? error)}`);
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
    }, 'foremen-prompt.shadow-cleanup');

    /**
     * 模式热切：watch config.yml，设置页改 mode 后就地对每个活跃 foremen 会话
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
            shadowCtx.logger.warn(`foremen-prompt: 模式热切同步失败: ${String(error?.message ?? error)}`);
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
      }, 'foremen-prompt.config-watch');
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
        shadowCtx.logger.warn(`foremen-prompt: 存量会话附加失败: ${String(error?.message ?? error)}`);
      });
    });
  });
}
