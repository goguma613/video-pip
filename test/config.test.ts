import { describe, expect, it, vi } from 'vitest';
import { createConfig, DEFAULTS, localBackend, migrateV1, sanitize, siteKey, type Backend, type Config } from '../src/config';

function memoryStorage(init: Record<string, string> = {}): Storage {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

function memoryBackend(initial: unknown = null) {
  let stored = initial;
  const write = vi.fn((c: Config) => { stored = c; });
  const backend: Backend = { read: () => stored, write };
  return { backend, write, stored: () => stored };
}

describe('설정', () => {
  it('손상된 값은 기본값으로', () => {
    expect(sanitize(null)).toEqual(DEFAULTS);
    expect(sanitize('x')).toEqual(DEFAULTS);
    const s = sanitize({ pipLongEdge: 'big', autoTabPip: 1, launcher: null, disabledSites: [1, '', 'a.com', 'a.com'] });
    expect(s).toEqual({ ...DEFAULTS, disabledSites: ['a.com'] });
  });

  it('창 크기는 범위 안으로', () => {
    expect(sanitize({ pipLongEdge: 10 }).pipLongEdge).toBe(240);
    expect(sanitize({ pipLongEdge: 99999 }).pipLongEdge).toBe(1920);
    expect(sanitize({ pipLongEdge: 640.6 }).pipLongEdge).toBe(641);
  });

  it('사이트 키는 www. · m. 를 뗀다', () => {
    expect(siteKey('www.YouTube.com')).toBe('youtube.com');
    expect(siteKey('m.youtube.com')).toBe('youtube.com');
    expect(siteKey('tv.naver.com')).toBe('tv.naver.com');
  });

  it('v1 설정은 남은 기능 값만 옮기고 v1 키를 지운다', () => {
    expect(migrateV1({ pipSize: { w: 320, h: 180 }, autoPip: true, onboarded: true, zoom: 2 }))
      .toEqual({ pipLongEdge: 320, autoTabPip: true, hinted: true });
    const v1 = memoryStorage({ __videoPip_cfg: JSON.stringify({ pipSize: { w: 900, h: 506 }, autoPip: true }) });
    const mem = memoryBackend();
    const cfg = createConfig(mem.backend, 'youtube.com', v1);
    expect(cfg.get().pipLongEdge).toBe(900);
    expect(cfg.get().autoTabPip).toBe(true);
    expect(v1.getItem('__videoPip_cfg')).toBeNull();
    expect(mem.write).toHaveBeenCalledTimes(1); // 즉시 저장(v1 키를 지웠으니)
  });

  it('v2 저장본이 있으면 v1은 무시한다', () => {
    const v1 = memoryStorage({ __videoPip_cfg: JSON.stringify({ autoPip: true }) });
    const cfg = createConfig(memoryBackend({ ...DEFAULTS, launcher: false }).backend, 'a.com', v1);
    expect(cfg.get().autoTabPip).toBe(false);
    expect(cfg.get().launcher).toBe(false);
    expect(v1.getItem('__videoPip_cfg')).not.toBeNull();
  });

  it('저장은 묶어서 한 번, flush로 즉시', () => {
    const mem = memoryBackend();
    const cfg = createConfig(mem.backend, 'a.com', null);
    cfg.set({ pipLongEdge: 500 });
    cfg.set({ pipLongEdge: 600 });
    expect(mem.write).not.toHaveBeenCalled();
    cfg.flush();
    expect(mem.write).toHaveBeenCalledTimes(1);
    expect((mem.stored() as Config).pipLongEdge).toBe(600);
  });

  it('이 사이트 끄기/켜기와 구독', () => {
    const cfg = createConfig(memoryBackend().backend, 'a.com', null);
    const seen = vi.fn();
    cfg.subscribe(seen);
    cfg.setSiteDisabled(true);
    expect(cfg.siteDisabled()).toBe(true);
    expect(cfg.get().disabledSites).toEqual(['a.com']);
    cfg.setSiteDisabled(false);
    expect(cfg.siteDisabled()).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('localStorage 백엔드: 없으면 null, 깨졌으면 기본값', () => {
    const s = memoryStorage();
    const b = localBackend(s);
    expect(b.read()).toBeNull();
    s.setItem('vpip:v2', '{broken');
    expect(sanitize(b.read())).toEqual(DEFAULTS);
    b.write({ ...DEFAULTS, launcher: false });
    expect(JSON.parse(s.getItem('vpip:v2')!).launcher).toBe(false);
  });

  it('여러 탭: 저장할 때 내가 바꾼 항목만 덮어쓴다', () => {
    const mem = memoryBackend();
    const a = createConfig(mem.backend, 'a.com', null);
    const b = createConfig(mem.backend, 'b.com', null);
    a.set({ autoTabPip: true });
    a.setSiteDisabled(true);
    a.flush();
    const seen = vi.fn();
    b.subscribe(seen);
    b.set({ launcher: false });
    b.setSiteDisabled(true);
    b.flush();
    const c = mem.stored() as Config;
    expect(c).toMatchObject({ autoTabPip: true, launcher: false });
    expect([...c.disabledSites].sort()).toEqual(['a.com', 'b.com']);
    expect(b.get().autoTabPip).toBe(true);            // 다른 탭의 변경도 반영
    expect(seen).toHaveBeenLastCalledWith(b.get());
    a.setSiteDisabled(false);
    a.flush();
    expect((mem.stored() as Config).disabledSites).toEqual(['b.com']);
  });

  it('여러 탭: 저장한 뒤에는 다시 내 옛값으로 되돌리지 않는다', () => {
    const mem = memoryBackend();
    const a = createConfig(mem.backend, 'a.com', null);
    const b = createConfig(mem.backend, 'a.com', null);
    a.set({ autoTabPip: true });
    a.flush();
    b.set({ autoTabPip: false });
    b.flush();
    a.set({ pipLongEdge: 700 });
    a.flush();
    expect(mem.stored()).toMatchObject({ autoTabPip: false, pipLongEdge: 700 });
  });

  it('여러 탭: 다른 탭의 변경을 바로 반영하되, 저장 전인 내 변경은 지킨다', () => {
    let changed = () => {};
    const mem = memoryBackend();
    const a = createConfig({ ...mem.backend, watch: (cb) => { changed = cb; } }, 'a.com', null);
    const seen = vi.fn();
    a.subscribe(seen);
    a.set({ launcher: false });
    mem.backend.write({ ...DEFAULTS, quality: 'max' });
    changed();
    expect(a.get()).toMatchObject({ launcher: false, quality: 'max' });
    expect(seen).toHaveBeenCalledTimes(2);
    changed();
    expect(seen).toHaveBeenCalledTimes(2); // 바뀐 게 없으면 알리지 않음
  });

  it('저장본이 지워지거나 깨져도 지금 설정을 잃지 않는다', () => {
    const s = memoryStorage();
    const cfg = createConfig(localBackend(s), 'a.com', null);
    cfg.set({ autoTabPip: true });
    cfg.flush();
    for (const broken of [null, '{broken', '[]']) {
      s.clear();
      if (broken) s.setItem('vpip:v2', broken);
      cfg.set({ launcher: false });
      cfg.flush();
      expect(JSON.parse(s.getItem('vpip:v2')!)).toMatchObject({ autoTabPip: true, launcher: false });
    }
  });

  it('localStorage 백엔드: 다른 탭의 저장(storage 이벤트)만 알린다', () => {
    const cb = vi.fn();
    localBackend(memoryStorage()).watch!(cb);
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(cb).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent('storage', { key: 'vpip:v2' }));
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
