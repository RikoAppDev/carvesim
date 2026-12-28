import type { TrackerView } from '../core/ui';
import { board, field, h, plate, toggle } from './dom';
import { translate } from './i18n';
import { drawTracker } from './pose';
import { figureField, frame, moveList, type App, type Screen } from './screens';
import { drawGate, drawSetup } from './setup';

const HEIGHT = 900;

/** The computer side of the camera mode: how to set up the place, what the moves mean, and the switch that turns it on. */
export function trackerScreen(a: App): Screen {
  const t = (k: string): string => translate(k, a.settings.language);
  const canvas = h('canvas', { width: 1200, height: HEIGHT, role: 'img', 'aria-label': t('tr_setup_alt') });
  const ctx = canvas.getContext('2d')!;
  const line = h('p', { class: 'cam-line', role: 'status' });
  const enable = plate(t('tr_enable'), 'camera', () => void start());
  const stage = h('div', { class: 'cam' }, canvas, line);
  let status: TrackerView['status'] = 'off';
  let gone = false;

  const start = async (): Promise<boolean> => {
    if (status === 'tracking' || status === 'searching') return true;
    try {
      await a.handlers.onTrackerStart();
      return true;
    } catch {
      // The reason arrives through `tracker` with the status "error".
      return false;
    }
  };
  const use = board(
    'go',
    t('tr_use'),
    t(a.playing ? 'tr_use_playing' : 'tr_use_sub'),
    () =>
      void start().then((on) => {
        if (!on || gone) return;
        a.change({ control: 'camera' });
        a.back();
      }),
    { 'data-first': true },
  );

  const words = { upright: t('tr_w_upright'), table: t('tr_w_table'), far: t('tr_w_far'), room: t('tr_w_room') };
  let said = '';
  let wide = 1200;

  return {
    el: frame(a, t('tr_title'), {
      side: [
        h('p', null, t('tr_lead')),
        h('ol', { class: 'cam-steps' }, ...[1, 2, 3, 4].map((i) => h('li', null, t(`tr_how_${i}`)))),
        h('h2', null, t('tr_moves')),
        moveList(t),
        field(t('tr_practice'), t('tr_practice_help'), toggle(t('tr_practice'), a.practises, (v) => a.handlers.onPractice(v))),
        figureField(a),
        h('p', { class: 'note' }, t('tr_privacy')),
      ],
      foot: [
        use,
        h(
          'div',
          { class: 'actions' },
          enable,
          plate(t('tr_without'), 'keys', () => {
            a.handlers.onTrackerStop();
            if (a.settings.control === 'camera') a.change({ control: 'keys' });
            a.back();
          }),
        ),
      ],
      stage,
      cls: 'tracker',
    }),
    dispose: () => {
      gone = true;
      if (a.settings.control !== 'camera') a.handlers.onTrackerStop();
    },
    tracker(v) {
      status = v.status;
      const on = v.status === 'tracking' || v.status === 'searching';
      enable.hidden = on || v.status === 'loading';
      const advice = v.advice ?? 'nobody';
      const text =
        v.status === 'off' ? '' : v.status === 'loading' ? t('tr_loading') : v.status === 'error' ? t(`tr_err_${v.message || 'tracker'}`) : v.calibrated ? t('tr_cal_done') : advice !== 'ok' ? t(`tr_do_${advice}`) : v.stance ? t(`tr_st_${v.stance}`) : t('tr_hold');
      if (text !== said) {
        said = text;
        line.textContent = text;
        line.classList.toggle('bad', v.status === 'error');
      }
      // Drawn also when nothing runs: a canvas left alone would keep showing the last picture of the room.
      if (on && v.video?.videoWidth) {
        const w = Math.round((HEIGHT * v.video.videoWidth) / v.video.videoHeight);
        if (canvas.width !== w) canvas.width = w;
        drawTracker(ctx, w, HEIGHT, v, 10, a.settings.cameraPicture === 'figure');
        drawGate(ctx, w, HEIGHT, advice === 'ok');
        return;
      }
      wide = Math.round((HEIGHT * stage.clientWidth) / Math.max(1, stage.clientHeight)) || wide;
      if (Math.abs(canvas.width - wide) > 2) canvas.width = wide;
      drawSetup(ctx, canvas.width, HEIGHT, { hot: '', whole: true, t: 0, words, far: t('tr_n_far'), tableHeight: t('tr_n_table') });
    },
  };
}
