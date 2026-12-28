import { Writer } from '../motion/recording';
import type { Game } from './game';

/** A forgotten recording ends by itself, ms. */
const LONGEST = 12 * 60 * 1000;

/**
 * With ?debug the key N records what the tracker sees of the body: points and times, never the picture.
 * The second press saves them into a file on this computer.
 */
export class Recorder {
  private writer: Writer | null = null;
  private started = '';
  private t0 = 0;
  private spoken = 0;
  private readonly dot = document.createElement('i');

  constructor(private readonly game: Game) {
    this.dot.className = 'recording';
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyN' && !e.repeat && !e.metaKey && !e.ctrlKey && !(e.target instanceof HTMLInputElement)) this.toggle();
    });
  }

  toggle(): void {
    if (this.writer) void this.save();
    else this.start();
  }

  private start(): void {
    const { game } = this;
    this.t0 = performance.now();
    this.started = new Date().toISOString();
    this.writer = new Writer(this.t0);
    this.spoken = 0;
    document.body.append(this.dot);
    game.ui.toast(game.ui.t('tr_rec_on'), 'good');
    game.tracker.tap = (data, t, aspect) => this.add(data, t, aspect);
  }

  private add(data: Float32Array | null, t: number, aspect: number): void {
    const w = this.writer!;
    const { tracker: b, stage, sim } = this.game;
    const now = performance.now();
    if (now - this.t0 > LONGEST) return void this.save();
    // The switches first: they were set before this result arrives in the solver.
    w.note(t, 'aspect', Math.round(aspect * 1000) / 1000);
    w.note(t, 'whole', b.whole ? 1 : 0);
    w.note(t, 'seek', b.seeking ? 1 : 0);
    w.note(t, 'rest', b.rest ? 1 : 0);
    w.note(t, 'hands', b.handsOn ? 1 : 0);
    w.note(t, 'slow', b.slowLeft);
    w.note(t, 'gain', Math.round(b.gain * 100) / 100);
    if (!b.calibrated) w.note(t, 'neutral', '');
    else if (this.last !== b.neutral || w.frames === 0) w.note(t, 'neutral', JSON.stringify(b.neutral, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)));
    this.last = b.neutral;
    // What the game made of it so far.
    const p = b.pose;
    w.note(t, 'turn', Math.sign(p.turn));
    w.note(t, 'stop', Math.sign(p.stop));
    w.note(t, 'brake', p.brake > 0 ? 1 : 0);
    w.note(t, 'push', p.push ? 1 : 0);
    w.note(t, 'hop', p.hop ? 1 : 0);
    w.note(t, 'act', stage.view.act);
    w.note(t, 'say', stage.view.say);
    if (sim) {
      w.note(t, 'mode', sim.state.mode);
      if (t - this.spoken > 500) {
        this.spoken = t;
        w.note(t, 'speed', Math.round(sim.state.speed * 3.6));
      }
    }
    w.add(data, t, now - t);
  }
  private last: unknown = null;

  private async save(): Promise<void> {
    const { game } = this;
    const r = this.writer!.finish(this.started, navigator.userAgent);
    this.writer = null;
    game.tracker.tap = null;
    this.dot.remove();
    if (!r.times.length) return game.ui.toast(game.ui.t('tr_rec_none'), 'bad');
    const packed = await new Response(new Blob([JSON.stringify(r)]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    const name = `carvesim-motion-${this.started.slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.json.gz`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(packed);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    game.ui.toast(`${game.ui.t('tr_rec_off')} ${name}`, 'good');
  }
}
