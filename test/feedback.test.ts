import { describe, expect, it, vi } from 'vitest';
import { buildCommands, createKeymap, type CommandId } from '../src/commands';
import { createWheelSteps } from '../src/util';
import type { Session } from '../src/session';

function setup(over: Partial<HTMLVideoElement> = {}) {
  const v = { volume: 0.5, muted: false, playbackRate: 1, currentTime: 50, duration: 100, paused: false, ended: false, ...over } as HTMLVideoElement;
  const flash = vi.fn();
  const session = { video: () => v, flash } as unknown as Session;
  const km = createKeymap(buildCommands(session));
  const say = (id: CommandId) => { flash.mockClear(); km.run(id); return flash.mock.calls[0]?.[0] ?? null; };
  return { v, say };
}

describe('조작 결과 표시', () => {
  it('볼륨·음소거·배속·탐색 결과를 알려 준다', () => {
    const { say } = setup();
    expect(say('volUp')).toEqual({ text: '55%', icon: 'volume' });
    expect(say('volDown')).toEqual({ text: '50%', icon: 'volume' });
    expect(say('mute')).toEqual({ text: '음소거', icon: 'muted' });
    expect(say('volDown')).toEqual({ text: '음소거', icon: 'muted' });
    expect(say('mute')).toEqual({ text: '45%', icon: 'volume' });
    expect(say('rateUp')).toEqual({ text: '1.25x' });
    expect(say('rateReset')).toEqual({ text: '1x' });
    expect(say('rateCycle')).toEqual({ text: '1.25x' });
    expect(say('back5')).toEqual({ text: '−5초' });
    expect(say('fwd10')).toEqual({ text: '+10초' });
  });

  it('움직이지 않은 탐색과 재생/일시정지는 표시하지 않는다', () => {
    expect(setup({ currentTime: 0 }).say('back5')).toBeNull();
    expect(setup({ duration: Infinity }).say('fwd5')).toBeNull();
    const pause = vi.fn();
    expect(setup({ pause } as Partial<HTMLVideoElement>).say('play')).toBeNull();
    expect(pause).toHaveBeenCalled();
  });
});

describe('휠 단계', () => {
  const run = (list: Partial<WheelEvent>[]) => {
    const step = createWheelSteps();
    return list.map((e) => step({ deltaX: 0, deltaY: 0, deltaMode: 0, timeStamp: 0, ...e } as WheelEvent));
  };
  it('마우스 휠 한 칸 = 한 단계', () => {
    expect(run([{ deltaY: 100 }, { deltaY: -120 }, { deltaY: 3, deltaMode: 1 }, { deltaX: -100 }])).toEqual([1, -1, 1, -1]);
  });
  it('터치패드의 잘게 쪼개진 움직임은 모아서 한 단계', () => {
    const r = run(Array.from({ length: 20 }, () => ({ deltaY: 4 })));
    expect(r.filter(Boolean)).toEqual([1]);
  });
  it('방향이 바뀌거나 잠시 쉬면 처음부터 모은다', () => {
    expect(run([{ deltaY: 40 }, { deltaY: -20 }, { deltaY: -20 }])).toEqual([0, 0, 0]);
    expect(run([{ deltaY: 40, timeStamp: 0 }, { deltaY: 40, timeStamp: 1000 }])).toEqual([0, 0]);
  });
});
