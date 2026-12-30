import { clamp, debounce, warn } from './util';

export interface Config {
  schema: 2;
  /** 마지막 PiP 창의 긴 변(px). 짧은 변은 영상 비율로 계산 */
  pipLongEdge: number;
  /** 탭 전환 시 자동 PIP */
  autoTabPip: boolean;
  /** 영상 위 ⧉ 버튼 표시 */
  launcher: boolean;
  /** 버튼·자동 PIP를 끈 사이트 (www. · m. 제거한 호스트) */
  disabledSites: string[];
  /** PiP 창 첫 진입 힌트를 보여 줬는지 */
  hinted: boolean;
  /** 화질 선호: 사이트에 맡김(auto) / 영상마다 최고 화질(max). 화질 전환을 지원하는 사이트(유튜브)에서만 */
  quality: 'auto' | 'max';
}

export const DEFAULTS: Readonly<Config> = {
  schema: 2,
  pipLongEdge: 480,
  autoTabPip: false,
  launcher: true,
  disabledSites: [],
  hinted: false,
  quality: 'auto',
};

export const LONG_EDGE_MIN = 240;
export const LONG_EDGE_MAX = 1920;

const KEY = 'vpip:v2';
const V1_KEY = '__videoPip_cfg';

/** 손상되거나 낯선 값은 기본값으로 바꾼다. */
export function sanitize(raw: unknown): Config {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const sites = Array.isArray(r.disabledSites)
    ? r.disabledSites.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length < 256)
    : [];
  return {
    schema: 2,
    pipLongEdge: Math.round(clamp(num(r.pipLongEdge, DEFAULTS.pipLongEdge), LONG_EDGE_MIN, LONG_EDGE_MAX)),
    autoTabPip: bool(r.autoTabPip, DEFAULTS.autoTabPip),
    launcher: bool(r.launcher, DEFAULTS.launcher),
    disabledSites: [...new Set(sites)].slice(0, 500),
    hinted: bool(r.hinted, DEFAULTS.hinted),
    quality: r.quality === 'max' ? 'max' : 'auto',
  };
}

/** v1 저장본에서 v2에 남은 기능의 값만 옮긴다. */
export function migrateV1(raw: unknown): Partial<Config> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const out: Partial<Config> = {};
  const { w, h } = r.pipSize ?? {};
  if (typeof w === 'number' && typeof h === 'number') out.pipLongEdge = Math.max(w, h);
  if (typeof r.autoPip === 'boolean') out.autoTabPip = r.autoPip;
  if (typeof r.onboarded === 'boolean') out.hinted = r.onboarded;
  return out;
}

export function siteKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^(www|m)\./, '');
}

export interface Backend {
  /** 저장본이 없으면 null */
  read(): unknown;
  write(cfg: Config): void;
  /** 다른 탭이 저장본을 바꿨을 때 알림(지원하는 저장소만) */
  watch?(cb: () => void): void;
}

export function gmBackend(): Backend | null {
  if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return null;
  const get = GM_getValue, set = GM_setValue;
  return { read: () => get(KEY, null), write: (cfg) => set(KEY, cfg) };
}

export function localBackend(storage: Storage | null): Backend {
  let memory: Config | null = null;
  return {
    read() {
      if (!storage) return memory;
      const s = storage.getItem(KEY);
      if (s == null) return null;
      try { return JSON.parse(s); } catch { return {}; }
    },
    write(cfg) {
      memory = cfg;
      try { storage?.setItem(KEY, JSON.stringify(cfg)); } catch (e) { warn('설정 저장 실패', e); }
    },
    watch(cb) {
      window.addEventListener('storage', (e) => { if (e.key === KEY) cb(); });
      window.addEventListener('pageshow', (e) => { if (e.persisted) cb(); }); // 뒤로 가기로 되살아난 페이지는 그동안의 알림을 못 받았다
    },
  };
}

export function safeLocalStorage(): Storage | null {
  try { const s = window.localStorage; s.getItem(KEY); return s; } catch { return null; }
}

/** 끈 사이트 목록은 setSiteDisabled로만 바꾼다(여러 탭의 변경을 합칠 수 있게) */
export type ConfigPatch = Partial<Omit<Config, 'schema' | 'disabledSites'>>;

export interface ConfigStore {
  get(): Readonly<Config>;
  set(patch: ConfigPatch): void;
  siteDisabled(): boolean;
  setSiteDisabled(off: boolean): void;
  subscribe(fn: (cfg: Readonly<Config>) => void): () => void;
  flush(): void;
}

/**
 * @param host  siteKey()로 정규화한 현재 사이트
 * @param v1    v1 설정이 있던 사이트 저장소(localStorage). 있으면 1회 이관 후 지운다.
 */
export function createConfig(backend: Backend, host: string, v1: Storage | null): ConfigStore {
  let raw: unknown = null;
  try { raw = backend.read(); } catch (e) { warn('설정 읽기 실패', e); }
  let migrated = false;
  if (raw == null && v1) {
    try {
      const old = v1.getItem(V1_KEY);
      if (old) {
        raw = { ...DEFAULTS, ...migrateV1(JSON.parse(old)) };
        v1.removeItem(V1_KEY);
        migrated = true;
      }
    } catch (e) { warn('v1 설정 이관 실패', e); }
  }
  let cfg = sanitize(raw);
  const subs = new Set<(c: Readonly<Config>) => void>();
  if (migrated) backend.write(cfg);

  // 여러 탭이 같은 저장본을 쓴다. 통째로 덮어쓰면 다른 탭의 변경이 사라지므로,
  // 이 탭에서 바꾸고 아직 저장하지 않은 것(pending)만 최신 저장본 위에 얹는다.
  let pending: ConfigPatch = {};
  let pendingOff: boolean | null = null; // 이 사이트 끄기/켜기

  function merged(): Config {
    let base: Config = cfg;
    try {
      const stored = backend.read() as Partial<Config> | null;
      if (stored?.schema === 2) base = sanitize(stored); // 지워졌거나 깨졌으면 지금 설정을 그대로 쓴다
    } catch (e) { warn('설정 읽기 실패', e); }
    const next = { ...base, ...pending };
    if (pendingOff !== null) {
      const rest = base.disabledSites.filter((s) => s !== host);
      next.disabledSites = pendingOff ? [...rest, host] : rest;
    }
    return sanitize(next);
  }
  function apply(next: Config, always = false): void {
    if (!always && JSON.stringify(next) === JSON.stringify(cfg)) return;
    cfg = next;
    subs.forEach((fn) => { try { fn(cfg); } catch (e) { warn(e); } });
  }
  const save = debounce(() => {
    const next = merged();
    pending = {};
    pendingOff = null;
    backend.write(next);
    apply(next);
  }, 300);
  backend.watch?.(() => apply(merged()));

  return {
    get: () => cfg,
    set(patch) {
      pending = { ...pending, ...patch };
      apply(sanitize({ ...cfg, ...patch }), true);
      save();
    },
    siteDisabled: () => cfg.disabledSites.includes(host),
    setSiteDisabled(off) {
      pendingOff = off;
      const rest = cfg.disabledSites.filter((s) => s !== host);
      apply({ ...cfg, disabledSites: off ? [...rest, host] : rest }, true);
      save();
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    flush: () => save.flush(),
  };
}
