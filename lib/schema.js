/**
 * 手写 Config descriptor（零运行时依赖，不随宿主解析 schemastery 成败而挂）。
 *
 * 形状抄 `theme-presets/src/schema.mjs` 的 refs 结构（uid → refs，list/inner/
 * sKey/dict 引用自洽）；`test/config.test.js` 用真 schemastery 做结构对拍
 * （字段集 + 引用闭包一致即过，不逐字节比 uid 编号）。
 *
 * @module dsh-warp-prism/schema
 */

/** 字段表：key → 描述（与 index.js mergeConfig 消费的键一致）。 */
export const FIELDS = Object.freeze({
  mode: { type: 'union', options: ['relay', 'orchestrator'], default: 'relay' },
  // 卡拉：independent = 斩断（探机各干各的不互通）；cooperative = 保留（探机互通进度）。
  orchestratorStyle: { type: 'union', options: ['independent', 'cooperative'], default: 'independent' },
  enabled: { type: 'array', inner: 'string', default: ['pi', 'omp'] },
  stateDir: { type: 'string', default: '' },
  maxTime: { type: 'string', default: '2h' },
});

/**
 * 插件自有配置（不进行 Config 行表单只活在 config.yml + 设置页自有表单）：
 * - proxyUrl：统一代理地址仅供本插件调用 CLI 子进程用不是 DSH 的代理，http(s)/socks5。
 * - proxyWorkers：每探机代理开关 {<id>: true|false}；缺省（无条目）一律关，只有手动打开才走代理。
 *
 * 模型与思考强度不归本插件管：探机用自己 CLI/供应商侧的配置（见 README「模型与思考强度」）。
 */

/** 行配置缺省（mergeConfig 的比对基准）。 */
export const ROW_DEFAULTS = Object.freeze({
  mode: 'relay',
  orchestratorStyle: 'independent',
  enabled: ['pi', 'omp'],
  stateDir: '',
  maxTime: '2h',
});

/**
 * 生成 refs 描述（引用自洽；uid 编号不保证与真库一致，只保证结构可解码）。
 */
export function buildRefs() {
  const refs = {};
  let uid = 0;
  const nextId = () => uid++;
  const out = {};
  const constId = (value) => {
    const id = nextId();
    refs[id] = { type: 'const', meta: {}, value };
    return id;
  };
  for (const [key, field] of Object.entries(FIELDS)) {
    if (field.type === 'union') {
      const list = field.options.map(constId);
      const id = nextId();
      refs[id] = { type: 'union', meta: { default: field.default }, list };
      out[key] = id;
    } else if (field.type === 'array') {
      const inner = nextId();
      refs[inner] = { type: field.inner, meta: {} };
      const id = nextId();
      refs[id] = { type: 'array', meta: { default: field.default }, inner };
      out[key] = id;
    } else {
      const id = nextId();
      const meta = field.default !== '' && field.default !== undefined ? { default: field.default } : {};
      refs[id] = { type: field.type, meta };
      out[key] = id;
    }
  }
  const objectId = nextId();
  refs[objectId] = { type: 'object', meta: { default: {} }, dict: out };
  return { uid: objectId, refs };
}

/** 校验一行行配置（非法抛错；成功回解析后的值）。 */
export function resolveConfig(value) {
  const section = value === null || typeof value !== 'object' ? {} : value;
  const pick = (key, check, fallback) => {
    const stored = section[key];
    return stored === undefined ? fallback : check(stored, key);
  };
  const asString = (v, key) => {
    if (typeof v !== 'string') throw new Error(`warp-prism: ${key} 须为字符串`);
    return v;
  };
  return {
    mode: pick('mode', (v, k) => {
      if (v !== 'relay' && v !== 'orchestrator') throw new Error(`warp-prism: ${k} 非法（仅 relay | orchestrator）`);
      return v;
    }, 'relay'),
    orchestratorStyle: pick('orchestratorStyle', (v, k) => {
      if (v !== 'independent' && v !== 'cooperative') throw new Error(`warp-prism: ${k} 非法（仅 independent | cooperative）`);
      return v;
    }, 'independent'),
    enabled: pick('enabled', (v, k) => {
      if (!Array.isArray(v) || v.some((id) => typeof id !== 'string')) throw new Error(`warp-prism: ${k} 须为字符串数组`);
      if (v.length === 0) throw new Error(`warp-prism: ${k} 至少保留 1 台探机`);
      return [...v];
    }, ['pi', 'omp']),
    stateDir: pick('stateDir', asString, ''),
    maxTime: pick('maxTime', asString, '2h'),
  };
}

const descriptor = buildRefs();

/** Cordis Config：同步解析 + toJSON 描述 + Standard Schema 标记。 */
export const Config = Object.assign(
  (value) => resolveConfig(value),
  {
    toJSON: () => descriptor,
    type: 'object',
    meta: { default: {} },
    dict: Object.fromEntries(
      Object.entries(descriptor.refs[descriptor.uid].dict).map(([key, id]) => [key, descriptor.refs[id]]),
    ),
    '~standard': {
      version: 1,
      vendor: 'dsh-warp-prism',
      validate: (value) => {
        try {
          return { value: resolveConfig(value) };
        } catch (error) {
          return { issues: [{ message: error.message }] };
        }
      },
    },
  },
);
