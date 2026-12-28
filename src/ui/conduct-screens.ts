import { dropOf, type Entry } from '../game/conduct';
import type { HurtReport } from '../core/ui';
import { board, h, plate } from './dom';
import { formatHeight, formatSpeed, num } from './format';
import { translate } from './i18n';
import { sheet, type App, type Screen } from './screens';

const RULES = [1, 2, 3, 4, 5, 6, 9, 10] as const;

type Say = (k: string) => string;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function told(a: App, t: Say, e: Entry): string {
  const speed = e.speed > 0 ? `, ${formatSpeed(e.speed, a.settings.units, a.settings.language, 0)}` : '';
  const harm = e.what === 'collision' && e.harm !== 'none' ? `. ${t(`harm_${e.harm}`)}` : '';
  return `${t(`did_${e.what}`)}${speed}${harm}`;
}

/** In the pause: how the player stands with the patrol, what happened today, and the rules in full. */
export function conductScreen(a: App): Screen {
  const t: Say = (k) => translate(k, a.settings.language);
  const c = a.handlers.conduct();
  const list = (c?.entries ?? []).slice(-6).reverse();
  return {
    el: sheet(
      a,
      t('rules'),
      h('p', { class: 'lead' }, t(c?.standing === 'warned' ? 'warned' : c?.standing === 'withdrawn' ? 'conduct_withdrawn' : 'conduct_clear')),
      ...(c?.standing === 'warned' ? [h('p', null, t('conduct_clears'))] : []),
      ...(list.length
        ? [h('h2', null, t('conduct_today')), h('ul', { class: 'conduct-list' }, ...list.map((e) => h('li', null, h('b', null, told(a, t, e)), h('span', null, `${t('rule')} ${e.rule}: ${t(`rule_${e.rule}_avoid`)}`))))]
        : []),
      h('h2', null, t('conduct_rules')),
      h('ul', { class: 'conduct-list' }, ...RULES.map((r) => h('li', null, h('b', null, `${r}. ${capital(t(`rule_${r}`))}: ${t(`rule_${r}_note`)}`), h('span', null, t(`rule_${r}_avoid`))))),
    ),
  };
}

/** End of a day without a lift pass: what happened, which rule it was and how it is avoided. */
export function dayOverScreen(a: App, entries: readonly Entry[]): Screen {
  const t: Say = (k) => translate(k, a.settings.language);
  /* A note about standing is no reason to lose the pass; the last incidents are. */
  const list = entries.filter((e) => e.what !== 'blind').slice(-4);
  const rules = [...new Set(list.map((e) => e.rule))];
  return {
    el: h(
      'section',
      { class: 'screen title done conduct', 'aria-label': t('day_over') },
      h(
        'div',
        { class: 'done-sheet' },
        h('h1', null, t('day_over')),
        h('p', null, t('day_over_text')),
        h('h2', null, t('what_happened')),
        h('ol', null, ...list.map((e) => h('li', null, h('b', null, told(a, t, e)), h('span', null, `${t('rule')} ${e.rule}, ${t(`rule_${e.rule}`)}`)))),
        h('h2', null, t('how_to_avoid')),
        h('ul', null, ...rules.map((r) => h('li', null, h('span', null, t(`rule_${r}_avoid`))))),
      ),
      h(
        'nav',
        { class: 'signpost' },
        h('i', { class: 'post' }),
        board('go', t('new_day'), t('new_day_sub'), () => a.restart(), { 'data-first': true }),
        board('plain', t('quit'), null, () => a.quit()),
      ),
    ),
  };
}

/** After a hard hit: what the body had to take, and whether to go on. */
export function hurtScreen(a: App, r: HurtReport): Screen {
  const l = a.settings.language;
  const u = a.settings.units;
  const t = (k: string): string => translate(k, l);
  const drop = dropOf(r.speed);
  const metres = u === 'metric' ? `${num(drop, 1, l)}\u00a0m` : formatHeight(drop, u);
  return {
    el: h(
      'section',
      { class: 'screen title done conduct', 'aria-label': t('hard_hit') },
      h(
        'div',
        { class: 'done-sheet' },
        h('h1', null, t('hard_hit')),
        h('p', null, `${t(`into_${r.kind}`)} ${formatSpeed(r.speed, u, l, 0)}.`),
        h('dl', null, h('dt', null, t('same_as_fall')), h('dd', null, metres), h('dt', null, t('helmet_test')), h('dd', null, u === 'metric' ? `${num(1.5, 1, l)}\u00a0m` : formatHeight(1.5, u))),
        h('p', { class: 'note' }, t('hard_hit_text')),
      ),
      h(
        'nav',
        { class: 'signpost' },
        h('i', { class: 'post' }),
        board('go', t('go_on'), null, () => a.resume(), { 'data-first': true }),
        board('plain', t('taken_down'), t('taken_down_sub'), () => {
          a.handlers.onTakenDown();
          a.resume();
        }),
      ),
      h('div', { class: 'title-foot' }, plate(t('quit'), 'exit', () => a.quit())),
    ),
  };
}
