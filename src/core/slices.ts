/** Long work that may be interrupted at every `yield`; a promise there is waited for first. */
export type Work<T = void> = Generator<void | Promise<unknown>, T>;

/** Lets the page draw and answer. A message comes back at once even in a hidden tab, where timers wait a second. */
export function pause(): Promise<void> {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      done();
    };
    port2.postMessage(0);
  });
}

/** All of it at once, without waiting for anything. */
export function finish<T>(work: Work<T>): T {
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

/** Slices of about 12 ms with pauses between them, so that no picture has to wait for all of it. */
export async function sliced<T>(work: Work<T>): Promise<T>;
/** The work is given up as soon as `on` says no. */
export async function sliced(work: Work, on: () => boolean): Promise<void>;
export async function sliced<T>(work: Work<T>, on = () => true): Promise<T> {
  for (;;) {
    const from = performance.now();
    do {
      const r = on() ? work.next() : work.return(undefined as T);
      if (r.done) return r.value;
      if (r.value) await r.value;
    } while (performance.now() - from < 12);
    await pause();
  }
}
