import type { AudioEngine } from '../audio';
import type { NetRun } from '../props/nets';
import type { WorldRenderer } from '../render';
import type { Contact, Witness } from './contact';
import { HARD } from './conduct';
import type { Boughs, Hit, Solid } from './obstacles';

/** The worst hit of a fall against something hard. */
export interface Blow {
  kind: Solid;
  /** Speed across the surface, m/s. */
  speed: number;
}

/** Makes contacts visible and audible: boughs swing and drop their snow, nets and poles sound. */
export class Impacts implements Witness {
  /** Set by a hard blow to the player, taken by the game. */
  blow: Blow | null = null;
  private shedLeft = 0;
  /** Where the last twig snapped, and the way through the boughs to the next one, m. */
  private readonly twig = { x: 0, z: 0, way: 0 };
  private netLeft = 0;
  private tree = { x: 1e9, z: 1e9, left: 0 };

  /** `mine` is true for the player: others are seen but not heard. */
  constructor(private readonly renderer: WorldRenderer, private readonly audio: AudioEngine, private readonly mine: boolean) {}

  update(dt: number): void {
    this.shedLeft -= dt;
    this.netLeft -= dt;
    this.tree.left -= dt;
  }

  private near(c: Contact): boolean {
    const p = this.renderer.camera.position;
    const { com } = c.sim.state;
    return this.mine || (com.x - p.x) ** 2 + (com.z - p.z) ** 2 < 70 * 70;
  }

  struck(c: Contact, kind: Solid, into: number, fell: boolean, hit: Hit): void {
    if (!this.near(c)) return;
    const { com } = c.sim.state;
    if (kind === 'tree' && into > 1) {
      /* The blow runs up the trunk and shakes the snow out of the crown. */
      this.renderer.shedSnow(hit.x, com.y + 1.1, hit.z, 1.5, Math.min(1, 0.25 + into / 9));
      this.renderer.knockTree(hit.x, hit.z, -hit.nx * Math.min(0.35, into * 0.04), -hit.nz * Math.min(0.35, into * 0.04));
    }
    if (!this.mine) return;
    const sound = kind === 'tree' ? 'wood' : kind === 'person' ? 'person' : 'bump';
    if (fell) {
      if (!hit.padded && kind !== 'person' && into > HARD && into > (this.blow?.speed ?? 0)) this.blow = { kind, speed: into };
      if (c.sim.state.mode === 'crash') this.audio.play(sound, Math.min(1, into / 10));
    } else this.audio.play(sound, Math.min(0.7, 0.15 + into / 6));
  }

  boughs(c: Contact, b: Boughs, force: number): void {
    if (!this.near(c)) return;
    const { com, vel } = c.sim.state;
    const v = Math.hypot(vel.x, vel.z) || 1;
    const push = Math.min(b.h < 3 ? 0.8 : 0.55, 0.12 + force / 700);
    this.renderer.knockTree(b.x, b.z, (vel.x / v) * push, (vel.z / v) * push);
    if (force > 50 && this.shedLeft <= 0) {
      const fresh = this.tree.left <= 0 || Math.abs(this.tree.x - b.x) + Math.abs(this.tree.z - b.z) > 0.5;
      const at = Math.min(1, b.r * 0.6);
      this.renderer.shedSnow(b.x + b.nx * at, com.y + Math.min(0.75, b.h * 0.1), b.z + b.nz * at, Math.min(1.1, b.r * 0.7), Math.min(1, force / 420) * (fresh ? 1 : 0.45));
      this.shedLeft = 0.09;
      this.tree.x = b.x;
      this.tree.z = b.z;
      this.tree.left = 1.5;
    }
    if (this.mine) {
      const hard = Math.min(1, 0.2 + force / 450);
      const { twig } = this;
      this.audio.brush(hard);
      if (Math.hypot(com.x - twig.x, com.z - twig.z) > twig.way) {
        if (v > 1) this.audio.play('branches', hard);
        twig.x = com.x;
        twig.z = com.z;
        twig.way = 0.5 + 2.2 * Math.random();
      }
    }
  }

  marker(_c: Contact, speed: number): void {
    if (this.mine) this.audio.play('marker', Math.min(1, 0.25 + speed / 22));
  }

  net(c: Contact, run: NetRun, force: number, first: boolean): void {
    if (!this.near(c)) return;
    if (first && this.netLeft <= 0) {
      const { com, speed } = c.sim.state;
      this.netLeft = 0.7;
      this.renderer.shedSnow(com.x, com.y + 0.2, com.z, run.kind === 'A' ? 1.5 : 1, Math.min(1, 0.2 + speed / 20));
      if (this.mine) this.audio.play('net', Math.min(1, 0.25 + speed / 18));
    }
    void force;
  }
}
