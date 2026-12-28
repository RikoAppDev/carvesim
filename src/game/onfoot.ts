import type { ControlInput, ResortMeta, SkierState } from '../core/types';
import { Walker, WALK_LIMIT, type SkierSim, type WalkInput } from '../physics';
import { across, nearestSafeStart, roomForSkis, slopeAt, startAt, type Site, type Start } from './spawns';
import { Guide, WayFinder } from './way';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A way that takes longer is no walk any more, seconds. */
const LONGEST = 1200;
/** Ways from this length on can be shortened by a time lapse, metres. */
export const LAPSE_FROM = 25;
/** The picture comes back this far before the end of the way, metres. */
const LAPSE_END = 1;
const LAPSE_STEP = 1 / 30;
/** Steepest place on which skis are put on, degrees. */
const DRESS_SLOPE = 36;

export interface FootHost {
  t(key: string): string;
  toast(text: string, tone?: 'info' | 'good' | 'bad'): void;
  /** Darkens the picture: 0 clear .. 1 dark, with a line of text. */
  curtain(alpha: number, text: string): void;
  /** Puts the skier at a start, at rest. */
  place(start: Start): void;
  /** The skis are on again; the skier stands and looks at `aim`. */
  ready(aim: number): void;
}

type Plan = 'none' | 'off' | 'way' | 'on';

/**
 * Everything a skier does on foot: taking the skis off, walking, the way back to a run on his own, putting the skis on,
 * and the ride with the mountain rescue when there is no safe way.
 */
export class OnFoot {
  readonly walker: Walker;
  readonly finder: WayFinder;
  guide: Guide | null = null;
  /** What the skier does as soon as he can. */
  private plan: Plan = 'none';
  private lapse: 'none' | 'out' | 'run' | 'in' = 'none';
  private lapseSteps = 0;
  private rescue: 'none' | 'out' | 'dark' | 'in' = 'none';
  private rescued: { start: Start; name: string } | null = null;
  private alpha = 0;
  private shown = 0;
  private text = '';
  private clock = 0;
  private stood = 0;
  private fallen = Infinity;
  private again = 0;
  private face: number | null = null;
  private readonly input: WalkInput = { forward: 0, turn: 0, face: null };

  constructor(
    private readonly site: Site,
    private readonly meta: ResortMeta,
    private readonly sim: SkierSim,
    private readonly host: FootHost,
  ) {
    this.walker = new Walker(site.ground, site.solid);
    this.finder = new WayFinder(site, meta);
  }

  /** The skier is on foot or changing his skis. */
  get active(): boolean {
    return this.walker.phase !== 'off';
  }

  /** He goes back to the run on his own. */
  get led(): boolean {
    return this.guide !== null;
  }

  /** What the feet are at, for the buttons on a touch screen. */
  get doing(): 'skis' | 'busy' | 'walk' | 'led' | 'far' {
    if (this.rescuing || this.lapse !== 'none' || this.walker.busy || this.plan !== 'none') return 'busy';
    if (this.guide) {
      const p = this.walker.position;
      return this.guide.remaining(p.x, p.z) > LAPSE_FROM ? 'far' : 'led';
    }
    return this.active ? 'walk' : 'skis';
  }

  /** The picture is dark. */
  get hidden(): boolean {
    return this.alpha === 1;
  }

  get rescuing(): boolean {
    return this.rescue !== 'none';
  }

  cancel(): void {
    this.walker.stop();
    this.finder.cancel();
    this.guide = null;
    this.plan = 'none';
    this.lapse = this.rescue = 'none';
    this.face = null;
    this.alpha = 0;
    this.show();
  }

  /** Out of a cabin with the skis in the hand: he puts them on where he stands and then looks towards `view`. */
  arrive(x: number, y: number, z: number, heading: number, view: number): void {
    this.cancel();
    this.walker.place(this.sim.state, x, z, heading, y);
    this.plan = 'on';
    this.goal = view;
  }

  /** The key was pressed shortly: skis off or on, or faster on the way to the run. */
  press(): void {
    if (this.rescuing || this.lapse !== 'none') return;
    const s = this.sim.state;
    if (this.guide) {
      const p = this.walker.position;
      if (this.walker.phase === 'walk' && this.guide.remaining(p.x, p.z) > LAPSE_FROM) this.lapse = 'out';
      return;
    }
    if (this.walker.phase === 'walk') {
      this.plan = this.plan === 'on' ? 'none' : 'on';
      this.face = null;
    } else if (!this.active && (s.mode === 'crash' || s.speed < 1)) this.plan = this.plan === 'off' ? 'none' : 'off';
  }

  /** The key was held: back to the run. */
  hold(): void {
    if (this.rescuing || this.guide || this.walker.busy) return;
    const s = this.sim.state;
    if (!this.active && s.mode !== 'crash' && s.speed >= 1) return;
    if (this.site.terrain.pisteDistance(s.com.x, s.com.z) > 0 && s.mode !== 'crash') {
      this.host.toast(this.host.t('foot_on_run'));
      return;
    }
    this.plan = 'way';
    this.again = 0;
    this.finder.cancel();
  }

  /** Works out one frame. Returns true when the skier is on foot, so that the skis must not move him. */
  update(dt: number, c: ControlInput): boolean {
    const s = this.sim.state;
    const standing = s.mode === 'idle' || ((s.mode === 'ski' || s.mode === 'walk') && s.speed < 0.3);
    this.stood = standing ? this.stood + dt : 0;
    this.fallen = s.mode === 'crash' ? 0 : this.fallen + dt;
    if (this.rescuing) return this.carried(dt);
    this.decide(standing);
    if (this.rescuing || !this.active) {
      this.fade(0, dt, 0.6);
      return this.rescuing;
    }
    const w = this.walker;
    if (w.busy) {
      if (w.step(dt, this.input, s) && !this.active) this.host.ready(this.face ?? s.heading);
      this.fade(0, dt, 0.6);
      return true;
    }
    if (this.guide) {
      const own = Math.abs(c.steer) > 0.4 || c.brake > 0.4 || c.push || c.tuck > 0.4 || c.back;
      if (own && this.lapse === 'none') this.guide = null;
      else {
        this.follow(dt);
        return true;
      }
    }
    if (this.plan === 'on') {
      this.dress(dt);
      return true;
    }
    this.input.forward = c.tuck > 0.3 || c.push ? 1 : c.brake > 0.3 || c.back ? -1 : 0;
    this.input.turn = c.steer;
    this.input.face = null;
    w.step(dt, this.input, s);
    this.fade(0, dt, 0.6);
    return true;
  }

  /** Line for the foot of the picture, or null. */
  prompt(): string | null {
    const t = this.host.t;
    const s = this.sim.state;
    if (this.rescuing || this.lapse !== 'none' || this.walker.busy || this.plan === 'on') return null;
    if (this.guide) {
      const p = this.walker.position;
      return `${this.guide.remaining(p.x, p.z) > LAPSE_FROM ? `[F] ${t('foot_faster')} ` : ''}[W] ${t('foot_self')}`;
    }
    if (this.plan === 'way') return t('foot_seek');
    const way = `[${t('foot_hold')} F] ${t('foot_way')}`;
    const off = this.site.terrain.pisteDistance(s.com.x, s.com.z) < -1;
    if (this.active) return `[F] ${t('foot_on')}${off ? ` ${way}` : ''}`;
    if (s.mode === 'crash') return this.fallen === 0 && off && s.speed < 1 ? `[F] ${t('foot_off')} ${way}` : null;
    if (this.stood < 1) return null;
    return off || this.fallen < 12 ? `[F] ${t('foot_off')}${off ? ` ${way}` : ''}` : null;
  }

  /* ---------------------------------------------------------------- decisions */

  private decide(standing: boolean): void {
    const s = this.sim.state;
    if (this.plan === 'way' && this.finder.state === 'idle' && s.mode !== 'crash') this.finder.start(s.com.x, s.com.z);
    if (this.finder.state === 'busy' && !this.finder.step(3)) return;
    if (this.plan === 'way' && this.finder.state === 'done') {
      const way = this.finder.way;
      if (!way || way.seconds > LONGEST) {
        this.plan = 'none';
        this.finder.cancel();
        this.callRescue();
        return;
      }
      if (this.walker.phase === 'walk') {
        this.guide = new Guide(way);
        this.plan = 'none';
        this.finder.cancel();
      } else if (!this.active && standing) this.walker.takeOff(s);
      return;
    }
    if (this.plan === 'off' && standing && !this.active) {
      this.plan = 'none';
      if (slopeAt(this.site.ground, s.com.x, s.com.z) > WALK_LIMIT - 1) this.host.toast(this.host.t('foot_steep'), 'bad');
      else this.walker.takeOff(s);
    }
  }

  /** Turns across the slope and lays the skis down where there is room for them. */
  private dress(dt: number): void {
    const w = this.walker;
    const p = w.position;
    if (this.face === null) {
      const h = across(this.site.ground, p.x, p.z, p.heading);
      const turned = wrap(h + Math.PI);
      const spot = (a: number) => {
        const side = Math.cos(a) * this.fallX(p.x, p.z) + Math.sin(a) * this.fallZ >= 0 ? 0.36 : -0.36;
        return roomForSkis(this.site, p.x + Math.cos(a) * side, p.z + Math.sin(a) * side, a);
      };
      if (slopeAt(this.site.ground, p.x, p.z) > DRESS_SLOPE || !(spot(h) || spot(turned))) {
        this.plan = 'none';
        this.host.toast(this.host.t('foot_no_room'), 'bad');
        return;
      }
      this.face = h;
      this.clock = 0;
    }
    this.clock += dt;
    this.input.forward = this.input.turn = 0;
    this.input.face = this.face;
    w.step(dt, this.input, this.sim.state);
    this.fade(0, dt, 0.6);
    if ((w.still && Math.abs(wrap(this.face - w.position.heading)) < 0.02) || this.clock > 5) {
      this.plan = 'none';
      const at = w.layPlace();
      const time = this.sim.state.time;
      this.sim.reset(at.x, at.z, w.position.heading);
      this.sim.state.time = time;
      w.putOn(this.sim.state);
      this.face = this.goal ?? this.face;
      this.goal = null;
    }
  }
  private fallZ = 0;
  private fallX(x: number, z: number): number {
    const g = this.site.ground;
    this.fallZ = g.height(x, z - 0.3) - g.height(x, z + 0.3);
    return g.height(x - 0.3, z) - g.height(x + 0.3, z);
  }
  /** Direction of the view after the skis are on. */
  private goal: number | null = null;

  /* ------------------------------------------------------------ way to the run */

  private follow(dt: number): void {
    const p = this.walker.position;
    if (this.lapse === 'none' || this.lapse === 'in') {
      this.stride(dt);
      this.fade(0, dt, 0.6);
      if (this.lapse === 'in' && this.alpha === 0) this.lapse = 'none';
      return;
    }
    const g = this.guide!;
    this.text = this.host.t('foot_lapse').replace('{min}', String(Math.max(1, Math.round((g.way.seconds * g.remaining(p.x, p.z)) / g.way.length / 60))));
    if (this.lapse === 'out') {
      this.stride(dt);
      this.fade(1, dt, 0.45);
      if (this.alpha === 1) {
        this.lapse = 'run';
        const left = (g.way.seconds * g.remaining(p.x, p.z)) / g.way.length;
        this.lapseSteps = Math.max(8, Math.ceil(left / 2 / LAPSE_STEP));
      }
      return;
    }
    const until = performance.now() + 7;
    for (let n = Math.ceil(this.lapseSteps * dt); n > 0 && this.guide; n--) {
      if (this.guide.remaining(this.walker.position.x, this.walker.position.z) < LAPSE_END) {
        this.lapse = 'in';
        return;
      }
      this.stride(LAPSE_STEP);
      if ((n & 7) === 0 && performance.now() > until) break;
    }
    if (!this.guide) this.lapse = 'in';
  }

  private stride(dt: number): void {
    const g = this.guide;
    const w = this.walker;
    if (!g) {
      this.input.forward = this.input.turn = 0;
      this.input.face = null;
      w.step(dt, this.input, this.sim.state);
      return;
    }
    const p = w.position;
    const face = g.face(p.x, p.z, dt);
    this.input.turn = 0;
    this.input.face = face ?? p.heading;
    this.input.forward = face === null ? 0 : Math.min(1, 0.35 + g.remaining(p.x, p.z));
    w.step(dt, this.input, this.sim.state);
    if (face === null) {
      this.guide = null;
      this.plan = 'on';
      this.face = g.way.heading;
      this.goal = g.way.aim;
      this.clock = 0;
    } else if (g.stuck) {
      this.guide = null;
      if (++this.again > 2) this.callRescue();
      else this.plan = 'way';
    }
  }

  /* ----------------------------------------------------------- mountain rescue */

  private callRescue(): void {
    const s = this.sim.state;
    const to = nearestSafeStart(this.site, s.com.x, s.com.z);
    this.rescued = { start: startAt(this.site, to.x, to.z, to.heading), name: to.name };
    this.text = this.host.t('foot_rescue').replace('{name}', to.name);
    this.rescue = 'out';
    this.lapse = 'none';
    this.guide = null;
    this.clock = 0;
  }

  private carried(dt: number): boolean {
    const w = this.walker;
    if (this.rescue === 'out') {
      if (this.active) {
        this.input.forward = this.input.turn = 0;
        this.input.face = null;
        w.step(dt, this.input, this.sim.state);
      }
      this.fade(1, dt, 0.7);
      if (this.alpha === 1) {
        this.rescue = 'dark';
        w.stop();
        this.host.place(this.rescued!.start);
        this.clock = 0;
      }
    } else if (this.rescue === 'dark') {
      this.clock += dt;
      if (this.clock > 2.4) this.rescue = 'in';
    } else {
      this.fade(0, dt, 0.8);
      if (this.alpha === 0) this.rescue = 'none';
    }
    return true;
  }

  private fade(to: number, dt: number, seconds: number): void {
    if (this.alpha === to) return;
    const d = dt / seconds;
    this.alpha = to > this.alpha ? Math.min(to, this.alpha + d) : Math.max(to, this.alpha - d);
    this.show();
  }

  private show(): void {
    if (this.alpha === this.shown) return;
    this.shown = this.alpha;
    this.host.curtain(this.alpha, this.text);
  }
}
