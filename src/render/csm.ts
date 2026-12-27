import {
  DepthTexture,
  FloatType,
  GreaterEqualCompare,
  LessEqualCompare,
  LinearFilter,
  Matrix4,
  MeshBasicMaterial,
  OrthographicCamera,
  RedFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { CASCADES, SHADOW_LAYER, SHADOW_RADIUS as RADIUS, type Shared } from './shared';

/** Refresh interval of each cascade in frames. */
const EVERY = [1, 2, 4] as const;
/** Receiver offset towards the sun, metres. */
const BIAS = [0.015, 0.06, 0.25] as const;
const DEPTH = 700;

/** Layer for objects that belong into one cascade only. */
export const cascadeLayer = (i: number): number => 4 + i;

/**
 * Three sun shadow cascades in one depth atlas, for trees, skiers, lifts and the near terrain.
 * Only the first is redrawn every frame; the coarser ones alternate.
 */
export class Cascades {
  readonly target: WebGLRenderTarget;
  bytes: number;
  drawCalls = 0;
  private readonly cams: OrthographicCamera[] = [];
  private readonly centre = Array.from({ length: CASCADES }, () => new Vector3());
  private readonly basis = Array.from({ length: CASCADES }, () => ({ r: new Vector3(), u: new Vector3(), s: new Vector3() }));
  private readonly depthMaterial = new MeshBasicMaterial({ colorWrite: false });
  private readonly reversed: boolean;
  private frame = 0;
  private readonly tmp = new Vector3();

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly shared: Shared,
    readonly size: number,
  ) {
    this.reversed = renderer.capabilities.reversedDepthBuffer;
    const depth = new DepthTexture(size * CASCADES, size, FloatType);
    depth.compareFunction = this.reversed ? GreaterEqualCompare : LessEqualCompare;
    depth.minFilter = depth.magFilter = LinearFilter;
    this.target = new WebGLRenderTarget(size * CASCADES, size, {
      format: RedFormat,
      type: UnsignedByteType,
      depthTexture: depth,
      generateMipmaps: false,
    });
    this.target.scissorTest = true;
    // While the world loads, particles are drawn before the first shadow; WebKit refuses a map without its comparison.
    renderer.initRenderTarget(this.target);
    this.bytes = size * size * CASCADES * 5;
    shared.tShadow.value = depth;
    (shared.uShadowT.value as Vector2).set(1 / (size * CASCADES), 1 / size);
    for (let i = 0; i < CASCADES; i++) {
      const r = RADIUS[i];
      const c = new OrthographicCamera(-r, r, r, -r, 0, DEPTH * 2);
      c.layers.set(SHADOW_LAYER);
      c.layers.enable(cascadeLayer(i));
      c.matrixAutoUpdate = false;
      this.cams.push(c);
    }
  }

  static radius(i: number): number {
    return RADIUS[i];
  }
  center(i: number): Vector3 {
    return this.centre[i];
  }
  camera(i: number): OrthographicCamera {
    return this.cams[i];
  }

  /** Which cascades are redrawn in the coming frame. */
  due(i: number): boolean {
    return this.frame < 4 || (this.frame + i) % EVERY[i] === 0;
  }

  /** Places the cascades and refreshes the lookup matrices. `ahead` is the horizontal view direction. */
  update(cam: Vector3, focus: Vector3, ahead: Vector3, sun: Vector3): void {
    this.frame++;
    for (let i = 0; i < CASCADES; i++) {
      const b = this.basis[i];
      if (this.due(i)) {
        b.s.copy(sun);
        if (b.s.y < 0.03) {
          b.s.y = 0.03;
          b.s.normalize();
        }
        b.r.set(b.s.z, 0, -b.s.x).normalize();
        b.u.crossVectors(b.s, b.r);
        const r = RADIUS[i];
        const push = i === 0 ? 2 : i === 1 ? 30 : 170;
        const c = this.centre[i].copy(focus).addScaledVector(ahead, push);
        // Snapping to whole texels keeps the shadow edges still while the window moves.
        const t = (2 * r) / this.size;
        const x = c.dot(b.r);
        const y = c.dot(b.u);
        c.addScaledVector(b.r, Math.round(x / t) * t - x).addScaledVector(b.u, Math.round(y / t) * t - y);
        const o = this.cams[i];
        this.tmp.copy(c).addScaledVector(b.s, DEPTH);
        o.matrix.makeBasis(b.r, b.u, b.s).setPosition(this.tmp);
        o.updateMatrixWorld(true);
      }
      const c = this.centre[i];
      const k = 1 / (2 * RADIUS[i]);
      const dx = cam.x - c.x;
      const dy = cam.y - c.y;
      const dz = cam.z - c.z;
      const ou = (b.r.x * dx + b.r.y * dy + b.r.z * dz) * k + 0.5;
      const ov = (b.u.x * dx + b.u.y * dy + b.u.z * dz) * k + 0.5;
      const dist = b.s.x * dx + b.s.y * dy + b.s.z * dz + BIAS[i];
      const kd = 1 / (2 * DEPTH);
      const f = this.reversed ? 1 : -1;
      const od = (this.reversed ? 1 : 0) + (this.reversed ? -1 : 1) * (DEPTH - dist) * kd;
      (this.shared.uShadowM.value[i] as Matrix4).set(
        (b.r.x * k) / CASCADES, (b.r.y * k) / CASCADES, (b.r.z * k) / CASCADES, (ou + i) / CASCADES,
        b.u.x * k, b.u.y * k, b.u.z * k, ov,
        b.s.x * kd * f, b.s.y * kd * f, b.s.z * kd * f, od,
        0, 0, 0, 1,
      );
    }
  }

  render(scene: Scene): void {
    const r = this.renderer;
    scene.overrideMaterial = this.depthMaterial;
    this.drawCalls = 0;
    for (let i = 0; i < CASCADES; i++) {
      if (!this.due(i)) continue;
      this.target.viewport.set(i * this.size, 0, this.size, this.size);
      this.target.scissor.set(i * this.size, 0, this.size, this.size);
      r.setRenderTarget(this.target);
      r.clear(false, true, false);
      r.render(scene, this.cams[i]);
      this.drawCalls += r.info.render.calls;
    }
    scene.overrideMaterial = null;
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.depthMaterial.dispose();
  }
}
