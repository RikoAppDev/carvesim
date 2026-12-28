import { describe, expect, it } from 'vitest';
import { translate } from '../src/ui/i18n';
import { LONGEST, Notices, type Notice } from '../src/ui/notices';

const DT = 1 / 60;
const n = (key: string, kind: Notice['kind'], text = key): Notice => ({ key, text, kind, tone: 'info' });
/** Seconds for which each text was on the line, in the order of their first appearance. */
const watch = (q: Notices, seconds: number, speed = 0): Map<string, number> => {
  const seen = new Map<string, number>();
  for (let t = 0; t < seconds; t += DT) {
    const s = q.update(DT, speed);
    if (s) seen.set(s.text, (seen.get(s.text) ?? 0) + DT);
  }
  return seen;
};

describe('messages of the run', () => {
  it('come one at a time, the most important first', () => {
    const q = new Notices();
    q.say(n('info', 'info'));
    q.say(n('rule', 'rule'));
    q.say(n('danger', 'danger'));
    expect([...watch(q, 8).keys()]).toEqual(['danger', 'rule', 'info']);
  });

  it('stay long enough to be read and never longer than the limit', () => {
    const q = new Notices();
    q.say(n('a', 'info', 'Short'));
    q.say(n('b', 'info', 'A sentence that is much longer than anything that should stand here'));
    const [short, long] = [...watch(q, 8).values()];
    expect(short).toBeGreaterThan(1.2);
    expect(long).toBeGreaterThan(short);
    expect(long).toBeLessThanOrEqual(LONGEST + 2 * DT);
  });

  it('give way at once to something more important and come back when nobody could read them', () => {
    const q = new Notices();
    q.say(n('info', 'info'));
    watch(q, 0.3);
    q.say(n('danger', 'danger'));
    expect(q.update(DT, 0)?.text).toBe('danger');
    expect([...watch(q, 5).keys()]).toEqual(['danger', 'info']);
  });

  it('show the newest of a race at once: what was before it is history', () => {
    const q = new Notices();
    q.say(n('missed 1', 'race'));
    watch(q, 0.4);
    q.say(n('missed 2', 'race'));
    q.say(n('finish', 'race'));
    expect([...watch(q, 6).keys()]).toEqual(['finish']);
  });

  it('do not bring up the same rule again within half a minute', () => {
    const q = new Notices();
    q.say(n('rule 3', 'rule', 'first'));
    watch(q, 4);
    q.say(n('rule 3', 'rule', 'second'));
    expect(watch(q, 4).size).toBe(0);
    watch(q, 30);
    q.say(n('rule 3', 'rule', 'third'));
    expect([...watch(q, 4).keys()]).toEqual(['third']);
  });

  it('wait with information until the skier is slow, but not with a danger', () => {
    const q = new Notices();
    q.say(n('info', 'info'));
    q.say(n('danger', 'danger'));
    expect([...watch(q, 6, 15).keys()]).toEqual(['danger']);
    expect([...watch(q, 3, 4).keys()]).toEqual(['info']);
  });

  it('are dropped when they come too late to make sense', () => {
    const q = new Notices();
    q.say(n('gate', 'race'));
    for (let t = 0; t < 2; t += DT) q.update(DT, 0, true);
    expect(watch(q, 3).size).toBe(0);
  });
});

describe('hints', () => {
  it('stand until they are taken back and make room for messages', () => {
    const q = new Notices();
    q.hold('go', { text: 'hint', kind: 'hint' });
    expect(watch(q, 20).get('hint')).toBeGreaterThan(19);
    q.say(n('rule', 'rule'));
    expect(q.update(DT, 0)?.text).toBe('rule');
    watch(q, 3);
    expect(q.shown?.text).toBe('hint');
    q.hold('go', null);
    expect(q.update(DT, 0)).toBe(null);
  });

  it('show the newest of several', () => {
    const q = new Notices();
    q.hold('lift', { text: 'old', kind: 'hint' });
    q.hold('look', { text: 'new', kind: 'hint' });
    q.hold('lift', { text: 'old', kind: 'hint' });
    expect(q.update(DT, 0)?.text).toBe('new');
    q.hold('look', null);
    expect(q.update(DT, 0)?.text).toBe('old');
  });

  it('end after their time, although they are held every frame', () => {
    const q = new Notices();
    let seen = 0;
    for (let t = 0; t < 10; t += DT) {
      q.hold('a', { text: 'hint', kind: 'hint', for: 3 });
      if (q.update(DT, 0)) seen += DT;
    }
    expect(seen).toBeCloseTo(3, 1);
  });

  it('that ask for something push everything but a danger aside', () => {
    const q = new Notices();
    q.say(n('place', 'place'));
    watch(q, 0.2);
    q.hold('off', { text: 'get off', kind: 'ask' });
    expect(q.update(DT, 0)?.text).toBe('get off');
    q.say(n('danger', 'danger'));
    expect(q.update(DT, 0)?.text).toBe('danger');
    watch(q, 3);
    expect(q.shown?.text).toBe('get off');
  });
});

describe('texts on the line', () => {
  const what = ['too_near', 'bumped', 'collided', 'left_scene'];
  const single = ['was_hit', 'was_near', 'cleared', 'withdrawn', 'they_are_fine', 'help_is_there', 'duty_stay', 'duty_return', 'duty_wait', 'duty_check', 'foot_on_run', 'foot_steep_touch', 'foot_no_room', 'foot_lift', 'foot_self_touch', 'cue_queue_touch', 'cue_fast_touch', 'cue_ready_touch', 'cue_drag_touch', 'cue_line', 'cue_bar', 'cue_early', 'cue_belt', 'dsq_gate', 'th_go', 'th_turn', 'th_stop', 'th_look', ...['full', 'rail', 'skis', 'closed', 'late', 'missed', 'helped', 'clear', 'thanks', 'way'].map((k) => `say_${k}`)];

  it.each(['sk', 'en'] as const)('are one short line each (%s)', (l) => {
    const all = single.map((k) => translate(k, l));
    for (const w of what) for (const r of [1, 2, 3, 4, 5, 6, 9, 10]) all.push(`${translate(w, l)}: ${translate(`rule_${r}_short`, l)}`);
    for (const w of what) all.push(`${translate(w, l)}: ${translate('last_warning', l)}`);
    for (const t of all) {
      expect(t.length, t).toBeLessThanOrEqual(40);
      expect(t, t).not.toMatch(/_|\[/);
    }
  });
});
