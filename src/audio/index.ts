import { SEG_STRIDE, type Environment, type SkierState } from '../core/types';
import { SkierEvents, type Cue } from './events';

export type Sound = 'gate' | 'start' | 'beep' | 'finish' | 'crash' | 'click' | 'miss' | 'step' | 'bump' | 'wood' | 'person' | 'branches' | 'marker' | 'net' | 'shout' | 'ready' | 'done' | 'lost' | 'stop';

/**
 * Ridge spacing of groomed corduroy, metres. An edge lies across some twenty uneven ridges at once, so crossing them
 * gives no tone: the hiss of the edge is only rougher around speed / spacing.
 */
const CORDUROY = 0.065;
/** Depth of the edge chatter; the narrow low band of the noise is some twenty times weaker than the noise. */
const CHATTER = 15;

interface Band {
  filter: BiquadFilterNode;
  gain: GainNode;
}

/** Highest sample that leaves the engine: just under -1 dBFS. Below `KNEE` the signal is not touched. */
const CEILING = 0.89;
const KNEE = 0.7;
/** Seconds over which the sound goes away and comes back: short, and long enough not to click. */
const FADE = 0.04;
/** Metres within which other people are heard. */
const CROWD_NEAR = 18;

const vary = (x: number, by: number) => x * (1 + by * (2 * Math.random() - 1));

/** Everything is synthesised from noise and oscillators driven by the physics state; no samples. */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** Sounds of the run; silent while it is paused. */
  private world!: GainNode;
  /** Everything; silent while the page is hidden. */
  private out!: GainNode;
  private volume = 0.8;
  private wanted = false;
  private hushed = false;
  private wind!: Band;
  private gust!: Band;
  private glide!: Band;
  private powder!: Band;
  private scrape!: Band;
  private ridges!: Band;
  private needles!: Band;
  private chatter!: Band;
  private pan!: StereoPannerNode;
  private lift!: { osc: OscillatorNode; gain: GainNode };
  private slide!: Band;
  private murmur!: Band;
  private babble!: Band;
  private others!: Band;
  private noise!: AudioBuffer;
  private acc = 0;
  private t = 0;
  private chat = 0;
  /** How hard boughs brush over the jacket, 0..1; fades when nothing touches them. */
  private brushed = 0;
  private readonly events = new SkierEvents();

  constructor() {
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', () => this.visibility(document.hidden));
    /*
     * A browser starts sound only after a click or a key; a gamepad does not count, so the next one of those is taken.
     * Of a finger only its end counts. After a call the sound of a phone comes back in the same way.
     */
    const unlock = () => {
      if (this.locked) this.start();
    };
    for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown']) addEventListener(type, unlock, true);
  }

  /** The browser still holds the sound back. */
  get locked(): boolean {
    return this.wanted && this.ctx !== null && this.ctx.state !== 'running' && !document.hidden;
  }

  /** A browser may refuse, or not answer before the next touch. */
  private start(): Promise<void> {
    return this.ctx!.resume().catch(() => undefined);
  }

  /** Starts the engine without bringing back the sounds of a paused run: for the menus. */
  async unlock(): Promise<void> {
    if (!this.ctx) this.build();
    this.wanted = true;
    if (this.ctx!.state !== 'running') await this.start();
  }

  /** Opens the sound output ahead, while the player waits anyway: it can take long to answer. */
  prepare(): void {
    if (this.ctx || !navigator.userActivation?.hasBeenActive) return;
    this.build();
    void this.ctx!.suspend();
  }

  /** The run goes on. */
  resume(): Promise<void> {
    this.hushed = false;
    if (this.ctx) this.ramp(this.world, 1);
    return this.unlock();
  }

  /** The run stands still: its sounds go away, the menus can still click. */
  suspend(): void {
    this.hushed = true;
    if (this.ctx) this.ramp(this.world, 0);
  }

  private ramp(node: GainNode, to: number): void {
    const t = this.ctx!.currentTime;
    node.gain.cancelScheduledValues(t);
    node.gain.setValueAtTime(node.gain.value, t);
    node.gain.linearRampToValueAtTime(to, t + FADE);
  }

  private visibility(hidden: boolean): void {
    const c = this.ctx;
    if (!c) return;
    if (!hidden && this.wanted) void this.start();
    this.ramp(this.out, hidden ? 0 : 1);
    if (hidden) setTimeout(() => document.hidden && void c.suspend().catch(() => undefined), FADE * 2000);
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.05);
  }

  private build(): void {
    const c = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = c;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.16;
    this.master = c.createGain();
    this.master.gain.value = this.volume * this.volume;
    /* The compressor lets short peaks through; the curve after it does not. */
    const half = c.createGain();
    half.gain.value = 0.5;
    const clip = c.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 1024 - 1) * 2;
      const a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < KNEE ? a : KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
    }
    clip.curve = curve;
    this.out = c.createGain();
    this.master.connect(limiter).connect(half).connect(clip).connect(this.out).connect(c.destination);
    this.world = c.createGain();
    this.world.gain.value = this.hushed ? 0 : 1;
    this.world.connect(this.master);

    const n = c.sampleRate * 4;
    this.noise = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = this.noise.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }

    const snow = c.createGain();
    this.pan = c.createStereoPanner();
    snow.connect(this.pan).connect(this.world);
    const trem = c.createGain();
    trem.connect(snow);

    this.wind = this.band('bandpass', 300, 0.55, this.world, 0.83);
    this.gust = this.band('bandpass', 900, 1.6, this.world, 1.13);
    /* A body sliding on the snow, the voices around a station and the skis of somebody passing. */
    this.slide = this.band('bandpass', 700, 0.5, this.world, 0.89);
    this.murmur = this.band('bandpass', 430, 2.5, this.world, 0.61);
    this.babble = this.band('bandpass', 1150, 3.5, this.world, 0.77);
    this.others = this.band('bandpass', 2600, 0.7, this.world, 1.07);
    this.glide = this.band('bandpass', 3200, 0.5, snow, 1);
    this.powder = this.band('lowpass', 620, 0.7, snow, 0.71);
    this.scrape = this.band('bandpass', 1900, 0.8, trem, 0.94);

    this.ridges = this.band('bandpass', 240, 0.6, snow, 0.67);
    this.needles = this.band('bandpass', 4600, 0.5, this.world, 0.93);

    // Edge chatter on hard snow: the ski sticks and slips some 15-25 times a second, never twice after the same time.
    this.chatter = this.band('bandpass', 18, 0.8, trem.gain, 0.59);

    const lo = c.createOscillator();
    lo.type = 'triangle';
    lo.frequency.value = 58;
    const lg = c.createGain();
    lg.gain.value = 0;
    lo.connect(lg).connect(this.world);
    lo.start();
    this.lift = { osc: lo, gain: lg };
  }

  private band(type: BiquadFilterType, freq: number, q: number, to: AudioNode | AudioParam, rate: number): Band {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = rate;
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = c.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain);
    if (to instanceof AudioParam) gain.connect(to);
    else gain.connect(to);
    src.start(0, Math.random() * 3);
    return { filter, gain };
  }

  /** `around`: lists of the other people, for their voices and skis. */
  update(state: SkierState, env: Environment, dt: number, near?: { lift: number; wind: number; rollers: number }, around?: readonly (readonly SkierState[])[]): void {
    const c = this.ctx;
    if (!c || c.state !== 'running' || this.hushed) return;
    this.acc += dt;
    this.t += dt;
    this.events.update(state, dt, this.cue);
    // The grip runs over the sheaves of a tower: a row of soft knocks.
    if (near && near.rollers > 0.05) {
      this.sheaves += dt * 8.5 * near.rollers;
      if (this.sheaves >= 1) {
        this.sheaves %= 1;
        this.thump(92, 0.16 * near.rollers, 0.07);
        this.burst(900, 0.05 * near.rollers, 0.03);
      }
    }
    // 40 parameter updates per second are enough; the ramps below smooth in between.
    if (this.acc < 0.025) return;
    const passed = this.acc;
    this.acc = 0;
    this.people(state, passed, around);

    const wx = state.vel.x - env.wind.x;
    const wy = state.vel.y - env.wind.y;
    const wz = state.vel.z - env.wind.z;
    const air = Math.sqrt(wx * wx + wy * wy + wz * wz);
    const gusts = 0.75 + 0.25 * Math.sin(this.t * 1.7) * Math.sin(this.t * 0.61 + 1);
    // Aerodynamic noise of a body grows steeply with speed; an exponent near 2.5 sounds right through a helmet.
    const w = Math.max(near?.wind ?? 0, Math.pow(Math.min(air, 45) / 45, 2.2));
    this.set(this.wind.gain.gain, (0.012 + 0.75 * w) * gusts, 0.08);
    this.set(this.wind.filter.frequency, 170 + air * 15, 0.08);
    this.set(this.gust.gain.gain, 0.16 * w * (1.6 - gusts), 0.12);
    this.set(this.gust.filter.frequency, 500 + air * 38 + 140 * Math.sin(this.t * 2.3), 0.12);

    let load = 0;
    let slip = 0;
    let groomed = 0;
    let depth = 0;
    let edge = 0;
    for (const ski of state.skis) {
      if (!ski.contact) continue;
      const s = ski.segments;
      for (let i = 0; i < s.length; i += SEG_STRIDE) {
        const l = s[i + 4];
        load += l;
        slip += Math.abs(s[i + 5]) * l;
        groomed += s[i + 6] * l;
        depth += s[i + 3] * l;
      }
      edge += Math.abs(Math.sin(ski.edge)) * ski.load;
    }
    const on = state.mode === 'ski' || state.mode === 'crash' ? 1 : 0;
    /* In a queue, on a tow and getting off the skis glide without the physics loading them. */
    const tow = state.mode === 'lift' && state.lift && state.lift.sit < 0.5 ? Math.min(1, Math.hypot(state.vel.x, state.vel.z) / 3.5) : 0;
    if (load > 1) {
      slip /= load;
      groomed /= load;
      depth /= load;
      edge /= load;
    }
    const press = on * Math.min(2.2, load / 900);
    const v = state.speed;
    const vn = Math.min(1, v / 28);
    const hard = env.snow.pisteHardness * groomed;

    this.set(this.glide.gain.gain, press * groomed * (0.03 + 0.15 * vn) * (0.7 + 0.5 * hard) + 0.045 * tow);
    this.set(this.glide.filter.frequency, 1500 + 3800 * vn);
    /* Cloth and skis of a fallen skier scrape over the snow while the body is not in the air. */
    const sliding = state.mode === 'crash' && state.vel.y > -6 ? Math.min(1, v / 12) : 0;
    this.set(this.slide.gain.gain, 0.5 * Math.pow(sliding, 0.8));
    this.set(this.slide.filter.frequency, 400 + 120 * v);
    this.set(this.powder.gain.gain, press * (1 - groomed) * (0.05 + 0.5 * vn) * Math.min(1, 0.4 + depth * 4));
    this.set(this.powder.filter.frequency, 260 + 900 * vn);

    const skid = Math.min(1, slip / 5);
    this.set(this.scrape.gain.gain, press * (0.12 * edge * vn + 0.62 * Math.sqrt(skid) * Math.min(1, v / 6)) * (0.35 + 0.65 * groomed));
    this.set(this.scrape.filter.frequency, 800 + 1500 * hard + 1700 * skid + 900 * vn);
    this.set(this.scrape.filter.Q, 0.7 + 1.4 * hard);
    this.set(this.chatter.filter.frequency, 13 + 11 * Math.min(1, v / 20));
    this.set(this.chatter.gain.gain, CHATTER * hard * skid);

    // Carving goes across the ridges; skidding smooths them and a straight run follows them.
    const across = groomed * edge * (1 - skid) * Math.min(1, Math.abs(state.lean) * 1.8);
    this.set(this.ridges.filter.frequency, Math.max(120, v / CORDUROY));
    this.set(this.ridges.gain.gain, press * across * 0.09 * vn);
    // Needles and twigs: uneven like the boughs themselves, louder and brighter the faster they go past.
    this.brushed *= Math.exp(-passed / 0.12);
    this.set(this.needles.gain.gain, this.brushed * (0.05 + 0.3 * Math.min(1, v / 8)) * (0.55 + 0.9 * Math.random()), 0.05);
    this.set(this.needles.filter.frequency, 3000 + 2600 * Math.min(1, v / 10), 0.1);
    this.set(this.pan.pan, Math.max(-0.45, Math.min(0.45, -state.lean * 0.45)));
    this.set(this.lift.gain.gain, 0.09 * (near?.lift ?? 0), 0.3);
  }

  private set(p: AudioParam, v: number, tau = 0.03): void {
    p.setTargetAtTime(v, this.ctx!.currentTime, tau);
  }

  /** A murmur that grows with the people close by, single voices in it, and the hiss of whoever skis past. */
  private people(me: SkierState, dt: number, around?: readonly (readonly SkierState[])[]): void {
    let count = 0;
    let pass = 0;
    if (around) {
      for (let k = 0; k < around.length; k++) {
        const list = around[k];
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          const d = Math.hypot(o.com.x - me.com.x, o.com.z - me.com.z);
          if (d > CROWD_NEAR || d < 0.3 || o === me) continue;
          if (o.speed > 2 && o.mode !== 'lift') pass = Math.max(pass, Math.min(1, o.speed / 14) / (1 + (d * d) / 9));
          else count++;
        }
      }
    }
    const crowd = Math.sqrt(Math.min(1, Math.max(0, count - 1) / 14));
    const swell = 0.75 + 0.25 * Math.sin(this.t * 3.1) * Math.sin(this.t * 1.3 + 2);
    this.set(this.murmur.gain.gain, 0.5 * crowd * swell, 0.2);
    this.set(this.babble.gain.gain, 0.22 * crowd * (1.6 - swell), 0.15);
    this.set(this.others.gain.gain, 0.2 * pass, 0.08);
    this.chat -= dt;
    if (crowd > 0 && this.chat <= 0) {
      this.chat = 0.3 + (Math.random() * 1.6) / (0.4 + crowd);
      this.voice(120 + 160 * Math.random(), 0.05 + 0.07 * crowd * Math.random(), 0.12 + 0.25 * Math.random());
    }
  }

  private sheaves = 0;

  private readonly cue = (name: Cue, force: number): void => {
    switch (name) {
      case 'land':
        this.thump(70 + 30 * force, 0.5 * force, 0.18);
        return this.burst(700, 0.4 * force, 0.14);
      case 'plant':
        return this.burst(3400, 0.1, 0.035);
      case 'skistep':
        /* A ski set down flat: a slap on the snow. */
        this.thump(115, 0.1 * force, 0.06);
        return this.burst(1500, 0.14 * force, 0.07, 0.7);
      case 'release':
        this.thump(190, 0.1, 0.05);
        return this.burst(2900, 0.2, 0.03, 4);
      case 'latch':
        this.burst(2300, 0.3, 0.025, 5);
        return this.burst(750, 0.2, 0.05, 2);
      case 'clatter':
        this.burst(1700, 0.16 * force, 0.07, 2);
        return this.burst(2600, 0.12 * force, 0.06, 2.5, 0.07);
      case 'tumble':
        this.thump(55 + 25 * force, 0.5 * force, 0.2);
        return this.burst(500 + 900 * Math.random(), 0.4 * force, 0.22, 0.6);
      case 'shuffle':
        return this.burst(2100, 0.03 + 0.04 * force, 0.28, 0.5, 0, 0.08);
      case 'turnstile':
        this.thump(130, 0.2, 0.09);
        this.burst(900, 0.18, 0.08, 3);
        return this.burst(2500, 0.1, 0.03, 5, 0.12);
      case 'seat':
        this.thump(85, 0.35 * force, 0.14);
        return this.burst(600, 0.22 * force, 0.12);
      case 'bar':
        this.thump(160, 0.18, 0.09);
        this.burst(1800, 0.22, 0.04, 6);
        return this.burst(3100, 0.09, 0.03, 8, 0.05);
      case 'ramp':
        this.thump(95, 0.22, 0.09);
        return this.burst(2400, 0.25, 0.14, 0.6);
    }
  };

  /** A blow: a sine that drops in pitch. No two are alike. */
  private thump(freq: number, gain: number, len: number): void {
    const c = this.ctx!;
    const t = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    const f = vary(freq, 0.22);
    const d = vary(len, 0.25);
    o.frequency.setValueAtTime(f * vary(1.6, 0.1), t);
    o.frequency.exponentialRampToValueAtTime(f * 0.6, t + d);
    g.gain.setValueAtTime(vary(gain, 0.15), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g).connect(this.world);
    o.start();
    o.stop(t + d);
  }

  /** A short piece of filtered noise. */
  private burst(freq: number, gain: number, len: number, q = 0.9, delay = 0, attack = 0.002, to: AudioNode = this.world): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = vary(freq, 0.14);
    f.Q.value = q;
    const g = c.createGain();
    const d = vary(len, 0.15);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vary(gain, 0.1), t + attack);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    s.connect(f).connect(g).connect(to);
    s.start(t, Math.random() * 3, d);
  }

  private tone(freq: number, gain: number, len: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'square';
    o.frequency.value = freq;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq * 3;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.setValueAtTime(gain, t + len - 0.02);
    g.gain.linearRampToValueAtTime(0, t + len);
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + len);
  }

  /** A struck bell: the note and its octave with a fast start and a long end. Heard also while the run stands still. */
  private bell(freq: number, gain: number, len: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    for (const [k, part, short] of [[1, 1, 1], [2, 0.35, 0.6], [3.01, 0.12, 0.3]]) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.frequency.value = freq * k;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain * part, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0005, t + len * short);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + len * short + 0.02);
    }
  }

  /** A short call: two formants of an open vowel over a falling voice. */
  private voice(freq: number, gain: number, len: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq * 0.92, t);
    o.frequency.linearRampToValueAtTime(freq * 1.12, t + len * 0.25);
    o.frequency.linearRampToValueAtTime(freq * 0.8, t + len);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.03);
    g.gain.setValueAtTime(gain, t + len * 0.6);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    for (const [f, q, k] of [[620, 6, 1], [1700, 9, 0.5], [2700, 9, 0.2]]) {
      const b = c.createBiquadFilter();
      b.type = 'bandpass';
      b.frequency.setValueAtTime(f, t);
      b.frequency.linearRampToValueAtTime(f * (f < 1000 ? 0.75 : 1.15), t + len);
      b.Q.value = q;
      const m = c.createGain();
      m.gain.value = k;
      o.connect(b).connect(m).connect(g);
    }
    g.connect(this.world);
    o.start(t);
    o.stop(t + len + 0.02);
  }

  /** Boughs touch the skier in this step, `force` 0..1. */
  brush(force: number): void {
    this.brushed = Math.max(this.brushed, force);
  }

  /** `force` 0..1 scales the sounds of contacts. */
  play(name: Sound, force = 1): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    switch (name) {
      case 'beep':
        return this.tone(880, 0.12, 0.14);
      case 'start':
        return this.tone(1320, 0.14, 0.5);
      case 'gate':
        // Hinged pole: a plastic slap and the panel flapping back.
        this.burst(1500, 0.5, 0.06, 1.4);
        return this.burst(420, 0.3, 0.12, 1.2);
      case 'miss':
        this.tone(220, 0.12, 0.16);
        return this.tone(185, 0.12, 0.22, 0.17);
      case 'finish':
        this.tone(660, 0.1, 0.13);
        this.tone(880, 0.1, 0.13, 0.14);
        return this.tone(1320, 0.12, 0.4, 0.28);
      case 'crash':
        this.thump(60, 0.8, 0.3);
        this.burst(500, 0.7, 0.5, 0.5);
        /* The rest of the body and the skis follow, never at the same moment. */
        return this.burst(vary(1400, 0.5), 0.3, 0.12, 1.5, vary(0.11, 0.6));
      case 'step':
        // Boot on packed snow: a short crunch.
        this.burst(1900, 0.05, 0.05, 0.8);
        return this.burst(620, 0.09, 0.09, 0.7);
      case 'click':
        return this.burst(2600, 0.12, 0.02, 2, 0, 0.002, this.master);
      case 'bump':
        /* A steel tower or a wall: a dull blow with a ring in it. */
        this.thump(75 + 40 * force, 0.7 * force, 0.16);
        this.burst(1350, 0.2 * force, 0.18, 9);
        return this.burst(380, 0.45 * force, 0.12, 0.8);
      case 'wood':
        /* A trunk answers with a hollow knock. */
        this.thump(130 + 30 * force, 0.65 * force, 0.13);
        this.burst(680, 0.55 * force, 0.07, 3.5);
        return this.burst(1900, 0.2 * force, 0.03, 2);
      case 'person':
        /* Two padded bodies, and somebody loses their breath. */
        this.thump(68, 0.55 * force, 0.15);
        this.burst(300, 0.35 * force, 0.14, 0.7);
        return this.voice(120 + 70 * Math.random(), 0.16 * force, 0.2, 0.05);
      case 'branches':
        /* A twig snaps; the rustle of the needles goes on by itself. */
        return this.burst(vary(2100, 0.35), vary(0.35, 0.4) * force, 0.02, 3);
      case 'marker':
        this.burst(1150, 0.5 * force, 0.05, 2.2);
        return this.burst(300, 0.3 * force, 0.1, 1.4);
      case 'net':
        /* Mesh runs through the hands and over the jacket, the cable and the poles rattle. */
        this.burst(1400, 0.5 * force, 0.4, 0.5);
        this.burst(3000, 0.25 * force, 0.25, 0.8);
        return this.thump(55, 0.4 * force, 0.3);
      /* Signs for somebody who stands away from the screen: a rise, a chord that resolves, a fall, two short knocks. */
      case 'ready':
        this.bell(587, 0.1, 0.22);
        return this.bell(784, 0.1, 0.35, 0.11);
      case 'done':
        this.bell(784, 0.13, 0.25);
        this.bell(988, 0.13, 0.3, 0.1);
        return this.bell(1175, 0.15, 0.7, 0.2);
      case 'lost':
        this.bell(659, 0.16, 0.35);
        this.bell(494, 0.16, 0.4, 0.2);
        return this.bell(330, 0.18, 0.8, 0.42);
      case 'stop':
        this.bell(440, 0.16, 0.12);
        return this.bell(440, 0.16, 0.3, 0.13);
      case 'shout':
        return this.voice(190 + 90 * Math.random(), 0.32 * force, 0.32);
    }
  }
}

