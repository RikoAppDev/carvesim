import type { ControlInput, ResortMeta, SkierState } from '../core/types';
import { Walker, WALK_LIMIT, type SkierSim, type WalkInput } from '../physics';
import { across, nearestSafeStart, roomForSkis, slopeAt, startAt, type Site, type Start } from './spawns';
import { Guide, WayFinder, type Way } from './way';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A way that takes longer is no walk any more, seconds. */
const LONGEST = 1200;
/** Seconds for which the picture stays dark when a way is left out, and when the mountain rescue comes. */
const DARK = 0.9;
const DARK_RESCUE = 2.4;
const STEP = 1 / 30;
/** Seconds of the search for a way after which whoever does not want to walk it is taken to the nearest start instead. */
const SEARCH = 1.5;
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
  /** He is not going to walk that way but to be there. */
  private eager = false;
  /** Seconds for which the way has been searched since then. */
  private sought = 0;
  /** Taken to a start while the picture is dark. */
  private ferry: 'none' | 'out' | 'dark' | 'in' = 'none';
  private start: Start | null = null;
  private dark = 0;
  /** Steps that nobody hears. */
  private quiet = false;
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
  get doing(): 'skis' | 'busy' | 'walk' | 'led' {
    if (this.carried || this.walker.busy || this.plan !== 'none') return 'busy';
    return this.guide ? 'led' : this.active ? 'walk' : 'skis';
  }

  /** The picture is dark. */
  get hidden(): boolean {
    return this.alpha === 1 || this.quiet;
  }

  /** He is taken somewhere and does not get there on his own feet. */
  get carried(): boolean {
    return this.ferry !== 'none';
  }

  cancel(): void {
    this.walker.stop();
    this.finder.cancel();
    this.guide = null;
    this.plan = 'none';
    this.ferry = 'none';
    this.eager = false;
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

  /** Leaves out what is left on foot: the way to the run, or putting on the skis. Returns false when there is nothing to leave out. */
  skip(): boolean {
    if (this.carried) return true;
    if (this.plan === 'on' || this.walker.phase === 'putting') {
      this.hurry();
      return true;
    }
    if (this.guide) {
      this.leaveOut(this.guide.way);
      return true;
    }
    if (this.plan !== 'way') {
      const { com } = this.sim.state;
      if (this.site.terrain.pisteDistance(com.x, com.z) > 0) return false;
      this.hold();
    }
    this.sought = 0;
    return (this.eager = this.plan === 'way');
  }

  /** The key was pressed shortly: skis off or on, or no more of the way to the run. */
  press(): void {
    if (this.carried) return;
    const s = this.sim.state;
    if (this.guide) {
      this.skip();
      return;
    }
    if (this.walker.phase === 'walk') {
      this.plan = this.plan === 'on' ? 'none' : 'on';
      this.face = null;
    } else if (!this.active && (s.mode === 'crash' || s.speed < 1)) this.plan = this.plan === 'off' ? 'none' : 'off';
  }

  /** The key was held: back to the run. */
  hold(): void {
    if (this.carried || this.guide || this.walker.busy) return;
    const s = this.sim.state;
    if (!this.active && s.mode !== 'crash' && s.speed >= 1) return;
    if (this.site.terrain.pisteDistance(s.com.x, s.com.z) > 0 && s.mode !== 'crash') {
      this.host.toast(this.host.t('foot_on_run'));
      return;
    }
    this.plan = 'way';
    this.eager = false;
    this.again = 0;
    this.finder.cancel();
  }

  /** Works out one frame. Returns true when the skier is on foot, so that the skis must not move him. */
  update(dt: number, c: ControlInput): boolean {
    const s = this.sim.state;
    const standing = s.mode === 'idle' || ((s.mode === 'ski' || s.mode === 'walk') && s.speed < 0.3);
    this.stood = standing ? this.stood + dt : 0;
    this.fallen = s.mode === 'crash' ? 0 : this.fallen + dt;
    if (this.carried) return this.carry(dt);
    this.decide(standing, dt);
    if (this.carried || !this.active) {
      this.fade(0, dt, 0.6);
      return this.carried;
    }
    const w = this.walker;
    if (w.busy) {
      if (w.step(dt, this.input, s) && !this.active) this.host.ready(this.face ?? s.heading);
      this.fade(0, dt, 0.6);
      return true;
    }
    if (this.guide) {
      const own = Math.abs(c.steer) > 0.4 || c.brake > 0.4 || c.push || c.tuck > 0.4 || c.back;
      if (own) this.guide = null;
      else {
        this.stride(dt);
        this.fade(0, dt, 0.6);
        return true;
      }
    }
    if (this.plan === 'on') {
      this.dress(dt);
      this.fade(0, dt, 0.6);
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
    if (this.carried || this.walker.busy || this.plan === 'on') return null;
    if (this.guide) return `[E] ${t('skip_walk')} [W] ${t('foot_self')}`;
    if (this.plan === 'way') return t('foot_seek');
    const off = this.site.terrain.pisteDistance(s.com.x, s.com.z) < -1;
    const way = off ? `[E] ${t('foot_skip')} ` : '';
    if (this.active) return `${way}[F] ${t('foot_on')}`;
    if (s.mode === 'crash') return off && s.speed < 1 ? `${way}[F] ${t('foot_off')}` : null;
    if (this.stood < 1) return null;
    return off || this.fallen < 12 ? `${way}[F] ${t('foot_off')}` : null;
  }

  /* ---------------------------------------------------------------- decisions */

  private decide(standing: boolean, dt: number): void {
    const s = this.sim.state;
    if (this.plan === 'way' && this.finder.state === 'idle' && (s.mode !== 'crash' || (this.eager && s.speed < 1))) this.finder.start(s.com.x, s.com.z);
    if (this.finder.state === 'busy' && !this.finder.step(this.eager ? 6 : 3)) {
      if (this.eager && (this.sought += dt) > SEARCH) this.callRescue();
      return;
    }
    if (this.plan === 'way' && this.finder.state === 'done') {
      const way = this.finder.way;
      if (!way || way.seconds > LONGEST) {
        this.plan = 'none';
        this.finder.cancel();
        this.callRescue();
        return;
      }
      if (this.eager) this.leaveOut(way);
      else if (this.walker.phase === 'walk') {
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

  /** Puts the skis on at once. */
  private hurry(): void {
    const w = this.walker;
    const s = this.sim.state;
    this.quiet = true;
    for (let n = 0; n < 400 && (w.busy || this.plan === 'on'); n++) {
      if (!w.busy) this.dress(STEP);
      else if (w.step(STEP, this.input, s) && !this.active) this.host.ready(this.face ?? s.heading);
    }
    this.quiet = false;
  }

  /* ------------------------------------------------------------ way to the run */

  /** He is at the end of the way after a moment in the dark, on his skis. */
  private leaveOut(way: Way): void {
    const { pts } = way;
    const p = this.sim.state.com;
    const left = this.guide ? (way.seconds * this.guide.remaining(p.x, p.z)) / Math.max(1, way.length) : way.seconds;
    const text = this.host.t('foot_lapse').replace('{min}', String(Math.max(1, Math.round(left / 60))));
    this.take({ x: pts[pts.length - 2], z: pts[pts.length - 1], heading: way.heading, aim: way.aim, line: [] }, text, DARK);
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

  private callRescue(): void {
    const s = this.sim.state;
    const to = nearestSafeStart(this.site, s.com.x, s.com.z);
    this.take(startAt(this.site, to.x, to.z, to.heading), this.host.t('foot_rescue').replace('{name}', to.name), DARK_RESCUE);
  }

  /* ------------------------------------------------------ to a start in the dark */

  private take(to: Start, text: string, dark: number): void {
    this.finder.cancel();
    this.start = to;
    this.text = text;
    this.dark = dark;
    this.ferry = 'out';
    this.guide = null;
    this.plan = 'none';
    this.eager = false;
    this.clock = 0;
  }

  private carry(dt: number): boolean {
    const w = this.walker;
    if (this.ferry === 'out') {
      if (this.active) {
        this.input.forward = this.input.turn = 0;
        this.input.face = null;
        w.step(dt, this.input, this.sim.state);
      }
      this.fade(1, dt, 0.5);
      if (this.alpha === 1) {
        this.ferry = 'dark';
        w.stop();
        this.host.place(this.start!);
        this.clock = 0;
      }
    } else if (this.ferry === 'dark') {
      this.clock += dt;
      if (this.clock > this.dark) this.ferry = 'in';
    } else {
      this.fade(0, dt, 0.7);
      if (this.alpha === 0) this.ferry = 'none';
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
