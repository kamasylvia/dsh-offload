/**
 * dsh-warp-prism 设置页 + 右栏面板。
 *
 * 两处挂同一个 Section（同一份 draft/state 逻辑）：
 * - `settings.section`：设置模态框侧栏「折跃棱镜」页（全量配置）。
 * - `sidebarRightTabs` + `sidebar.right.pane.tab`：右栏「折跃棱镜」标签页，随会话
 *   可用，切模式不用开设置（热切入口）。宿主无此座时静默跳过。
 *
 * 视觉抄 DSH 原生设置页范式：分组卡片（16px 圆角 / layer-3 底）+ 设置行
 * （左标题说明、右控件、发丝分隔）+ 原生 token 开关，深浅色通吃。
 */
window.__ModuleLoader__.load({
  id: 'dsh-warp-prism',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var react = require('react');
    var useState = react.useState;
    var useEffect = react.useEffect;
    var useCallback = react.useCallback;
    var h = react.createElement;

    var NS = 'workers';
    var STATE_API = '/api/warp-prism/state';
    var CONFIG_API = '/api/warp-prism/config';
    var SCAN_API = '/api/warp-prism/scan';
    var WORKERS_API = '/api/warp-prism/probes';
    var WORKER_RENAME_API = '/api/warp-prism/probe/rename';
    var WORKER_REMOVE_API = '/api/warp-prism/probe/remove';
    var TEST_API = '/api/warp-prism/test';
    var GC_API = '/api/warp-prism/gc';
    var REVIEW_SESSION_API = '/api/warp-prism/review-session';
    /** 右栏标签页类型 id（sidebarRightTabs.register 的 kind 与 pane.tab 的 key 同值）。 */
    var TAB_KIND = 'warp-prism';

    var CSS = [
      /* 页面列：与原生设置页同宽同节奏。 */
      '.orch__wrap{display:flex;flex-direction:column;gap:16px;width:100%;max-width:760px;padding:4px 2px;box-sizing:border-box}',
      '.orch__head{display:flex;flex-direction:column;gap:4px}',
      '.orch__title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.orch__intro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}',
      /* 分组卡片：原生 PluginCard 配方（l2 发丝边、16 圆角、layer-3 底）。 */
      '.orch__group{display:flex;flex-direction:column;box-sizing:border-box;padding:16px 20px;border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-3)}',
'.orch__count{padding:0 7px;border-radius:999px;background:var(--dsw-alias-accent-soft,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums}',
      /* 探机卡片：学 OpenCode Go 账号列表，一探机一张卡，点头部折叠/展开。 */
      '.orch__cards{display:flex;flex-direction:column;gap:10px}',
      '.orch__card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.orch__cardHead{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:pointer;user-select:none}',
      '.orch__cardHead:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.orch__rank{flex:none;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1);font-size:11px;line-height:16px;font-weight:600;white-space:nowrap}',
      '.orch__cardTitle{min-width:0;flex:1;display:flex;align-items:center;gap:6px;font-size:14px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden}',
      '.orch__cardTitle>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.orch__cardStatus{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.orch__chev{flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.orch__headSwitch{flex:none;display:inline-flex;margin-left:auto}',
      '.orch__cardMeta--row{justify-content:space-between}',
      '.orch__rowBtns{flex:none;display:inline-flex;align-items:center;gap:6px}',
      '.orch__btn--sm{height:24px;padding:0 8px;font-size:11px;line-height:16px}',

      '.orch__cardBody{display:flex;flex-direction:column;gap:8px;padding:0 12px 12px}',
      '.orch__cardMeta{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__cardActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.orch__cardActions .orch__switch{margin-left:auto}',
'.orch__btn--danger{color:var(--dsw-alias-state-error-primary,#e5484d);border-color:var(--dsw-alias-state-error-primary,#e5484d)}',
'.orch__btn--danger:hover:not(:disabled){background:rgba(229,72,77,.12);border-color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.orch__groupHint{margin:0;padding:0 2px 6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__addRow{display:flex;align-items:center;gap:8px;margin-top:10px}',
      '.orch__addHint{margin-left:auto;text-align:right}',
      '.orch__rows{display:flex;flex-direction:column}',
      /* 设置行：左标题/说明，右控件；行间发丝线。 */
      '.orch__row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 2px}',
      '.orch__row+.orch__row{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.orch__rowText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}',
      '.orch__rowTitle{display:flex;align-items:center;gap:6px;min-width:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}',
      '.orch__rowDesc{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__rowControl{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;flex-wrap:wrap}',
      '@media (max-width:600px){.orch__row{flex-direction:column;align-items:flex-start;gap:8px}.orch__rowControl{justify-content:flex-start}}',
      '.orch__id{font-family:var(--ds-font-family-code,monospace);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__tag{padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;font-size:10px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      /* 卡片头「设为默认」小按钮：无边框标签感，选中实底。 */
      '.orch__tag--action{cursor:pointer;background:transparent;font:inherit;font-size:10px;line-height:16px}',
      '.orch__tag--action:hover{border-color:var(--dsw-alias-label-dimmed);color:var(--dsw-alias-label-primary)}',
      '.orch__tag--on{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground,#fff)}',
      '.orch__dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-dimmed,#999)}',
      '.orch__dot--ok{background:var(--dsw-alias-state-success-primary)}',
      '.orch__dot--bad{background:var(--dsw-alias-state-error-primary)}',
      '.orch__testres{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.orch__testres--bad{color:var(--dsw-alias-state-error-primary)}',
      /* 原生分段控件（两档单选）。 */
      '.orch__seg{display:inline-flex;flex:none;padding:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.orch__segBtn{min-width:56px;padding:4px 12px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.orch__segBtn:hover{color:var(--dsw-alias-label-primary)}',
      '.orch__segBtn--on{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}',
      '.orch__segBtn:focus-visible,.orch__btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      /* 原生开关：真 checkbox 驱动 36x20 轨道 + 滑块。 */
      '.orch__switch{position:relative;display:inline-flex;flex:none;cursor:pointer;gap:6px}',
      '.orch__switchInput{position:absolute;width:1px;height:1px;margin:0;opacity:0}',
      '.orch__switchTrack{display:inline-flex;align-items:center;width:36px;height:20px;padding:2px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);transition:background .15s ease,border-color .15s ease}',
      '.orch__switchThumb{display:block;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .15s ease,background .15s ease}',
      '.orch__switch:hover .orch__switchTrack{border-color:var(--dsw-alias-label-dimmed)}',
      '.orch__switchInput:checked+.orch__switchTrack{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill)}',
      '.orch__switchInput:checked+.orch__switchTrack .orch__switchThumb{transform:translateX(16px);background:var(--dsw-alias-bg-layer-3)}',
      '.orch__switchInput:disabled+.orch__switchTrack{opacity:.55;cursor:not-allowed}',
      '.orch__switchInput:focus-visible+.orch__switchTrack{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      /* 按钮：次级描边 / 主行动实底。 */
      '.orch__btn{height:28px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.orch__btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-label-dimmed)}',
      '.orch__btn:disabled{opacity:.5;cursor:default}',
      '.orch__btn--primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground,#fff)}',
      '.orch__btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill));border-color:transparent}',
      /* 输入。 */
      '.orch__input{box-sizing:border-box;height:28px;min-width:0;width:140px;max-width:100%;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}',
      '.orch__input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.orch__input--wide{width:100%;max-width:420px}',
      '.orch__proxyStack{display:flex;flex-direction:column;gap:10px;padding:0 2px}',
      '.orch__select{box-sizing:border-box;height:28px;min-width:0;max-width:100%;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}',
      '.orch__cardOpts .orch__input{width:100px}',
      '.orch__cardOpts .orch__input.orch__num,.orch__rowControl .orch__input.orch__num{width:88px}',
      '.orch__opt--grow{flex:1}',
      '.orch__opt--grow .orch__input{flex:1;width:auto}',
      /* 卡片内行：代理开关 + 默认模型真下拉（首项不传）。 */
      '.orch__cardOpts{display:flex;gap:16px;flex-wrap:wrap;padding:2px 0 4px;align-items:center}',
      '.orch__opt{display:inline-flex;align-items:center;gap:8px;min-width:0}',
      '.orch__optLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.orch__switch--right{margin-left:auto}',
      '.orch__picker{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px}',
      '.orch__pickerRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.orch__pickerInfo{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}',
      '.orch__pickerRow .orch__input{flex:1}',
      /* 底部动作条 + 元信息。 */
      '.orch__actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 2px}',
      '.orch__msg{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.orch__msg--ok{color:var(--dsw-alias-state-success-primary)}',
      '.orch__msg--bad{color:var(--dsw-alias-state-error-primary)}',
      '.orch__meta{margin:0;padding:0 2px;font-size:12px;line-height:18px;word-break:break-all;user-select:text;color:var(--dsw-alias-label-tertiary)}',
      '.orch__note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.orch__err{padding:8px;color:var(--dsw-alias-state-error-primary)}',
      /* 右栏窄容器：收紧留白、缩小圆角，避免在 320-380px 宽下挤成一团。 */
      '.orch__wrap--pane{max-width:none;gap:12px;padding:0}',
      '.orch__wrap--pane .orch__group{padding:12px 14px;border-radius:12px}',
      '.orch__wrap--pane .orch__row{padding:10px 2px;gap:10px}',
      '.orch__wrap--pane .orch__rowControl{flex-wrap:wrap;justify-content:flex-end}',
      '.orch__wrap--pane .orch__title{font-size:14px;line-height:20px}',
      '.orch__wrap--pane .orch__intro{font-size:12px;line-height:18px}',
      /* 会话头部「折跃棱镜」按钮：与宿主工具条同高，纯图标+文字，描边 hover。 */
      '.orch__hdrBtn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.orch__hdrBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.orch__hdrBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.orch__hdrBtn--on{border-color:color-mix(in srgb,var(--dsw-alias-button-primary-fill) 45%,transparent);background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}',
    ].join('\n');

    var zh = {
      nav: '折跃棱镜',
      paneTitle: '折跃棱镜',
      title: '折跃棱镜（折跃 / 塔台）',
      intro: '折跃=整句原样甩给探机（DSH 只开门）；塔台=DSH 当指挥官拆活派多探机。卡拉：塔台下斩断=各干各的/保留=互通进度；折跃下保留=同生共死/斩断=各过各的。改完即时生效，当前会话也立刻换模式。',
      loading: '加载中…',
      loadFailed: '读取探机状态失败',
      retry: '重试',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败',
      mode: '模式',
      relay: '折跃',
      relayHint: '折跃模式（warp mode）：整句话原样折跃给探机，DSH 不插手、不拆解，只做折跃门。',
      orchestrator: '塔台',
      orchestratorHint: '塔台模式（tower mode）：DSH 当控制塔，自己也能干，还会把任务拆开分给多个探机。',
      orchStyle: '卡拉（塔台）',
      khalaRelayLabel: '卡拉（折跃）',
      joined: '保留',
      joinedHint: '卡拉·保留：同生共死，DSH 停则探机停，上下文都保留下次同会话可续。',
      severed: '斩断',
      severedHint: '卡拉·斩断：各过各的，DSH 停不影响探机（现在的行为）。',
      independent: '斩断',
      independentHint: '卡拉·斩断：探机各干各的，灵能链接断开互不通报，最后各自交活。',
      cooperative: '保留',
      cooperativeHint: '卡拉·保留：探机之间互通进度，适合有依赖的任务链。',
      review: '多路复审',
      reviewHint: '塔台模式下按多路复审规则；lane = 已启用探机。',
      reviewCleanStreak: '连续清洁轮数',
      reviewCleanStreakHint: '连续 N 轮 0 实际违反才闭环（缺省 3）',
      reviewMinVotes: '定罪票数',
      reviewMinVotesHint: '≥N 路同判才算实际违反（缺省 2）',
      reviewMinValidLanes: '最少有效路数',
      reviewMinValidLanesHint: '有效 lane 不足由 subagent 补位（缺省 4）',
      reviewMaxRounds: '最大轮次',
      reviewMaxRoundsHint: '超过即停，转人工（缺省 5）',
      reviewStaleRounds: '无进展轮数',
      reviewStaleRoundsHint: '同类问题连续 N 轮未消即停（缺省 3）',
      reviewEnabled: '新会话默认开启',
      reviewEnabledHint: '设置项：只影响新会话；已开会话用右栏开关',
      reviewSession: '本会话多路复审',
      reviewSessionHint: '只影响当前会话；新会话仍跟随设置项',
      workers: '探机',
      workersHint: '至少保留 1 台探机；同一 CLI 可加多个。',
      addWorker: '添加',
      add: '添加',
      namePlaceholder: '名称（可选）',
      rename: '重命名',
      renamed: '已重命名',
      scanNow: '扫描本机 CLI',
      scanning: '扫描中…',
      rescan: '重新扫描',
      scanEmpty: '未扫描到本机 CLI，点「重新扫描」再试。',
      scanFound: '个本机 CLI 可加入',
      test: '测试',
      testing: '测试中…',
      testAll: '测试全部',
      testAllOk: '全部连通正常',
      testFailed: '测试失败',
      testSomeFailed: '台探机连通失败看各行红字',
      gcOrphans: '清理孤儿会话',
      gcRunning: '清理中…',
      gcNone: '没有孤儿会话',
      sessions: '已绑定会话',
      loadErrors: '探机加载错误',
      gcUnavailable: '找不到 DSH 会话目录，跳过（未误删）',
      proxy: '代理',
      proxyHint: '统一代理地址仅供本插件调用 CLI 子进程用不是 DSH 的代理。留空 = 跟随进程继承。',
      proxyUrlPlaceholder: 'http://127.0.0.1:10809 或 socks5://…（留空不用）',
      proxyOn: '走代理',
      proxyOff: '直连',
      model: '模型',
      modelHint: '可选：转交给该探机时透传给 CLI。不传 = 用该探机默认模型。',
      modelUnset: '不传（默认）',
      modelPlaceholder: '填模型名，回车确认，清空即不传',
      effort: '思考强度',
      effortHint: '可选：透传给 CLI 的思考强度（如 low/medium/high）。不传 = 用该 CLI 默认。',
      effortPlaceholder: '不传（默认）', 
      enabledLabel: '启用',
      proxyState: '当前',
      proxyUnset: '未配置',
      proxyNoneOn: '全部直连',
      proxyNeedUrl: '先在上方填统一代理地址',
      adding: '添加中…',
      added: '已添加',
      removing: '删除中…',
      removed: '已删除',
      keepAtLeastOne: '至少保留 1 台探机：最后一台不能删',
      defaultTag: '默认',
      setDefault: '设为默认',
      defaultHint: '折跃模式默认转交给这台探机',
      remove: '删除',
      cancel: '取消',
      expand: '展开',
      collapse: '收起',
      statusOk: '可用',
      statusBad: '不可用',
      statusUnknown: '未知',
      experimental: '未实测',
      unadapted: '待适配',
      builtinTag: '内置',
      sessions: '已绑定会话',
      loadErrors: '探机加载错误',
    };
    var en = {
      nav: 'Warp Prism',
      paneTitle: 'Warp Prism',
      title: 'Warp Prism (warp / tower)',
      intro: 'Warp = forward as-is through the gate (DSH only opens it); Tower = DSH commands and splits work across probes. Khala severed = independent, joined = share progress. Applies immediately, including the current session.',
      loading: 'Loading…',
      loadFailed: 'Failed to load probe state',
      retry: 'Retry',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed',
      mode: 'Mode',
      relay: 'Warp',
      relayHint: 'Warp mode: forwards your words as-is through the warp gate. DSH does not touch or split them.',
      orchestrator: 'Tower',
      orchestratorHint: 'Tower mode: DSH acts as the control tower, works directly and splits tasks across probes.',
      orchStyle: 'Khala (Tower)',
      khalaRelayLabel: 'Khala (Warp)',
      joined: 'Joined',
      joinedHint: 'Khala joined: die together, stopping DSH kills the probe; context kept, resume next session.',
      severed: 'Severed',
      severedHint: 'Khala severed: independent, stopping DSH leaves the probe running.',
      independent: 'Severed',
      independentHint: 'Khala severed: probes run independently, psionic link cut, report back separately.',
      cooperative: 'Joined',
      cooperativeHint: 'Khala joined: probes share progress with each other; good for dependent chains.',
      review: 'Multi-lane review',
      reviewHint: 'Tower mode review rules. Lanes are enabled probes; prefer different CLIs/models.',
      reviewCleanStreak: 'Clean streak to close',
      reviewCleanStreakHint: 'Consecutive clean rounds with 0 real violations (default 3)',
      reviewMinVotes: 'Votes to convict',
      reviewMinVotesHint: 'At least N lanes must agree (default 2)',
      reviewMinValidLanes: 'Minimum valid lanes',
      reviewMinValidLanesHint: 'Subagent backfill when short (default 4)',
      reviewMaxRounds: 'Max rounds',
      reviewMaxRoundsHint: 'Hard stop, hand to a human (default 5)',
      reviewStaleRounds: 'Stale rounds',
      reviewStaleRoundsHint: 'Stop when the same issue persists N rounds (default 3)',
      reviewEnabled: 'Default on for new sessions',
      reviewEnabledHint: 'Settings default only; use the right-sidebar switch for an existing session',
      reviewSession: 'Review this session',
      reviewSessionHint: 'Affects the current session only; new sessions follow settings',
      workers: 'Probes',
      workersHint: 'Keep at least 1 probe; the same CLI can be added more than once.',
      addWorker: 'Add',
      add: 'Add',
      namePlaceholder: 'Name (optional)',
      rename: 'Rename',
      renamed: 'Renamed',
      scanNow: 'Scan local CLIs',
      scanning: 'Scanning…',
      rescan: 'Rescan',
      scanEmpty: 'No local CLI found. Try rescanning.',
      scanFound: 'local CLI(s) can be added',
      test: 'Test',
      testing: 'Testing…',
      testAll: 'Test all',
      testAllOk: 'All workers reachable',
      testFailed: 'Test failed',
      testSomeFailed: 'probe(s) failed — see red text per row',
      gcOrphans: 'Clean orphans',
      gcRunning: 'Cleaning…',
      gcNone: 'No orphan sessions',
      gcDone: 'Cleaned',
      gcSessions: 'orphan session(s)',
      gcUnavailable: 'DSH sessions dir not found — skipped',
      proxy: 'Proxy',
      proxyHint: 'One proxy for this plugin to spawn CLI children with — not the DSH proxy. Empty = inherit process env.',
      proxyUrlPlaceholder: 'http://127.0.0.1:10809 or socks5://… (empty = off)',
      proxyOn: 'Proxy',
      proxyOff: 'Direct',
      model: 'Model',
      modelHint: 'Optional: pass through to this worker CLI. Empty = that CLI default model.',
      modelUnset: 'Unset (default)',
      modelPlaceholder: 'Type model, Enter to confirm; empty = unset',
      effort: 'Effort',
      effortHint: 'Optional: thinking level for this worker CLI (e.g. low/medium/high). Empty = CLI default.',
      effortPlaceholder: 'Unset (default)', 
      enabledLabel: 'Enabled',
      proxyState: 'Current',
      proxyUnset: 'Not configured',
      proxyNoneOn: 'all direct',
      proxyNeedUrl: 'Fill in the shared proxy URL above first',
      adding: 'Adding…',
      added: 'Added',
      removing: 'Removing…',
      removed: 'Removed',
      keepAtLeastOne: 'Keep at least 1 probe: the last one cannot be removed',
      defaultTag: 'Default',
      setDefault: 'Set default',
      defaultHint: 'Warp mode forwards to this probe by default',
      remove: 'Remove',
      cancel: 'Cancel',
      expand: 'Expand',
      collapse: 'Collapse',
      statusOk: 'ok',
      statusBad: 'unavailable',
      statusUnknown: 'unknown',
      experimental: 'unverified',
      unadapted: 'Unadapted',
      builtinTag: 'Builtin',
      sessions: 'Bound sessions',
      loadErrors: 'Probe load errors',
    };

    /** 面板形态：'section'（设置页）| 'pane'（右栏窄容器）。 */
    function SectionBody(props) {
      var t = props.t;
      var pane = props.variant === 'pane';
      var sessionId = props.sessionId ? String(props.sessionId) : '';
      var pair = useState({ phase: 'loading' });
      var state = pair[0];
      var setState = pair[1];

      /** 上次实测回显（与测试行内格式一致；health.json 持久化，重启还在）。 */
      function formatLastTest(lt) {
        if (!lt) return undefined;
        if (lt.ok === true) {
          return 'ok · ' + Math.round((Number(lt.ms) || 0) / 1000) + 's' +
            (lt.answer ? ' · ' + String(lt.answer).slice(0, 40) : '');
        }
        return 'fail · ' + String(lt.error || '');
      }
      var load = useCallback(function () {
        var stateUrl = STATE_API + (pane && sessionId ? ('?session=' + encodeURIComponent(sessionId)) : '');
        fetch(stateUrl, { headers: { accept: 'application/json' } }).then(function (resp) {
          return resp.json().then(function (data) {
            if (!resp.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + resp.status));
            var seedTesting = {};
            (data.probes || []).forEach(function (f) {
              var s = formatLastTest(f.lastTest);
              if (s !== undefined) seedTesting[f.id] = s;
            });
            setState({
              phase: 'ready',
              data: data,
              draft: {
                mode: data.mode,
                orchestratorStyle: data.orchestratorStyle || 'independent',
                khalaRelay: data.khalaRelay || 'joined',
                enabled: data.enabled.slice(),
                proxyUrl: data.proxyUrl || '',
                proxyWorkers: Object.assign({}, data.proxyWorkers || {}),
                modelWorkers: Object.assign({}, data.modelWorkers || {}),
                effortWorkers: Object.assign({}, data.effortWorkers || {}),
                defaultProbe: data.defaultProbe || '',
                review: Object.assign({}, data.review || {}),
              },
              testing: seedTesting,
              message: '',
              tone: '',
            });
          });
        }).catch(function (error) {
          setState({ phase: 'error', error: String((error && error.message) || error) });
        });
      }, []);

      useEffect(function () {
        load();
      }, [load]);

      function refresh() {
        setState(Object.assign({}, state));
      }
      function say(text, tone) {
        setState(Object.assign({}, state, { message: text, tone: tone || 'info' }));
      }
      if (state.phase === 'loading') return h('p', { className: 'orch__note' }, t('loading'));
      if (state.phase === 'error') {
        return h('div', { className: 'orch__wrap' + (pane ? ' orch__wrap--pane' : '') },
          h('p', { className: 'orch__note' }, t('loadFailed') + ': ' + state.error),
          h('button', { type: 'button', className: 'orch__btn', onClick: function () { setState({ phase: 'loading' }); load(); } }, t('retry')));
      }

      var data = state.data;
      var draft = state.draft;
      var scan = state.scan || { candidates: [], missing: [] };

      function toggleEnabled(id, on) {
        // 允许全部关掉：保存时后端统一校验「至少 1 台可用探机」并红字提示。
        draft.enabled = draft.enabled.filter(function (x) { return x !== id; });
        if (on) draft.enabled.push(id);
        if (!on && draft.defaultProbe === id) draft.defaultProbe = '';
        refresh();
      }
      /** 当前生效的默认探机：显式值可用就用它，否则 enabled 第一个（与后端同规则）。 */
      function currentDefaultId() {
        var pref = draft.defaultProbe || '';
        return pref && draft.enabled.indexOf(pref) >= 0 ? pref : (draft.enabled[0] || '');
      }
      /** 会话级复审开关：只改当前会话（右栏），新会话仍读设置项。 */
      function setSessionReview(on) {
        if (!sessionId) { say(t('reviewSessionHint'), 'bad'); return; }
        fetch(REVIEW_SESSION_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify({ sessionId: sessionId, enabled: on === true }),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            setState(function (prev) {
              return Object.assign({}, prev, {
                data: Object.assign({}, prev.data, {
                  reviewEnabled: payload.reviewEnabled === true,
                  sessionOverride: payload.sessionOverride ?? null,
                }),
              });
            });
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }
      function setDefault(id) {
        draft.defaultProbe = id;
        if (draft.enabled.indexOf(id) < 0) draft.enabled.push(id);
        refresh();
      }
      /** 某探机代理是否开启：只有显式 true 才开；缺省一律关（地址为空时开关无意义）。 */
      function proxyOnFor(id) {
        return (draft.proxyWorkers || {})[id] === true;
      }
      function toggleProxy(id, on) {
        draft.proxyWorkers = Object.assign({}, draft.proxyWorkers || {});
        draft.proxyWorkers[id] = on === true;
        refresh();
        if (pane) save();
      }
      /** 模型输入：回车/失焦确认，空值 = 回到不传（不填即不传）。 */
      function confirmModel(id, value) {
        var v = String(value ?? '').trim();
        draft.modelWorkers = Object.assign({}, draft.modelWorkers || {});
        if (v === '') delete draft.modelWorkers[id];
        else draft.modelWorkers[id] = v;
        refresh();
        if (pane) save();
      }
      /** 思考强度输入：回车/失焦确认，空值 = 回到不传。 */
      function confirmEffort(id, value) {
        var v = String(value ?? '').trim();
        draft.effortWorkers = Object.assign({}, draft.effortWorkers || {});
        if (v === '') delete draft.effortWorkers[id];
        else draft.effortWorkers[id] = v;
        refresh();
        if (pane) save();
      }
      /** 代理组底部状态行：地址 + 各探机开关一览。 */
      function proxyStateText() {
        var url = String(draft.proxyUrl || '').trim();
        if (!url) return t('proxyUnset');
        var on = (data.probes || []).filter(function (f) { return proxyOnFor(f.id); }).map(function (f) { return f.id; });
        return url + (on.length > 0 ? ' · ' + on.join(', ') : ' · ' + t('proxyNoneOn'));
      }

      function addWorker(candidate, name) {
        if (!candidate) return;
        say(t('adding'), 'info');
        var def = Object.assign({}, candidate);
        if (name) def.displayName = name;
        fetch(WORKERS_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify({ def: def }),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            var addedId = payload.probe && payload.probe.id;
            var nextEnabled = payload.enabled || draft.enabled;
            setState(function (prev) {
              // 同 id 重加：旧测试残字（state.testing）一并清掉否则尸体复活。
              var nextTesting = Object.assign({}, prev.testing || {});
              delete nextTesting[addedId];
              return Object.assign({}, prev, {
                phase: 'ready',
                data: Object.assign({}, prev.data, {
                  probes: (payload.probe ? (prev.data.probes || []).concat([payload.probe]) : prev.data.probes),
                }),
                draft: Object.assign({}, prev.draft, {
                  enabled: nextEnabled,
                  defaultProbe: payload.defaultProbe !== undefined ? payload.defaultProbe : prev.draft.defaultProbe,
                }),
                testing: nextTesting,
                pickerOpen: false,
                message: t('added') + (addedId ? '（' + addedId + '）' : ''),
                tone: 'ok',
              });
            });
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }
      /** 重命名：名称可选，留空回落该 CLI 自带名。 */
      function renameWorker(id, name) {
        say(t('saving'), 'info');
        fetch(WORKER_RENAME_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify({ id: id, displayName: name }),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            setState(function (prev) {
              return Object.assign({}, prev, {
                renameId: null,
                data: Object.assign({}, prev.data, {
                  probes: (prev.data.probes || []).map(function (f) {
                    return f.id === id ? Object.assign({}, f, payload.probe || {}) : f;
                  }),
                }),
                message: t('renamed'),
                tone: 'ok',
              });
            });
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }
      function removeWorker(id) {
        if ((data.probes || []).length <= 1) { say(t('keepAtLeastOne'), 'bad'); return; }
        say(t('removing'), 'info');
        fetch(WORKER_REMOVE_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify({ id: id }),
        }).then(function (resp) {
          return resp.text().then(function (text) {
            var payload;
            try {
              payload = JSON.parse(text);
            } catch {
              // 路由被已死实例占着时宿主回纯文本 "not found"：摆出 HTTP 状态，重开桌面端即好。
              throw new Error('HTTP ' + resp.status + ' 非 JSON：' + text.slice(0, 120));
            }
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            setState(function (prev) {
              var kept = (prev.data.probes || []).filter(function (f) { return f.id !== id; });
              var nextEnabled = payload.enabled || prev.draft.enabled.filter(function (x) { return x !== id; });
              return Object.assign({}, prev, {
                phase: 'ready',
                data: Object.assign({}, prev.data, { probes: kept }),
                draft: Object.assign({}, prev.draft, {
                  enabled: nextEnabled,
                  defaultProbe: payload.defaultProbe !== undefined ? payload.defaultProbe : prev.draft.defaultProbe,
                }),
                testing: (function () { var nt = Object.assign({}, prev.testing || {}); delete nt[id]; return nt; })(),
                renameId: prev.renameId === id ? null : prev.renameId,
                message: t('removed') + '（' + id + '）',
                tone: 'ok',
              });
            });
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }
      function loadScan() {
        setState(function (prev) { return Object.assign({}, prev, { scanning: true }); });
        fetch(SCAN_API, { headers: { accept: 'application/json' } }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            setState(function (prev) {
              return Object.assign({}, prev, { scanning: false, scan: { candidates: payload.available || [], missing: payload.missing || [] } });
            });
          });
        }).catch(function (error) {
          setState(function (prev) {
            return Object.assign({}, prev, { scanning: false, message: t('saveFailed') + ': ' + String((error && error.message) || error), tone: 'bad' });
          });
        });
      }
      /** 「添加」：就地展开候选列表；首次展开才扫描本机 CLI。 */
      function togglePicker() {
        var open = state.pickerOpen !== true;
        setState(function (prev) { return Object.assign({}, prev, { pickerOpen: open }); });
        if (open && state.scan === undefined) loadScan();
      }
      /** 测连通性：不传 id = 测全部已启用探机。 */
      function testWorker(id) {
        var testing = Object.assign({}, state.testing || {});
        if (id) testing[id] = 'running';
        else (data.probes || []).forEach(function (f) { testing[f.id] = 'running'; });
        setState(Object.assign({}, state, { testing: testing, message: '', tone: '' }));
        fetch(TEST_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify(id ? { id: id, model: String(((draft.modelWorkers || {})[id] ?? '')).trim() || undefined, effort: String(((draft.effortWorkers || {})[id] ?? '')).trim() || undefined } : {}),
        }).then(function (resp) {
          return resp.text().then(function (text) {
            var payload;
            try {
              payload = JSON.parse(text);
            } catch {
              // 路由缺失时宿主回纯文本 "not found"：把 HTTP 状态摆出来免得误报保存失败。
              throw new Error('HTTP ' + resp.status + ' 非 JSON：' + text.slice(0, 120));
            }
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            var nextTesting = Object.assign({}, state.testing || {});
            var results = payload.results || [];
            results.forEach(function (r) {
              nextTesting[r.id] = r.ok ? ('ok · ' + Math.round(r.ms / 1000) + 's · ' + String(r.answer || '').slice(0, 40)) : ('fail · ' + r.error);
            });
            var failed = results.filter(function (r) { return !r.ok; }).length;
            // 后端随测试回刷新后的探机快照（实验标、实测结果、改名都在里面）：整块替换。
            var nextWorkers = Array.isArray(payload.probes) ? payload.probes : (data.probes || []);
            setState(Object.assign({}, state, {
              data: Object.assign({}, data, { probes: nextWorkers }),
              testing: nextTesting,
              message: failed === 0 ? t('testAllOk') : (failed + ' ' + t('testSomeFailed')),
              tone: failed === 0 ? 'ok' : 'bad',
            }));
          });
        }).catch(function (error) {
          var reset = Object.assign({}, state.testing || {});
          if (id) delete reset[id]; else reset = {};
          setState(Object.assign({}, state, { testing: reset, message: t('testFailed') + ': ' + String((error && error.message) || error), tone: 'bad' }));
        });
      }
      /** 清理孤儿会话：DSH 已删的会话，其探机会话一并清掉。 */
      function gcOrphans() {
        say(t('gcRunning'), 'info');
        fetch(GC_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify({}),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            if (payload.skipped) {
              say(t('gcUnavailable'), 'info');
              return;
            }
            var n = (payload.removed || []).length;
            say(n === 0 ? t('gcNone') : (t('gcDone') + ' ' + n + ' ' + t('gcSessions')), 'ok');
            load(); // 刷新会话计数
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }
      function save() {
        say(t('saving'), 'info');
        fetch(CONFIG_API, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-dsh-warp-prism-action': '1' },
          body: JSON.stringify(draft),
        }).then(function (resp) {
          return resp.json().then(function (payload) {
            if (!resp.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + resp.status));
            say(t('saved'), 'ok');
          });
        }).catch(function (error) {
          say(t('saveFailed') + ': ' + String((error && error.message) || error), 'bad');
        });
      }

      // 折跃模式只保留「转给谁」，隐藏卡拉调参。
      var isRelay = draft.mode === 'relay';

      /** 两档分段控件：值 + [{value,label}] + 变更回调（右栏里点一下即存）。 */
      function segmented(name, value, options, onChange) {
        return h('div', { className: 'orch__seg', role: 'radiogroup', 'aria-label': name },
          options.map(function (opt) {
            var on = value === opt.value;
            return h('button', {
              key: opt.value, type: 'button', role: 'radio', 'aria-checked': on,
              className: 'orch__segBtn' + (on ? ' orch__segBtn--on' : ''),
              onClick: function () { onChange(opt.value); },
            }, opt.label);
          }));
      }

      // 探机卡片（学 OpenCode Go 账号列表）：一探机一张卡，点头部折叠/展开；
      // 默认只展开第一张，collapsed[id] 记录用户手动切换。
      function cardOpen(id, idx) {
        var c = state.collapsed || {};
        if (c[id] === true) return false;
        if (c[id] === false) return true;
        return idx === 0;
      }
      function toggleCard(id, idx) {
        setState(function (prev) {
          var list = prev.data.probes || [];
          var at = -1;
          for (var i = 0; i < list.length; i++) { if (list[i].id === id) { at = i; break; } }
          var c = prev.collapsed || {};
          var cur = c[id] === true ? false : (c[id] === false ? true : (at === 0));
          var next = Object.assign({}, c);
          next[id] = cur ? true : false;
          return Object.assign({}, prev, { collapsed: next });
        });
      }
      function stopProp(e) { if (e && e.stopPropagation) e.stopPropagation(); }
      var workerCards = (data.probes || []).map(function (f, idx) {
        var checked = draft.enabled.indexOf(f.id) >= 0;
        var tState = (state.testing || {})[f.id];
        var statusText = f.ok === true ? t('statusOk') : f.ok === false ? t('statusBad') : t('statusUnknown');
        var dotClass = 'orch__dot' + (f.ok === true ? ' orch__dot--ok' : f.ok === false ? ' orch__dot--bad' : '');
        var running = tState === 'running';
        var renaming = state.renameId === f.id;
        var open = cardOpen(f.id, idx);
        var title = renaming
          ? h('span', { className: 'orch__cardTitle' },
            h('input', {
              className: 'orch__input', value: state.renameValue || '',
              placeholder: f.command || f.id,
              'aria-label': t('rename'),
              autoFocus: true,
              onClick: stopProp,
              onChange: function (e) {
                setState(function (prev) { return Object.assign({}, prev, { renameValue: e.target.value }); });
              },
              onKeyDown: function (e) {
                if (e.key === 'Enter') renameWorker(f.id, state.renameValue || '');
                else if (e.key === 'Escape') setState(function (prev) { return Object.assign({}, prev, { renameId: null }); });
              },
            }),
            h('button', {
              type: 'button', className: 'orch__btn',
              onClick: function (e) { stopProp(e); renameWorker(f.id, state.renameValue || ''); },
            }, t('save')),
            h('button', {
              type: 'button', className: 'orch__btn',
              onClick: function (e) { stopProp(e); setState(function (prev) { return Object.assign({}, prev, { renameId: null }); }); },
            }, t('cancel')))
          : h('span', { className: 'orch__cardTitle' },
            h('span', null, f.displayName || f.id),
            h('span', { className: 'orch__id' }, f.id),
            f.headless === false ? h('span', { className: 'orch__tag' }, t('unadapted')) : null,
            f.experimental ? h('span', { className: 'orch__tag' }, t('experimental')) : null,
            f.builtin ? h('span', { className: 'orch__tag' }, t('builtinTag')) : null);
        return h('div', { key: f.id, className: 'orch__card' },
          h('div', {
            className: 'orch__cardHead', role: 'button', tabIndex: 0,
            'aria-expanded': open, title: open ? t('collapse') : t('expand'),
            onClick: function () { if (!renaming) toggleCard(f.id, idx); },
            onKeyDown: function (e) {
              if (!renaming && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCard(f.id, idx); }
            },
          },
            h('span', { className: 'orch__rank' }, '#' + (idx + 1)),
            title,
            draft.mode === 'relay'
              ? h('button', {
                type: 'button',
                className: 'orch__tag orch__tag--action' + (currentDefaultId() === f.id ? ' orch__tag--on' : ''),
                title: t('defaultHint'),
                onClick: function (e) { stopProp(e); setDefault(f.id); },
                onKeyDown: function (e) { e.stopPropagation(); },
              }, currentDefaultId() === f.id ? t('defaultTag') : t('setDefault'))
              : null,
            h('span', { className: 'orch__cardStatus' },
              h('span', { className: dotClass }),
              h('span', null, statusText)),
            h('label', { className: 'orch__switch orch__headSwitch', title: t('workersHint') },
              h('input', {
                type: 'checkbox', className: 'orch__switchInput', checked: checked, disabled: running,
                'aria-label': f.displayName || f.id,
                onClick: stopProp,
                onChange: function (e) { stopProp(e); toggleEnabled(f.id, e.target.checked); },
              }),
              h('span', { className: 'orch__switchTrack' }, h('span', { className: 'orch__switchThumb' }))),
            h('span', { className: 'orch__chev' }, open ? '▾' : '▸')),
          open ? h('div', { className: 'orch__cardBody' },
            h('div', { className: 'orch__cardMeta orch__cardMeta--row' },
              h('span', null, (f.command || f.id) + (f.version ? ' · ' + f.version : '')),
              h('span', { className: 'orch__rowBtns' },
                h('button', {
                  type: 'button', className: 'orch__btn orch__btn--sm', disabled: running,
                  title: t('test'),
                  onClick: function () { testWorker(f.id); },
                }, running ? t('testing') : t('test')),
                f.builtin ? null : h('button', {
                  type: 'button', className: 'orch__btn orch__btn--sm', title: t('rename'), disabled: running,
                  onClick: function (e) {
                    stopProp(e);
                    setState(function (prev) {
                      var next = Object.assign({}, prev.collapsed || {});
                      next[f.id] = false;
                      return Object.assign({}, prev, { renameId: f.id, renameValue: f.displayName || '', collapsed: next });
                    });
                  },
                }, t('rename')),
                f.builtin ? null : h('button', {
                  type: 'button', className: 'orch__btn orch__btn--sm orch__btn--danger',
                  style: { color: 'var(--dsw-alias-state-error-primary,#e5484d)', borderColor: 'var(--dsw-alias-state-error-primary,#e5484d)' },
                  title: t('remove'),
                  disabled: running,
                  onClick: function (e) { stopProp(e); removeWorker(f.id); },
                }, t('remove')))),
            tState !== undefined
              ? h('div', { className: 'orch__cardMeta orch__cardTest' },
                h('span', { className: 'orch__testres' + (tState.indexOf('fail') === 0 ? ' orch__testres--bad' : '') }, tState))
              : null,
            h('div', { className: 'orch__cardOpts' },
              h('label', { className: 'orch__opt orch__opt--grow' },
                h('span', { className: 'orch__optLabel' }, t('model')),
                h('input', {
                  className: 'orch__input',
                  placeholder: t('modelUnset'),
                  defaultValue: (draft.modelWorkers || {})[f.id] || '',
                  key: 'm:' + ((draft.modelWorkers || {})[f.id] || ''),
                  disabled: running,
                  'aria-label': t('model'),
                  title: t('modelHint'),
                  onClick: stopProp,
                  onKeyDown: function (e) {
                    if (e.key === 'Enter') { stopProp(e); confirmModel(f.id, e.target.value); }
                    else if (e.key === 'Escape') { stopProp(e); e.target.blur(); }
                  },
                  onBlur: function (e) { confirmModel(f.id, e.target.value); },
                })),
              h('label', { className: 'orch__opt' },
                h('span', { className: 'orch__optLabel' }, t('effort')),
                h('input', {
                  className: 'orch__input',
                  placeholder: t('effortPlaceholder'),
                  defaultValue: (draft.effortWorkers || {})[f.id] || '',
                  key: 'e:' + ((draft.effortWorkers || {})[f.id] || ''),
                  disabled: running,
                  'aria-label': t('effort'),
                  title: t('effortHint'),
                  onClick: stopProp,
                  onKeyDown: function (e) {
                    if (e.key === 'Enter') { stopProp(e); confirmEffort(f.id, e.target.value); }
                    else if (e.key === 'Escape') { stopProp(e); e.target.blur(); }
                  },
                  onBlur: function (e) { confirmEffort(f.id, e.target.value); },
                })),
              h('label', { className: 'orch__switch', title: !(draft.proxyUrl || '').trim() ? t('proxyNeedUrl') : (proxyOnFor(f.id) ? t('proxyOn') : t('proxyOff')) },
                h('span', { className: 'orch__optLabel' }, t('proxy')),
                h('input', {
                  type: 'checkbox', className: 'orch__switchInput', checked: proxyOnFor(f.id), disabled: running,
                  'aria-label': t('proxy'),
                  onClick: stopProp,
                  onChange: function (e) { toggleProxy(f.id, e.target.checked); },
                }),
                h('span', { className: 'orch__switchTrack' }, h('span', { className: 'orch__switchThumb' }))))) : null);
      });

      // 添加：按钮常驻，点开就地列候选（同一 CLI 可加多个，名称可选）。
      var candidates = scan.candidates || [];
      var names = state.names || {};
      var pickerOpen = state.pickerOpen === true;
      var scanHint = state.scanning === true
        ? t('scanning')
        : (candidates.length > 0
          ? (candidates.length + ' ' + t('scanFound'))
          : (scan.candidates !== undefined ? t('scanEmpty') : t('scanNow')));
      var enabledCount = (data.probes || []).filter(function (f) { return draft.enabled.indexOf(f.id) >= 0; }).length;
      var picker = pickerOpen
        ? h('div', { className: 'orch__picker' },
          candidates.length === 0
            ? h('p', { className: 'orch__note' }, state.scanning === true ? t('scanning') : t('scanEmpty'))
            : candidates.map(function (c) {
              var id = c.suggestedId;
              return h('div', { key: id, className: 'orch__pickerRow' },
                h('div', { className: 'orch__pickerInfo' },
                  h('span', null, c.displayName || c.id),
                  h('span', { className: 'orch__id' },
                    id + (c.version ? ' · ' + c.version : '') + (c.experimental ? ' [' + t('experimental') + ']' : '') + (c.headless === false ? ' [' + t('unadapted') + ']' : ''))),
                h('input', {
                  className: 'orch__input',
                  placeholder: t('namePlaceholder') + ' · ' + (c.displayName || c.id),
                  value: names[id] || '',
                  'aria-label': t('namePlaceholder'),
                  onChange: function (e) {
                    var value = e.target.value;
                    setState(function (prev) {
                      var next = Object.assign({}, prev.names || {});
                      next[id] = value;
                      return Object.assign({}, prev, { names: next });
                    });
                  },
                }),
                h('button', {
                  type: 'button', className: 'orch__btn',
                  onClick: function () { addWorker(c, (state.names || {})[id] || ''); },
                }, t('add')));
            }))
        : null;

      var msgClass = 'orch__msg' + (state.tone === 'ok' ? ' orch__msg--ok' : state.tone === 'bad' ? ' orch__msg--bad' : '');

      return h('div', { className: 'orch__wrap' + (pane ? ' orch__wrap--pane' : '') },
        pane ? null : h('div', { className: 'orch__head' },
          h('h2', { className: 'orch__title' }, t('title')),
          h('p', { className: 'orch__intro' }, t('intro'))),
        h('section', { className: 'orch__group', role: 'group', 'aria-label': t('mode') },
          h('div', { className: 'orch__rows' },
            h('div', { className: 'orch__row' },
              h('div', { className: 'orch__rowText' },
                h('span', { className: 'orch__rowTitle' }, t('mode')),
                h('span', { className: 'orch__rowDesc' }, isRelay ? t('relayHint') : t('orchestratorHint'))),
              h('div', { className: 'orch__rowControl' },
                segmented(t('mode'), draft.mode, [
                  { value: 'relay', label: t('relay') },
                  { value: 'orchestrator', label: t('orchestrator') },
                ], function (v) {
                  draft.mode = v;
                  refresh();
                  // 右栏是热切入口：点一下即落盘（设置页仍走显式「保存」）。
                  if (pane) save();
                }))),
            // 塔台卡拉：仅塔台模式显示（保留=互通进度/斩断=各干各的；顺序与折跃卡拉统一：保留在前）。
            isRelay ? null : h('div', { className: 'orch__row' },
              h('div', { className: 'orch__rowText' },
                h('span', { className: 'orch__rowTitle' }, t('orchStyle')),
                h('span', { className: 'orch__rowDesc' }, draft.orchestratorStyle === 'cooperative' ? t('cooperativeHint') : t('independentHint'))),
              h('div', { className: 'orch__rowControl' },
                segmented(t('orchStyle'), draft.orchestratorStyle === 'cooperative' ? 'cooperative' : 'independent', [
                  { value: 'cooperative', label: t('cooperative') },
                  { value: 'independent', label: t('independent') },
                ], function (v) {
                  draft.orchestratorStyle = v;
                  refresh();
                  if (pane) save();
                }))),
            // 折跃卡拉：仅折跃模式显示（保留=同生共死/斩断=各过各的，默认保留）。
            !isRelay ? null : h('div', { className: 'orch__row' },
              h('div', { className: 'orch__rowText' },
                h('span', { className: 'orch__rowTitle' }, t('khalaRelayLabel')),
                h('span', { className: 'orch__rowDesc' }, (draft.khalaRelay ?? 'joined') === 'severed' ? t('severedHint') : t('joinedHint'))),
              h('div', { className: 'orch__rowControl' },
                segmented(t('khalaRelayLabel'), (draft.khalaRelay ?? 'joined') === 'severed' ? 'severed' : 'joined', [
                  { value: 'joined', label: t('joined') },
                  { value: 'severed', label: t('severed') },
                ], function (v) {
                  draft.khalaRelay = v;
                  refresh();
                  if (pane) save();
                }))))),
        // 多路复审：仅塔台模式；lane = 已启用探机（多路复审规则）。
        isRelay ? null : h('section', { className: 'orch__group', role: 'group', 'aria-label': t('review') },
          h('div', { className: 'orch__groupHead' }, t('review')),
          h('p', { className: 'orch__groupHint' }, t('reviewHint')),
          h('div', { className: 'orch__rows' },
            h('div', { className: 'orch__row' },
              h('div', { className: 'orch__rowText' },
                h('span', { className: 'orch__rowTitle' }, t('reviewEnabled')),
                h('span', { className: 'orch__rowDesc' }, t('reviewEnabledHint'))),
              h('div', { className: 'orch__rowControl' },
                h('label', { className: 'orch__switch' },
                  h('input', {
                    type: 'checkbox', className: 'orch__switchInput',
                    checked: (draft.review || {}).enabled === true,
                    'aria-label': t('reviewEnabled'),
                    onChange: function (e) {
                      draft.review = Object.assign({}, draft.review || {});
                      draft.review.enabled = e.target.checked;
                      refresh();
                      if (pane) save();
                    },
                  }),
                  h('span', { className: 'orch__switchTrack' }, h('span', { className: 'orch__switchThumb' }))))),
            (pane && sessionId) ? h('div', { className: 'orch__row' },
              h('div', { className: 'orch__rowText' },
                h('span', { className: 'orch__rowTitle' }, t('reviewSession')),
                h('span', { className: 'orch__rowDesc' }, t('reviewSessionHint'))),
              h('div', { className: 'orch__rowControl' },
                h('label', { className: 'orch__switch' },
                  h('input', {
                    type: 'checkbox', className: 'orch__switchInput',
                    checked: data.reviewEnabled === true,
                    'aria-label': t('reviewSession'),
                    onChange: function (e) { setSessionReview(e.target.checked); },
                  }),
                  h('span', { className: 'orch__switchTrack' }, h('span', { className: 'orch__switchThumb' }))))) : null,
            [
              ['cleanStreakClose', t('reviewCleanStreak'), t('reviewCleanStreakHint')],
              ['minVotes', t('reviewMinVotes'), t('reviewMinVotesHint')],
              ['minValidLanes', t('reviewMinValidLanes'), t('reviewMinValidLanesHint')],
              ['maxRounds', t('reviewMaxRounds'), t('reviewMaxRoundsHint')],
              ['staleRounds', t('reviewStaleRounds'), t('reviewStaleRoundsHint')],
            ].map(function (row) {
              var key = row[0];
              return h('div', { key: key, className: 'orch__row' },
                h('div', { className: 'orch__rowText' },
                  h('span', { className: 'orch__rowTitle' }, row[1]),
                  h('span', { className: 'orch__rowDesc' }, row[2])),
                h('div', { className: 'orch__rowControl' },
                  h('input', {
                    className: 'orch__input orch__num', type: 'number', min: 1, max: 99, step: 1,
                    value: String((draft.review || {})[key] ?? ''),
                    'aria-label': row[1],
                    onChange: function (e) {
                      draft.review = Object.assign({}, draft.review || {});
                      draft.review[key] = e.target.value === '' ? '' : Number(e.target.value);
                      refresh();
                      if (pane) save();
                    },
                  })));
            }))),
        h('section', { className: 'orch__group', role: 'group', 'aria-label': t('workers') },
          h('div', { className: 'orch__groupHead' },
            t('workers'), h('span', { className: 'orch__count' }, enabledCount + '/' + workerCards.length)),
          h('p', { className: 'orch__groupHint' }, t('workersHint')),
          h('div', { className: 'orch__cards' }, workerCards),
          h('div', { className: 'orch__addRow' },
            h('button', {
              type: 'button', className: 'orch__btn orch__btn--primary',
              onClick: togglePicker, disabled: state.scanning === true,
              'aria-expanded': pickerOpen,
            }, t('addWorker')),
            h('button', {
              type: 'button', className: 'orch__btn',
              onClick: loadScan, disabled: state.scanning === true,
            }, state.scanning === true ? t('scanning') : t('rescan')),
            h('span', { className: 'orch__note orch__addHint' }, scanHint)),
          picker),
        // 代理：统一地址 + 每探机开关。文案注明是调 CLI 子进程的代理不是 DSH 的代理。
        h('section', { className: 'orch__group', role: 'group', 'aria-label': t('proxy') },
          h('div', { className: 'orch__proxyStack' },
            h('div', { className: 'orch__rowText' },
              h('span', { className: 'orch__rowTitle' }, t('proxy')),
              h('span', { className: 'orch__rowDesc' }, t('proxyHint'))),
            h('input', {
              className: 'orch__input orch__input--wide',
              placeholder: t('proxyUrlPlaceholder'),
              value: draft.proxyUrl || '',
              'aria-label': t('proxy'),
              onChange: function (e) {
                draft.proxyUrl = e.target.value;
                refresh();
                if (pane) save();
              },
            }),
            h('p', { className: 'orch__meta' }, t('proxyState') + '：' + proxyStateText()))),
        h('div', { className: 'orch__actions' },
          pane ? null : h('button', { type: 'button', className: 'orch__btn orch__btn--primary', onClick: save }, t('save')),
          h('button', {
            type: 'button', className: 'orch__btn',
            onClick: function () { testWorker(null); },
            disabled: Object.keys(state.testing || {}).some(function (k) { return state.testing[k] === 'running'; }),
          }, t('testAll')),
          h('button', { type: 'button', className: 'orch__btn', onClick: gcOrphans }, t('gcOrphans')),
          state.message ? h('span', { className: msgClass }, state.message) : null),
        h('p', { className: 'orch__meta' }, t('sessions') + '：' + (data.sessions ?? 0) + ' · v' + (data.pluginVersion || '?')),
        (data.loadErrors && data.loadErrors.length > 0)
          ? h('section', { className: 'orch__group' },
            h('div', { className: 'orch__groupHead' }, t('loadErrors')),
            h('ul', { className: 'orch__meta' }, data.loadErrors.map(function (e, i) {
              return h('li', { key: i }, e);
            })))
          : null);
    }

    /** 错误可见外壳：渲染抛错时显示红字而不是空白（空白无法定位）。 */
    function wrap(Section) {
      return function Bound(props) {
        try {
          return Section(props);
        } catch (error) {
          return h('div', { className: 'orch__err' },
            h('strong', null, '折跃棱镜设置页渲染失败'),
            h('p', null, String((error && error.message) || error)));
        }
      };
    }

    function injectCss() {
      if (typeof document === 'undefined') return;
      var tagId = 'dsh-warp-prism/client.css';
      if (document.querySelector('style[data-plugin-css="' + tagId + '"]')) return;
      var tag = document.createElement('style');
      tag.dataset.plugin = 'dsh-warp-prism';
      tag.dataset.pluginCss = tagId;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    var inject = ['slots', 'locale'];
    function apply(ctx) {
      injectCss();
      try {
        var dispose = ctx.locale.register(NS, { zh: zh, en: en });
        if (typeof dispose === 'function') ctx.effect(function () { return dispose; }, 'workers: locale');
      } catch (_) { /* 无 locale：下方 t 回退中文硬编码 */ }
      var t;
      try {
        t = ctx.locale.bind ? ctx.locale.bind(NS) : function (k) { return zh[k] || k; };
      } catch (_) {
        t = function (k) { return zh[k] || k; };
      }

      var SettingsSection = wrap(SectionBody);
      var PaneTab = wrap(SectionBody);

      // 抄 dsh-pet：settings.section 用 generator + yield 注册。
      try {
        ctx.slots.inject('settings.section', function* () {
          yield ctx.slots.register({
            name: 'settings.section',
            id: 'warp-prism',
            order: 31,
            label: function () { try { return t('nav'); } catch (_) { return '折跃棱镜'; } },
            inject: function () { return { t: t }; },
          }, SettingsSection);
        });
      } catch (_) {
        // 无 settings.section 座：设置入口挂不上，不打断插件（config.yml 兜底仍可用）。
      }

      // 右栏「折跃棱镜」页：会话内直接切模式/加删探机，不用开设置。
      // 侧栏右栏在窄屏/未开时不存在，注册失败即跳过。
      try {
        ctx.inject(['sidebarRightTabs'], function (scoped) {
          scoped.effect(function () {
            var tabs = scoped.sidebarRightTabs ?? scoped.get?.('sidebarRightTabs');
            if (typeof tabs?.register !== 'function') return function () {};
            var disposeType = tabs.register({
              id: TAB_KIND,
              kind: TAB_KIND,
              title: function () { try { return t('paneTitle'); } catch (_) { return '折跃棱镜'; } },
              guide: [{
                id: TAB_KIND,
                order: 70,
                title: function () { try { return t('paneTitle'); } catch (_) { return '折跃棱镜'; } },
                description: function () { try { return t('intro'); } catch (_) { return ''; } },
              }],
            });
            return function () { if (typeof disposeType === 'function') disposeType(); };
          }, 'dsh-warp-prism: right sidebar tab type');

          scoped.slots.inject('sidebar.right.pane.tab', function () {
            return scoped.slots.register({
              name: 'sidebar.right.pane.tab',
              key: TAB_KIND,
              locale: NS,
            }, function (props) {
              return h(PaneTab, Object.assign({}, props, { t: t, variant: 'pane' }));
            });
          });

          scoped.slots.inject('sidebar.right.pane.tab.title', function () {
            return scoped.slots.register({
              name: 'sidebar.right.pane.tab.title',
              key: TAB_KIND,
            }, function () {
              return t('paneTitle');
            });
          });
        });
      } catch (_) {
        // 无右栏：只保留设置页入口。
      }

      // 会话头部入口按钮：点开右栏「折跃棱镜」页（宿主无 sidebarRight 时按钮不渲染）。
      try {
        ctx.inject(['sidebarRight'], function (scoped) {
          scoped.slots.inject('conversation.session.header.utilities', function () {
            return scoped.slots.register({
              name: 'conversation.session.header.utilities',
              id: 'warp-prism-open',
              order: 40,
            }, function () {
              return h('button', {
                type: 'button',
                className: 'orch__hdrBtn',
                title: t('paneTitle'),
                onClick: function () {
                  try {
                    var sidebar = scoped.sidebarRight ?? scoped.get?.('sidebarRight');
                    if (typeof sidebar?.openTab === 'function') sidebar.openTab(TAB_KIND, { revealIfOpened: true });
                  } catch (_) { /* 右栏打不开：静默 */ }
                },
              }, t('paneTitle'));
            });
          });
        });
      } catch (_) {
        // 无 sidebarRight 服务：不挂入口按钮。
      }
    }

    // 右栏 tab body 由宿主按钮点开（pane 里没有自己的开关按钮）：
    // 用会话头部工具条槽放一个「折跃棱镜」按钮，复用宿主 layout/侧栏服务。
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
