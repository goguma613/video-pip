import { beforeEach, describe, expect, it } from 'vitest';
import { createTracker } from '../src/tracker';

function video(id: string, rect: { x?: number; y?: number; w: number; h: number }, playing: boolean): HTMLVideoElement {
  const v = document.createElement('video');
  v.id = id;
  const { x = 0, y = 0, w, h } = rect;
  v.getBoundingClientRect = () => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
  Object.defineProperties(v, { paused: { get: () => !playing }, ended: { get: () => false }, readyState: { get: () => 4 } });
  document.body.append(v);
  return v;
}

describe('대상 영상 고르기', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    for (const [k, n] of [['clientWidth', 1000], ['clientHeight', 800]] as const) {
      Object.defineProperty(document.documentElement, k, { configurable: true, get: () => n });
    }
  });
  const tracker = () => createTracker(document, { id: 't', title: () => '' });

  it('직접 고른 영상이 보이는 동안은 그 영상을 우선한다', () => {
    const a = video('a', { w: 400, h: 225 }, false);
    video('b', { y: 300, w: 640, h: 360 }, true);
    const t = tracker();
    t.setManual(a);
    expect(t.pick()).toBe(a);
  });

  it('직접 고른 영상이 숨겨졌거나 화면 밖이면 지금 보는 영상을 고른다', () => {
    const b = video('b', { y: 300, w: 640, h: 360 }, true);
    for (const rect of [{ w: 0, h: 0 }, { y: -900, w: 640, h: 360 }]) {
      const a = video('a', rect, false);
      const t = tracker();
      t.setManual(a);
      expect(t.pick()).toBe(b);
      a.remove();
    }
  });
});
