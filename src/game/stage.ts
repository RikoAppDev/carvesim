import type { StageMove, StageView } from '../core/ui';
import type { Sound } from '../audio';
import type { BodyTracker } from '../motion';

/** What the raised hands mean on a screen that waits for an answer: right, left. */
const ANSWERS = {
  pause: ['resume', 'quit'],
  results: ['again', 'to_menu'],
  lesson: ['next_lesson', 'repeat_lesson'],
  school: ['mode_free', 'repeat_lesson'],
  hurt: ['go_on', 'taken_down'],
  day: ['new_day', 'quit'],
  map: ['resume', ''],
  title: ['tr_same_run', ''],
} as const;
export type Question = keyof typeof ANSWERS;

export type StageTracker = Pick<
  BodyTracker,
  'status' | 'error' | 'pose' | 'body' | 'advice' | 'adviceFor' | 'stance' | 'progress' | 'away' | 'whole' | 'here' | 'hands' | 'handsOn' | 'slowLeft' | 'rest' | 'gain' | 'onReady' | 'onHand' | 'start' | 'findPlace'
>;

export interface StageHost {
  /** The run stands still behind the stage, or goes on. */
  freeze(): void;
  run(): void;
  /** Share of the resort that has arrived; 1 = the skier stands at the start. */
  loaded(): number;
  /** The run has a countdown of its own ahead of it. */
  counts(): boolean;
  pause(): void;
  /** Does what the prompt on the screen offers. */
  act(): void;
  answer(q: Question, side: 'left' | 'right'): void;
  play(s: Sound): void;
}

/** What the skier does now, for the time in which the body plays. */
export interface Playing {
  speed: number;
  /** Falling, in the air or carried away: raised arms mean nothing. */
  wild: boolean;
  /** Something can be done here with a raised hand. */
  prompt: boolean;
  /** Stands on the skis and waits for the player. */
  waits: boolean;
}

/** Out of the picture for this long stops the run, s. */
const AWAY = 1.5;
/** Time for one move of the practice, s. */
const PATIENCE = 12;
/** Without feet in the picture for this long the game offers to do without them, s. */
const SHORT_OF_ROOM = 8;
const WHOLE: readonly StageMove[] = ['left', 'right', 'crouch', 'plough', 'stop', 'push'];
const HALF: readonly StageMove[] = ['left', 'right', 'crouch', 'spread', 'push'];
const NO_FEET: readonly string[] = ['back', 'tilt_front', 'tilt_back', 'table'];

interface Memory {
  /** The practice was gone through once. */
  practised: boolean;
  /** Feet belong to the control. */
  whole: boolean;
}

/**
 * Leads somebody who stands two or three metres away through placing, calibration, practice and countdown into the run,
 * and stops and starts it again, all without a key.
 */
export class Stage {
  readonly view: StageView = {
    act: 'off', say: '', tone: 'do', sign: '', ring: 0, count: 0, load: 1, whole: true, lost: false, fault: '',
    moves: WHOLE, move: 0, done: 0, right: '', left: '', holdRight: 0, holdLeft: 0, title: '', sub: '',
  };
  private question: Question = 'pause';
  private time = 0;
  private good = 0;
  private lean = 0;
  private short = 0;
  private feet = 0;
  private offered = false;
  private wantsPractice: boolean;
  private stopped = false;
  private idle = 0;
  /** How long the player has been in a plough, s, and the speed at its beginning. */
  private plough = 0;
  private from = 0;

  constructor(
    private readonly tracker: StageTracker,
    private readonly host: StageHost,
    private readonly memory: Memory = { practised: false, whole: true },
    private readonly keep: (m: Memory) => void = () => {},
  ) {
    this.wantsPractice = !memory.practised;
    tracker.onReady = () => this.ready();
    tracker.onHand = (side) => this.hand(side);
  }

  /** The body leads the skier now. */
  get playing(): boolean {
    return this.view.act === 'play';
  }

  /** Placing, practice or countdown: the run waits. */
  get busy(): boolean {
    const a = this.view.act;
    return a === 'place' || a === 'practice' || a === 'count';
  }

  /** From here into the run: at once when the player stands at the calibrated place, otherwise over placing. */
  enter(): void {
    const t = this.tracker;
    this.host.freeze();
    if (t.status === 'off' || t.status === 'error') void t.start().catch(() => {});
    if (t.here) this.count();
    else this.place(false);
  }

  /** The practice comes after the next calibration, or not; one that is going on ends. */
  practise(on: boolean): void {
    if (!on && this.view.act === 'practice') this.practised();
    this.wantsPractice = on;
    this.remember({ practised: !on });
  }

  ask(q: Question, title = '', sub = ''): void {
    const v = this.view;
    this.question = q;
    this.go('menu');
    v.title = title;
    v.sub = sub;
    [v.right, v.left] = ANSWERS[q];
    this.tracker.slowLeft = 1.8;
    this.tracker.hands.block();
  }

  close(): void {
    this.go('off');
    this.tracker.handsOn = false;
  }

  update(dt: number, p: Playing): void {
    const v = this.view, t = this.tracker;
    this.time += dt;
    t.rest = v.act !== 'play' || p.speed < 0.3;
    if (this.busy && v.act !== 'place' && (t.status === 'error' || t.away > (v.act === 'count' ? 0.8 : AWAY))) this.lose();
    if (v.act === 'place') this.placing(dt);
    else if (v.act === 'practice') this.practice(dt);
    else if (v.act === 'count') this.counting();
    else if (v.act === 'play') this.watch(dt, p);
    else t.handsOn = v.act === 'menu';
    v.holdRight = v.right ? t.hands.right.progress : 0;
    v.holdLeft = v.left ? t.hands.left.progress : 0;
  }

  private go(act: StageView['act']): void {
    const v = this.view;
    v.act = act;
    v.say = v.sign = v.right = v.left = v.title = v.sub = v.fault = '';
    v.tone = 'do';
    v.ring = v.count = 0;
    v.lost = false;
    this.time = this.good = this.idle = this.plough = 0;
    this.offered = false;
    this.tracker.slowLeft = 1;
  }

  private place(lost: boolean): void {
    this.go('place');
    this.view.lost = lost;
    this.short = this.feet = 0;
    this.tracker.findPlace(this.memory.whole);
  }

  private lose(): void {
    this.host.freeze();
    this.host.play('lost');
    this.place(true);
  }

  private remember(m: Partial<Memory>): void {
    Object.assign(this.memory, m);
    this.keep(this.memory);
  }

  private placing(dt: number): void {
    const v = this.view, t = this.tracker;
    v.whole = t.whole;
    v.fault = t.status === 'error' ? t.error || 'tracker' : '';
    const seen = t.status === 'tracking' || t.status === 'searching';
    const a = t.advice;
    const ring = seen && a === 'ok' ? t.progress : 0;
    if (ring > 0 && v.ring === 0) this.host.play('ready');
    v.ring = ring;
    v.load = this.host.loaded();
    if (!seen) {
      v.say = v.fault ? `tr_err_${v.fault}` : 'tr_loading';
      v.sign = v.fault ? 'warn' : 'nobody';
      v.tone = v.fault ? 'bad' : 'do';
    } else if (a !== 'ok') {
      // Somebody of whom the camera shows only a part stands there already and needs to hear something else.
      const again = Math.floor(t.adviceFor / 5) % 2 === 1;
      v.say = a !== 'nobody' ? `tr_do_${a}` : v.lost ? 'tr_do_return' : again ? 'tr_do_whole' : t.whole ? 'tr_do_nobody' : 'tr_do_nobody_near';
      v.sign = a;
      v.tone = 'do';
    } else {
      const f = t.stance;
      v.say = f ? `tr_st_${f}` : 'tr_hold';
      v.sign = f || 'hold';
      v.tone = f && f !== 'still' ? 'do' : 'good';
    }
    if (seen && a !== 'nobody') v.lost = false;

    this.short = t.whole && seen && NO_FEET.includes(a) ? this.short + dt : Math.max(0, this.short - dt);
    if (this.short > SHORT_OF_ROOM) this.offered = true;
    if (a === 'ok') this.offered = false;
    v.right = this.offered ? 'tr_near_go' : '';
    t.handsOn = this.offered;
    // Feet that can be seen after all come back into the control.
    this.feet = !t.whole && seen && a === 'ok' && t.body.fullBody ? this.feet + dt : 0;
    if (this.feet > 1.2) {
      this.remember({ whole: true });
      t.findPlace(true);
    }
  }

  private ready(): void {
    if (this.view.act !== 'place') return;
    this.host.play('done');
    if (this.wantsPractice) {
      this.go('practice');
      this.tracker.gain = 1;
      this.view.whole = this.tracker.whole;
      this.view.moves = this.tracker.whole ? WHOLE : HALF;
      this.view.move = this.view.done = 0;
    } else this.count();
  }

  /** The move that is asked for is being done. */
  private does(m: StageMove): boolean {
    const p = this.tracker.pose;
    switch (m) {
      case 'left':
        return p.lean < -0.24;
      case 'right':
        return p.lean > 0.24;
      case 'crouch':
        return p.flexion > 0.5;
      case 'plough':
        return p.wedge > 0.5;
      case 'stop':
        return p.stop !== 0;
      case 'spread':
        return p.brake > 0;
      case 'push':
        return p.push;
    }
  }

  private practice(dt: number): void {
    const v = this.view, t = this.tracker;
    t.handsOn = true;
    v.right = 'tr_skip';
    const m = v.moves[v.move];
    v.sign = m;
    if (this.good > 0) {
      this.good -= dt;
      if (this.good > 0) return;
      if (++v.move >= v.moves.length) return this.practised();
      v.tone = 'do';
      this.time = this.lean = 0;
      v.say = `tr_mv_${v.moves[v.move]}`;
      return;
    }
    v.say = `tr_mv_${m}`;
    const on = this.does(m);
    this.lean = on ? this.lean + dt : 0;
    if ((m === 'left' || m === 'right') && !on && this.time > 2.5) {
      // A small lean to the right side is all that this player wants to do: it gets the full turn.
      const own = t.pose.lean * (m === 'left' ? -1 : 1);
      if (own > 0.08) t.gain = Math.min(1.6, t.gain * (1 + 0.25 * dt));
    }
    if (on && (m === 'push' || this.lean > 0.25)) {
      v.done |= 1 << v.move;
      v.tone = 'good';
      v.say = 'tr_right_so';
      this.good = 0.8;
      this.host.play(m === 'stop' || m === 'spread' ? 'stop' : 'done');
    } else if (this.time > PATIENCE) this.good = 0.01;
  }

  private practised(): void {
    this.wantsPractice = false;
    this.remember({ practised: true });
    this.count();
  }

  private count(): void {
    this.go('count');
    this.tracker.handsOn = false;
    this.time = 0;
  }

  private counting(): void {
    const v = this.view, h = this.host;
    v.load = h.loaded();
    if (v.load < 1) {
      this.time = 0;
      v.say = 'tr_wait_resort';
      v.count = 0;
      return;
    }
    v.say = 'tr_go_soon';
    v.sign = 'ok';
    v.tone = 'good';
    const left = h.counts() ? 0 : 3 - this.time;
    if (left <= 0) {
      this.go('play');
      this.stopped = true;
      this.tracker.hands.block();
      h.play('start');
      h.run();
      return;
    }
    const n = Math.ceil(left);
    if (n !== v.count) h.play('beep');
    v.count = n;
  }

  private watch(dt: number, p: Playing): void {
    const v = this.view, t = this.tracker;
    if (t.status === 'error' || t.away > AWAY) return this.lose();
    t.handsOn = !p.wild;
    v.right = p.prompt ? 'tr_do_it' : 'act_pause';
    v.left = 'act_pause';
    const stop = t.pose.stop !== 0 || t.pose.brake > 0;
    if (stop && !this.stopped && p.speed > 1) this.host.play('stop');
    this.stopped = stop;
    this.idle = p.waits && !p.prompt ? this.idle + dt : 0;
    if (t.pose.wedge > 0.5 && !stop && p.speed > 2) this.plough += dt;
    else {
      this.plough = 0;
      this.from = p.speed;
    }
    // On a steep slope no plough holds, on real skis neither.
    const steep = this.plough > 1.5 && p.speed > this.from - 1;
    v.say = this.idle > 2.5 ? 'tr_hint_push' : steep ? 'tr_hint_steep' : '';
    v.sign = steep ? 'stop' : v.say ? 'push' : '';
  }

  private hand(side: 'left' | 'right'): void {
    const v = this.view;
    if (!v[side]) return;
    if (v.act === 'place') {
      this.remember({ whole: false });
      this.offered = false;
      this.short = 0;
      this.host.play('click');
      this.tracker.findPlace(false);
    } else if (v.act === 'practice') {
      this.host.play('click');
      this.practised();
    } else if (v.act === 'play') {
      if (v[side] === 'act_pause') this.host.pause();
      else {
        this.host.play('click');
        this.host.act();
      }
    } else if (v.act === 'menu') {
      this.host.play('click');
      this.host.answer(this.question, side);
    }
  }
}
