/**
 * dsh-orchestration 设置页（浏览器半）：模式单选 + 工头多选 + 广播开关 + 并发数。
 * 抄 dsh-preset-editor 的 sidebar.panellist 挂载写法；读写 /api/orchestration/*。
 */
window.__ModuleLoader__.load({
  id: 'dsh-orchestration',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    var React = require('react');

    var NS = 'orchestration';
    var PANEL_ID = 'orchestration';
    var STATE_API = '/api/orchestration/state';
    var CONFIG_API = '/api/orchestration/config';

    var COPY = {
      nav: '编排',
      title: '编排（传声筒 / Orchestrator）',
      intro: 'DSH 当 UI 壳，活外包给本地 CLI 工头。模式默认传声筒；工头多选；广播默认全关。启用列表变更需重启桌面端；模式/并发数即时生效。',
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
      broadcastHint: '开→进度摘要发给同会话其他 agent；关→只汇报上级。',
      concurrency: '单工头并发数',
      concurrencyHint: '默认 1（串行，防本地单会话引擎过载）。',
      sessions: '已绑定会话映射',
      loadErrors: 'YAML 加载错误',
      restartNote: '注意：增减启用的工头后需重启桌面端；其余项即时生效。',
      customDoc: '自配工头：~/.dsh/orchestration/agents.d/*.yml（见包内 agents.d 样例）。',
    };
    var t = function (key) { return COPY[key] ?? key; };

    function useStateApi() {
      var state = React.useState({ phase: 'loading' });
      var load = React.useCallback(function () {
        state.phase = 'loading';
        fetch(STATE_API, { headers: { accept: 'application/json' } }).then(function (resp) {
          return resp.json().then(function (data) {
            if (!resp.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + resp.status));
            state.phase = 'ready';
            state.data = data;
            state.draft = {
              mode: data.mode,
              enabled: data.enabled.slice(),
              broadcast: Object.assign({}, data.broadcast),
              maxConcurrency: data.maxConcurrency,
            };
            state.message = '';
          });
        }).catch(function (error) {
          state.phase = 'error';
          state.error = String((error && error.message) || error);
        });
      }, []);
      if (state.phase === 'loading' && !state.started) {
        state.started = true;
        load();
      }
      return [state, load];
    }

    function Btn(props) {
      return React.createElement('button', {
        type: 'button',
        disabled: props.disabled,
        onClick: props.onClick,
        style: { padding: '4px 12px', cursor: props.disabled ? 'default' : 'pointer' },
      }, props.children);
    }

    function MainPanel() {
      var pair = useStateApi();
      var state = pair[0];
      var load = pair[1];
      var [, force] = React.useReducer(function (x) { return x + 1; }, 0);

      if (state.phase === 'loading') {
        return React.createElement('div', null, t('loading'));
      }
      if (state.phase === 'error') {
        return React.createElement('div', null,
          React.createElement('strong', null, t('loadFailed')),
          React.createElement('p', null, state.error),
          React.createElement(Btn, { onClick: function () { state.started = false; load(); force(); } }, t('retry')));
      }

      var data = state.data;
      var draft = state.draft;

      function toggleEnabled(id, on) {
        var next = draft.enabled.filter(function (x) { return x !== id; });
        if (on) next.push(id);
        draft.enabled = next;
        force();
      }
      function toggleBroadcast(id, on) {
        draft.broadcast[id] = on;
        force();
      }

      function save() {
        state.message = t('saving');
        force();
        fetch(CONFIG_API, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-dsh-orchestration-action': '1' },
          body: JSON.stringify(draft),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            state.data.mode = payload.config.mode;
            state.message = t('saved');
            force();
          });
        }).catch(function (error) {
          state.message = t('saveFailed') + ': ' + String((error && error.message) || error);
          force();
        });
      }

      var foremanRows = (data.foremen || []).map(function (f) {
        var checked = draft.enabled.indexOf(f.id) >= 0;
        var status = f.ok === true ? t('statusOk') + (f.version ? ' · ' + f.version : '')
          : f.ok === false ? t('statusBad') + (f.version ? ' · ' + f.version : '')
          : t('statusUnknown');
        return React.createElement('div', { key: f.id, style: { margin: '6px 0', padding: '6px', border: '1px solid #ccc' } },
          React.createElement('label', null,
            React.createElement('input', { type: 'checkbox', checked: checked, onChange: function (e) { toggleEnabled(f.id, e.target.checked); } }),
            ' ', f.displayName || f.id, ' (', f.id, ')',
            ' [', f.source === 'builtin' ? t('builtin') : t('custom'), ']',
            f.experimental ? ' [' + t('experimental') + ']' : ''),
          React.createElement('div', null, t('statusOk') === status ? status : status),
          React.createElement('label', { title: t('broadcastHint') },
            React.createElement('input', { type: 'checkbox', checked: draft.broadcast[f.id] === true, onChange: function (e) { toggleBroadcast(f.id, e.target.checked); } }),
            ' ', t('broadcast')));
      });

      return React.createElement('div', { style: { padding: '8px' } },
        React.createElement('h2', null, t('title')),
        React.createElement('p', null, t('intro')),
        React.createElement('fieldset', null,
          React.createElement('legend', null, t('mode')),
          React.createElement('label', null,
            React.createElement('input', { type: 'radio', name: 'mode', checked: draft.mode === 'relay', onChange: function () { draft.mode = 'relay'; force(); } }),
            ' ', t('relay'), ' — ', t('relayHint')),
          React.createElement('br', null),
          React.createElement('label', null,
            React.createElement('input', { type: 'radio', name: 'mode', checked: draft.mode === 'orchestrator', onChange: function () { draft.mode = 'orchestrator'; force(); } }),
            ' ', t('orchestrator'), ' — ', t('orchestratorHint'))),
        React.createElement('fieldset', null,
          React.createElement('legend', null, t('foremen')),
          foremanRows),
        React.createElement('label', { title: t('concurrencyHint') }, t('concurrency') + ': ',
          React.createElement('input', {
            type: 'number', min: 1, max: 8, value: draft.maxConcurrency,
            onChange: function (e) { draft.maxConcurrency = Number(e.target.value) || 1; force(); },
          })),
        React.createElement('div', { style: { marginTop: 8 } },
          React.createElement(Btn, { onClick: save }, t('save')),
          state.message ? React.createElement('span', { style: { marginLeft: 8 } }, state.message) : null),
        React.createElement('p', null, t('restartNote')),
        React.createElement('p', null, t('customDoc')),
        React.createElement('p', null, t('sessions') + ': ' + (data.sessions ?? 0)),
        (data.loadErrors && data.loadErrors.length > 0)
          ? React.createElement('div', null,
              React.createElement('strong', null, t('loadErrors')),
              React.createElement('ul', null, data.loadErrors.map(function (e, i) {
                return React.createElement('li', { key: i }, e);
              })))
          : null);
    }

    function SidebarIcon() {
      return React.createElement('span', { title: t('nav'), style: { display: 'inline-flex', width: 16, height: 16 } },
        React.createElement('svg', { width: 16, height: 16, viewBox: '0 0 36 36' },
          React.createElement('rect', { x: 4, y: 13, width: 12, height: 10, rx: 2, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
          React.createElement('rect', { x: 20, y: 4, width: 12, height: 10, rx: 2, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
          React.createElement('rect', { x: 20, y: 22, width: 12, height: 10, rx: 2, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 })));
    }

    function injectCss() {
      if (typeof document === 'undefined') return;
      var tagId = 'dsh-orchestration/client.css';
      if (document.querySelector('style[data-plugin-css="' + tagId + '"]')) return;
      var tag = document.createElement('style');
      tag.dataset.plugin = 'dsh-orchestration';
      tag.dataset.pluginCss = tagId;
      tag.textContent = '.orch_root fieldset{margin:8px 0}';
      document.head.appendChild(tag);
    }

    var inject = ['slots'];
    function apply(ctx) {
      injectCss();
      if (!ctx.slots) return;
      try {
        ctx.slots.inject('main', function () {
          return ctx.slots.inject('sidebar.panellist', function () {
            var stopMain = ctx.slots.register({
              name: 'main',
              key: PANEL_ID,
              inject: function () { return { t: t }; },
            }, MainPanel);
            var stopIcon = ctx.slots.register({
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 33,
              label: function () { return t('nav'); },
              locale: NS,
            }, SidebarIcon);
            return function () { stopIcon(); stopMain(); };
          });
        });
      } catch (_) {
        // 无侧栏座的旧壳：不挂设置页，config.yml 兜底可用。
      }
    }
    exports.apply = apply;
    exports.inject = inject;
    exports.MainPanel = MainPanel;
    exports.SidebarIcon = SidebarIcon;
    return module.exports;
  },
});
