/** GPU time per named section through EXT_disjoint_timer_query_webgl2; silent when unsupported. */
export class GpuTimer {
  readonly supported: boolean;
  enabled = false;
  /** Smoothed milliseconds per section. */
  readonly ms: Record<string, number> = {};
  /** Latest raw values, newest last, at most 600 frames. */
  readonly totals: number[] = [];

  private readonly gl: WebGL2RenderingContext;
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly free: WebGLQuery[] = [];
  private readonly pending: { q: WebGLQuery; name: string; frame: number }[] = [];
  private open = false;
  private frame = 0;
  private sum = 0;
  private sumFrame = -1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.supported = this.ext !== null;
  }

  begin(name: string): void {
    if (!this.enabled || !this.ext) return;
    this.end();
    const q = this.free.pop() ?? this.gl.createQuery()!;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.pending.push({ q, name, frame: this.frame });
    this.open = true;
  }

  end(): void {
    if (!this.open || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.open = false;
  }

  endFrame(): void {
    this.end();
    this.frame++;
    if (!this.ext) return;
    const gl = this.gl;
    while (this.pending.length > 0) {
      const p = this.pending[0];
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      this.free.push(p.q);
      if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) continue;
      const v = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
      const old = this.ms[p.name];
      this.ms[p.name] = old === undefined ? v : old + (v - old) * 0.05;
      if (p.frame !== this.sumFrame) {
        if (this.sumFrame >= 0) {
          this.totals.push(this.sum);
          if (this.totals.length > 6000) this.totals.shift();
        }
        this.sum = 0;
        this.sumFrame = p.frame;
      }
      this.sum += v;
    }
  }
}
