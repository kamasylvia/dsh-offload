/**
 * 手写 Config descriptor（零运行时依赖，不随宿主解析 schemastery 成败而挂）。
 *
 * 形状抄 `theme-presets/src/schema.mjs` 的 refs 结构（uid → refs，list/inner/
 * sKey/dict 引用自洽）；`test/config.test.js` 用真 schemastery 做结构对拍
 * （字段集 + 引用闭包一致即过，不逐字节比 uid 编号）。
 *
 * @module dsh-orchestration/schema
 */

/** 字段表：key → 描述（与 index.js mergeConfig 消费的键一致）。 */
export const FIELDS = Object.freeze({
  mode: { type: 'union', options: ['relay', 'orchestrator'], default: 'relay' },
  enabled: { type: 'array', inner: 'string', default: ['omp'] },
  broadcast: { type: 'dict', inner: 'boolean', sKey: 'string', default: {} },
  maxConcurrency: { type: 'number', min: 1, max: 8, default: 1 },
  stateDir: { type: 'string', default: '' },
  maxTime: { type: 'string', default: '2h' },
});

/** 行配置缺省（mergeConfig 的比对基准）。 */
export const ROW_DEFAULTS = Object.freeze({
  mode: 'relay',
  enabled: ['omp'],
  broadcast: {},
  maxConcurrency: 1,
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
    } else if (field.type === 'dict') {
      const inner = nextId();
      refs[inner] = { type: field.inner, meta: {} };
      const sKey = nextId();
      refs[sKey] = { type: field.sKey, meta: {} };
      const id = nextId();
      refs[id] = { type: 'dict', meta: { default: field.default }, inner, sKey };
      out[key] = id;
    } else if (field.type === 'number') {
      const id = nextId();
      refs[id] = { type: 'number', meta: { min: field.min, max: field.max, default: field.default } };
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
    if (typeof v !== 'string') throw new Error(`orchestration: ${key} 须为字符串`);
    return v;
  };
  return {
    mode: pick('mode', (v, k) => {
      if (v !== 'relay' && v !== 'orchestrator') throw new Error(`orchestration: ${k} 非法（仅 relay | orchestrator）`);
      return v;
    }, 'relay'),
    enabled: pick('enabled', (v, k) => {
      if (!Array.isArray(v) || v.some((id) => typeof id !== 'string')) throw new Error(`orchestration: ${k} 须为字符串数组`);
      return [...v];
    }, ['omp']),
    broadcast: pick('broadcast', (v, k) => {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`orchestration: ${k} 须为对象`);
      for (const [id, on] of Object.entries(v)) {
        if (on !== true && on !== false) throw new Error(`orchestration: ${k}[${id}] 非法`);
      }
      return { ...v };
    }, {}),
    maxConcurrency: pick('maxConcurrency', (v, k) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error(`orchestration: ${k} 须为 1-8 整数`);
      return n;
    }, 1),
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
      vendor: 'dsh-orchestration',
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
