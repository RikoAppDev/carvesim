import { afterEach, describe, expect, it, vi } from 'vitest';
import { touchOnly } from '../src/ui/device';

const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const COMPUTER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

/** A browser that answers media queries from what it takes its main pointer for. */
function device(userAgent: string, maxTouchPoints: number, pointer: 'coarse' | 'fine', hover: 'none' | 'hover'): void {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: [...q.matchAll(/\((pointer|hover): (\w+)\)/g)].every(([, name, value]) => (name === 'pointer' ? pointer : hover) === value),
  }));
}

describe('what counts as a phone or tablet', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is every device that names the finger as its main pointer', () => {
    device(IPHONE, 5, 'coarse', 'none');
    expect(touchOnly()).toBe(true);
    device(ANDROID, 5, 'coarse', 'none');
    expect(touchOnly()).toBe(true);
  });

  it('is an Android phone whose touch screen calls itself a touchpad', () => {
    device(ANDROID, 5, 'coarse', 'hover');
    expect(touchOnly()).toBe(true);
    device(ANDROID, 5, 'fine', 'hover');
    expect(touchOnly()).toBe(true);
  });

  it('is no computer, with a touch screen or without, and no television', () => {
    device(COMPUTER, 0, 'fine', 'hover');
    expect(touchOnly()).toBe(false);
    device(COMPUTER, 10, 'fine', 'hover');
    expect(touchOnly()).toBe(false);
    device(ANDROID, 0, 'fine', 'hover');
    expect(touchOnly()).toBe(false);
  });
});
