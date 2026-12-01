/**
 * dsh-orchestration 设置页：设置模态框侧栏「编排」入口（抄 dsh-pet 的
 * settings.section 挂法），表单读写自家 HTTP API。
 * 样式抄 dsh-pet-cfg__ 体系（--dsw-alias-* token，深浅色通吃）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-orchestration',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var react = require('react');
    var useState = react.useState;
    var useEffect = react.useEffect;
    var useCallback = react.useCallback;
    var h = react.createElement;

    var NS = 'orchestration';
    var STATE_API = '/api/orchestration/state';
    var CONFIG_API = '/api/orchestration/config';

    var CSS = [
      '.orch__wrap{display:flex;flex-direction:column;gap:12px;padding:4px 2px;max-width:640px}',
      '.orch__title{display:flex;align-items:center;gap:6px;margin:0;font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.orch__note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__card{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:transparent}',
      '.orch__flabel{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.orch__radio{display:flex;gap:8px;align-items:flex-start;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.orch__radio input{margin-top:3px;flex:none}',
      '.orch__radio small{display:block;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__foreman{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.orch__toggle{display:flex;align-items:center;gap:6px;min-width:0;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.orch__row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}',
      '.orch__inp{box-sizing:border-box;width:64px;min-height:28px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}',
      '.orch__btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 14px;font:inherit;font-size:12px;line-height:20px;cursor:pointer;white-space:nowrap}',
      '.orch__btn:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary)}',
      '.orch__msg{margin-left:4px;font-size:12px;color:var(--dsw-alias-state-success-primary)}',
      '.orch__path{font-size:12px;line-height:18px;word-break:break-all;user-select:text;color:var(--dsw-alias-label-secondary)}',
      '.orch__err{padding:8px;color:#c00}',
    ].join('\n');

    var zh = {
      nav: '编排',
      title: '编排（传声筒 / Orchestrator）',
      intro: 'DSH 当 UI 壳，活外包给本地 CLI 工头。enabled 增减需重启桌面端，其余即时。',
      loading: '加载中…',
      loadFailed: '读取编排状态失败',
      retry: '重试',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败',
      mode: '模式',
      relay: '传声筒（默认）',
      relayHint: 'DSH 只记映射 + 搬运，工具硬禁到只剩转交系。',
      orchestrator: '编排者',
      orchestratorHint: 'DSH 可直接干活，用子代理工具拆任务。',
      foremen: '工头（多选）',
      statusOk: '可用',
      statusBad: '不可用',
      statusUnknown: '未知',
      experimental: 'experimental（未实测）',
      builtin: '内置',
      custom: '自配',
      broadcast: '广播',
      broadcastHint: '开→进度摘要记 broadcast.log，可审计；关→只汇报上级。',
      concurrency: '单工头并发数',
      concurrencyHint: '默认 1（串行，防本地单会话引擎过载）。',
      sessions: '已绑定会话映射',
      loadErrors: 'YAML 加载错误',
      customDoc: '自配工头：~/.dsh/orchestration/agents.d/*.yml（包内 agents.d/samples 有模板）。',
    };
    var en = {
      nav: 'Orchestration',
      title: 'Orchestration (relay / orchestrator)',
      intro: 'DSH as UI shell; work goes to local CLI foremen. Restart desktop after changing enabled.',
      loading: 'Loading…',
      loadFailed: 'Failed to load orchestration state',
      retry: 'Retry',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed',
      mode: 'Mode',
      relay: 'Relay (default)',
      relayHint: 'DSH only maps and ferries; tools restricted to handoff.',
      orchestrator: 'Orchestrator',
      orchestratorHint: 'DSH works directly and delegates subtasks.',
      foremen: 'Foremen',
      statusOk: 'ok',
      statusBad: 'unavailable',
      statusUnknown: 'unknown',
      experimental: 'experimental (unverified)',
      builtin: 'builtin',
      custom: 'custom',
      broadcast: 'Broadcast',
      broadcastHint: 'On: progress goes to broadcast.log for audit; off: report to parent only.',
      concurrency: 'Concurrency per foreman',
      concurrencyHint: 'Default 1 (serial, protects single-session local engines).',
      sessions: 'Bound session mappings',
      loadErrors: 'YAML load errors',
      customDoc: 'Custom foremen: ~/.dsh/orchestration/agents.d/*.yml (templates in agents.d/samples).',
    };

    function SectionBody(props) {
      var t = props.t;
      var pair = useState({ phase: 'loading' });
      var state = pair[0];
      var setState = pair[1];

      var load = useCallback(function () {
        fetch(STATE_API, { headers: { accept: 'application/json' } }).then(function (resp) {
          return resp.json().then(function (data) {
            if (!resp.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + resp.status));
            setState({
              phase: 'ready',
              data: data,
              draft: {
                mode: data.mode,
                enabled: data.enabled.slice(),
                broadcast: Object.assign({}, data.broadcast),
                maxConcurrency: data.maxConcurrency,
              },
              message: '',
            });
          });
        }).catch(function (error) {
          setState({ phase: 'error', error: String((error && error.message) || error) });
        });
      }, []);

      useEffect(function () {
        var cancelled = false;
        load();
        return function () { cancelled = true; };
      }, [load]);

      function refresh() {
        setState(Object.assign({}, state));
      }
      if (state.phase === 'loading') return h('p', { className: 'orch__note' }, t('loading'));
      if (state.phase === 'error') {
        return h('div', { className: 'orch__wrap' },
          h('p', { className: 'orch__note' }, t('loadFailed') + ': ' + state.error),
          h('button', { type: 'button', className: 'orch__btn', onClick: function () { setState({ phase: 'loading' }); load(); } }, t('retry')));
      }

      var data = state.data;
      var draft = state.draft;

      function toggleEnabled(id, on) {
        draft.enabled = draft.enabled.filter(function (x) { return x !== id; });
        if (on) draft.enabled.push(id);
        refresh();
      }
      function toggleBroadcast(id, on) {
        draft.broadcast[id] = on;
        refresh();
      }
      function save() {
        setState(Object.assign({}, state, { message: t('saving') }));
        fetch(CONFIG_API, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-dsh-orchestration-action': '1' },
          body: JSON.stringify(draft),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            setState(Object.assign({}, state, { message: t('saved') + '（enabled 变更需重启）' }));
          });
        }).catch(function (error) {
          setState(Object.assign({}, state, { message: t('saveFailed') + ': ' + String((error && error.message) || error) }));
        });
      }

      var foremanRows = (data.foremen || []).map(function (f) {
        var checked = draft.enabled.indexOf(f.id) >= 0;
        var status = f.ok === true ? t('statusOk') + (f.version ? ' · ' + f.version : '')
          : f.ok === false ? t('statusBad') + (f.version ? ' · ' + f.version : '')
          : t('statusUnknown');
        return h('div', { key: f.id, className: 'orch__foreman' },
          h('label', { className: 'orch__toggle' },
            h('input', { type: 'checkbox', checked: checked, onChange: function (e) { toggleEnabled(f.id, e.target.checked); } }),
            ' ', f.displayName || f.id, ' (', f.id, ')',
            ' [', f.source === 'builtin' ? t('builtin') : t('custom'), ']',
            f.experimental ? ' [' + t('experimental') + ']' : ''),
          h('div', { className: 'orch__status' }, status),
          h('label', { className: 'orch__toggle', title: t('broadcastHint') },
            h('input', { type: 'checkbox', checked: draft.broadcast[f.id] === true, onChange: function (e) { toggleBroadcast(f.id, e.target.checked); } }),
            ' ', t('broadcast')));
      });

      return h('div', { className: 'orch__wrap' },
        h('h2', { className: 'orch__title' }, t('title')),
        h('p', { className: 'orch__note' }, t('intro')),
        h('div', { className: 'orch__card', role: 'group', 'aria-label': t('mode') },
          h('span', { className: 'orch__flabel' }, t('mode')),
          h('label', { className: 'orch__radio' },
            h('input', { type: 'radio', name: 'orch-mode', checked: draft.mode === 'relay', onChange: function () { draft.mode = 'relay'; refresh(); } }),
            h('span', null, t('relay'), h('small', null, t('relayHint')))),
          h('label', { className: 'orch__radio' },
            h('input', { type: 'radio', name: 'orch-mode', checked: draft.mode === 'orchestrator', onChange: function () { draft.mode = 'orchestrator'; refresh(); } }),
            h('span', null, t('orchestrator'), h('small', null, t('orchestratorHint'))))),
        h('div', { className: 'orch__card', role: 'group', 'aria-label': t('foremen') },
          h('span', { className: 'orch__flabel' }, t('foremen')),
          foremanRows,
          h('label', { className: 'orch__toggle', title: t('concurrencyHint') },
            t('concurrency') + ': ',
            h('input', {
              type: 'number', min: 1, max: 8, value: draft.maxConcurrency, className: 'orch__inp',
              onChange: function (e) { draft.maxConcurrency = Number(e.target.value) || 1; refresh(); },
            }))),
        h('div', { className: 'orch__row' },
          h('button', { type: 'button', className: 'orch__btn', onClick: save }, t('save')),
          state.message ? h('span', { className: 'orch__msg' }, state.message) : null),
        h('p', { className: 'orch__path' }, t('customDoc')),
        h('p', { className: 'orch__note' }, t('sessions') + ': ' + (data.sessions ?? 0)),
        (data.loadErrors && data.loadErrors.length > 0)
          ? h('div', { className: 'orch__card' },
            h('span', { className: 'orch__flabel' }, t('loadErrors')),
            h('ul', null, data.loadErrors.map(function (e, i) {
              return h('li', { key: i }, e);
            })))
          : null);
    }

    /** 错误可见外壳：渲染抛错时显示红字而不是空白（空白无法定位）。 */
    function Section(props) {
      try {
        return SectionBody(props);
      } catch (error) {
        return h('div', { className: 'orch__err' },
          h('strong', null, '编排设置页渲染失败'),
          h('p', null, String((error && error.message) || error)));
      }
    }

    function injectCss() {
      if (typeof document === 'undefined') return;
      var tagId = 'dsh-orchestration/client.css';
      if (document.querySelector('style[data-plugin-css="' + tagId + '"]')) return;
      var tag = document.createElement('style');
      tag.dataset.plugin = 'dsh-orchestration';
      tag.dataset.pluginCss = tagId;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    var inject = ['slots', 'locale'];
    function apply(ctx) {
      injectCss();
      try {
        var dispose = ctx.locale.register(NS, { zh: zh, en: en });
        if (typeof dispose === 'function') ctx.effect(function () { return dispose; }, 'orchestration: locale');
      } catch (_) { /* 无 locale：下方 t 回退中文硬编码 */ }
      var t;
      try {
        t = ctx.locale.bind ? ctx.locale.bind(NS) : function (k) { return zh[k] || k; };
      } catch (_) {
        t = function (k) { return zh[k] || k; };
      }
      // 抄 dsh-pet：settings.section 用 generator + yield 注册。
      try {
        ctx.slots.inject('settings.section', function* () {
          yield ctx.slots.register({
            name: 'settings.section',
            id: 'orchestration',
            order: 31,
            label: function () { try { return t('nav'); } catch (_) { return '编排'; } },
            inject: function () { return { t: t }; },
          }, Section);
        });
      } catch (_) {
        // 无 settings.section 座：设置入口挂不上，不打断插件（config.yml 兜底仍可用）。
      }
    }
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
