import type { Lang } from './format';

export type L10n = Record<Lang, string>;

/** Quantities the technique panel can show; all are derived from SkierState. */
export type InstrumentId = 'edge' | 'outside' | 'skid' | 'foreaft' | 'radius' | 'g';

export type LessonCondition =
  | 'stance_hold'
  | 'flex_cycles'
  | 'straight_glide'
  | 'wedge_hold'
  | 'wedge_speed_control'
  | 'wedge_stop'
  | 'wedge_turn_left'
  | 'wedge_turn_right'
  | 'wedge_turns_linked'
  | 'sideslip'
  | 'hockey_stop_left'
  | 'hockey_stop_right'
  | 'parallel_turn'
  | 'outside_ski_turns'
  | 'parallel_turns_linked'
  | 'edge_hold'
  | 'carved_turn'
  | 'carved_turns_linked'
  | 'tuck_hold'
  | 'tuck_speed'
  | 'tuck_turn'
  | 'brake_from_speed'
  | 'absorb_bumps'
  | 'jump_airtime'
  | 'landing_clean'
  | 'jumps_series';

export type FaultId =
  | 'weight_back'
  | 'weight_forward'
  | 'legs_stiff'
  | 'too_fast'
  | 'wedge_narrow'
  | 'wedge_uneven'
  | 'inside_ski'
  | 'edge_flat'
  | 'edge_catch'
  | 'skidding'
  | 'wedge_in_turn'
  | 'over_rotated'
  | 'lean_inside'
  | 'tuck_open'
  | 'tuck_unstable'
  | 'landing_stiff'
  | 'air_pitch';

export interface LessonStep {
  condition: LessonCondition;
  /** Thresholds in SI units, angles in degrees, shares 0..1; meaning in CONDITIONS. */
  params: Readonly<Record<string, number>>;
  text: L10n;
}

export interface Lesson {
  id: string;
  title: L10n;
  goal: L10n;
  /** One sentence on why the skill matters, shown before the lesson. */
  why: L10n;
  /** What to do in front of the camera, where nobody presses keys. The first sentence is also said during the lesson. */
  body: readonly L10n[];
  steps: readonly LessonStep[];
  /** Said while the skier does it right; rotate them. */
  good: readonly L10n[];
  /** Faults worth reporting in this lesson, most important first. */
  faults: readonly FaultId[];
  /** Instruments shown during the lesson, at most three. */
  instruments: readonly InstrumentId[];
  /** Green zone per instrument where it differs from ZONES. Units as in ZONES. */
  zones?: Partial<Record<InstrumentId, readonly [number, number]>>;
  /** Terrain the integrator should pick. */
  slopeDeg: readonly [number, number];
}

/** Default green zones: edge degrees, outside share %, skid %, fore-aft cm, radius m, load g. */
export const ZONES: Record<InstrumentId, readonly [number, number]> = {
  edge: [20, 50],
  outside: [60, 85],
  skid: [0, 30],
  foreaft: [-3, 8],
  radius: [10, 30],
  g: [1.1, 2.2],
};

/**
 * How to test each condition. Terms: outside share = load of the ski on the outer side of the turn / total load
 * (right turn, curvature > 0: left ski is outside); edge = |edge| of the more loaded ski in degrees;
 * a turn = heading change of at least `turn` degrees with one sign of curvature.
 */
export const CONDITIONS: Record<LessonCondition, string> = {
  stance_hold: 'foreAft between `min` and `max` metres and mean flexion between 0.15 and 0.5 for `hold` s while speed > 1\u00a0m/s',
  flex_cycles: 'mean flexion goes above `deep` and back below `tall`, `count` times, speed > 1\u00a0m/s, no crash',
  straight_glide: 'glide `distance` m with |curvature| < 0.02 1/m and left/right load share within 0.5 +- `balance`',
  wedge_hold: 'wedge >= `wedge` for `hold` s in total while speed > 1\u00a0m/s',
  wedge_speed_control: 'speed stays between `min` and `max` m/s for `distance` m with wedge >= 0.3',
  wedge_stop: 'speed falls from >= `from` to < 0.3\u00a0m/s with wedge >= 0.5 until the end, `count` times',
  wedge_turn_left: 'left turn of `turn` degrees with wedge >= 0.3',
  wedge_turn_right: 'right turn of `turn` degrees with wedge >= 0.3',
  wedge_turns_linked: '`count` alternating turns of `turn` degrees without stopping, speed always <= `max` m/s, mean outside share >= `share`',
  sideslip: 'move `distance` m downhill with the skis at least 70 degrees across the fall line and slip > 0.3\u00a0m/s, heading change < 20 degrees',
  hockey_stop_left: 'speed falls from >= `from` to < 0.5\u00a0m/s within `time` s, skis turned left across the travel direction, wedge < 0.2',
  hockey_stop_right: 'the same as hockey_stop_left to the right',
  parallel_turn: 'one turn of `turn` degrees to each side with wedge <= `wedge` all the way',
  outside_ski_turns: '`count` turns of `turn` degrees with mean outside share >= `share`',
  parallel_turns_linked: '`count` alternating parallel turns (wedge <= 0.15) of `turn` degrees without stopping, no crash',
  edge_hold: 'edge >= `edge` degrees for `hold` s in one turn',
  carved_turn: 'one turn of `turn` degrees with mean skid <= `skid`',
  carved_turns_linked: '`count` alternating turns of `turn` degrees with mean skid <= `skid` and peak g >= `g`',
  tuck_hold: 'tuck >= `tuck` for `hold` s',
  tuck_speed: 'speed >= `speed` m/s with tuck >= 0.7',
  tuck_turn: 'turn of `turn` degrees with tuck >= `tuck` and skid <= `skid`',
  brake_from_speed: 'speed falls from >= `from` to < 0.5\u00a0m/s, no crash',
  absorb_bumps: 'cross `count` rollers above 6\u00a0m/s with airTime < 0.15\u00a0s on each and a flexion change of at least 0.3',
  jump_airtime: 'airTime >= `air` s after a jump input, no crash on landing',
  landing_clean: 'at touchdown mean flexion rises to >= `flex` within 0.4\u00a0s and |foreAft| <= `balance` m',
  jumps_series: '`count` jumps with airTime >= `air` s in one run, no crash',
};

export const FAULTS: Record<FaultId, { when: string; say: L10n }> = {
  weight_back: {
    when: 'centre of mass more than 0.08\u00a0m behind the line of the snow force for 0.7\u00a0s',
    say: { sk: 'Sedíš na pätkách. Zatlač holene do jazykov lyžiarok.', en: 'You are sitting back. Press your shins into the boots.' },
  },
  weight_forward: {
    when: 'centre of mass more than 0.16\u00a0m ahead of the line of the snow force for 0.7\u00a0s',
    say: { sk: 'Visíš príliš vpredu. Vráť váhu nad stred chodidiel.', en: 'Too far forward. Bring your weight back over mid-foot.' },
  },
  legs_stiff: {
    when: 'mean flexion < 0.1 for 1.5\u00a0s while speed > 3\u00a0m/s',
    say: { sk: 'Nohy máš vystreté. Povoľ kolená aj členky.', en: 'Your legs are stiff. Soften your knees and ankles.' },
  },
  too_fast: {
    when: 'speed above the lesson limit (wedge lessons 7\u00a0m/s, others 14\u00a0m/s, not in the tuck lesson)',
    say: { sk: 'Ideš prirýchlo. Dokonči oblúk viac do svahu.', en: 'Too fast. Finish the turn further across the hill.' },
  },
  wedge_narrow: {
    when: 'wedge < 0.3 while the step asks for a wedge',
    say: { sk: 'Pluh sa zatvára. Vytlač päty do strán, špičky nechaj pri sebe.', en: 'The wedge is closing. Push your heels out and keep the tips together.' },
  },
  wedge_uneven: {
    when: 'wedge >= 0.3, |curvature| < 0.02 and load share of one ski > 0.65',
    say: { sk: 'Tlačíš viac jednou nohou. Rozlož váhu rovnako na obe.', en: 'One leg pushes harder. Share your weight evenly.' },
  },
  inside_ski: {
    when: 'outside share < 0.5 for 0.5\u00a0s in a turn',
    say: { sk: 'Stojíš na vnútornej lyži. Prenes váhu na vonkajšiu.', en: 'You are on the inside ski. Move your weight to the outside one.' },
  },
  edge_flat: {
    when: 'edge < 12 degrees in a turn with |curvature| > 0.02',
    say: { sk: 'Lyža leží naplocho. Nakloň kolená do oblúka.', en: 'The ski is flat. Tip your knees into the turn.' },
  },
  edge_catch: {
    when: 'edge of the downhill ski below -3 degrees while sideslipping',
    say: { sk: 'Pozor na údolnú hranu. Pritlač kolená k svahu.', en: 'Mind the downhill edge. Press your knees towards the slope.' },
  },
  skidding: {
    when: 'skid > 0.55 for 0.6\u00a0s while the lesson asks for a carve',
    say: { sk: 'Päty ti ušmykuje. Netoč lyžami, iba ich polož na hranu.', en: 'Your tails are washing out. Do not twist the skis, just tip them.' },
  },
  wedge_in_turn: {
    when: 'wedge > 0.2 in a turn of a parallel lesson',
    say: { sk: 'Vraciaš sa do pluhu. Pritiahni vnútornú lyžu k vonkajšej.', en: 'Back in the wedge. Draw the inside ski next to the outside one.' },
  },
  over_rotated: {
    when: '|counter| < 5 degrees and upper body turns ahead of the skis for 0.5\u00a0s',
    say: { sk: 'Predbieha ťa rameno. Hrudník nechaj smerovať do údolia.', en: 'Your shoulder leads the turn. Keep your chest facing the valley.' },
  },
  lean_inside: {
    when: '|lean| > 25 degrees and |angulation| < 5 degrees',
    say: { sk: 'Padáš celým telom do oblúka. Bokmi dnu, ramená rovno.', en: 'Your whole body falls in. Hips in, shoulders level.' },
  },
  tuck_open: {
    when: 'tuck < 0.6 while the step asks for a tuck',
    say: { sk: 'Vystieraš sa. Hrudník na kolená, ruky pred tvár.', en: 'You are opening up. Chest to knees, hands in front of your face.' },
  },
  tuck_unstable: {
    when: 'tuck >= 0.6 and load share of one ski > 0.7 while going straight',
    say: { sk: 'Lyže sa rozbiehajú. Drž ich na šírku bokov a zaťaž obe.', en: 'The skis wander. Keep them hip-width apart and weight both.' },
  },
  landing_stiff: {
    when: 'peak g > 3.5 at touchdown with flexion change < 0.2',
    say: { sk: 'Tvrdý dopad. Vystri nohy pred zemou a potom ich povoľ.', en: 'Hard landing. Extend before touchdown, then give way.' },
  },
  air_pitch: {
    when: 'in the air, pitch of the skis relative to the landing slope > 15 degrees',
    say: { sk: 'Lyže nesedia so svahom. Pritiahni kolená a drž špičky dolu.', en: 'The skis do not match the slope. Pull your knees up, tips down.' },
  },
};

export const LESSONS: readonly Lesson[] = [
  {
    id: 'stance',
    title: { sk: 'Postoj a rovnováha', en: 'Stance and balance' },
    goal: { sk: 'Stoj uvoľnene nad stredom lyží a udrž rovnováhu za jazdy.', en: 'Stand relaxed over the middle of your skis and stay balanced on the move.' },
    why: { sk: 'Z dobrého postoja vychádza každý ďalší pohyb. Keď sedíš na pätkách, lyže ťa prestanú počúvať.', en: 'Every other movement starts here. Sit back and the skis stop listening.' },
    body: [
      { sk: 'Stoj uvoľnene, nohy na šírku bokov.', en: 'Stand relaxed, feet hip-width apart.' },
      { sk: 'Rozbehneš sa tak, že švihneš oboma rukami dole.', en: 'Swing both arms down to get going.' },
    ],
    steps: [
      { condition: 'stance_hold', params: { min: -0.03, max: 0.08, hold: 5 }, text: { sk: 'Rozbehni sa a 5\u00a0s drž váhu nad stredom chodidiel', en: 'Start gliding and keep your weight over mid-foot for 5\u00a0s' } },
      { condition: 'flex_cycles', params: { deep: 0.6, tall: 0.25, count: 3 }, text: { sk: 'Za jazdy trikrát zníž a zdvihni ťažisko', en: 'Flex down and rise again three times while gliding' } },
      { condition: 'straight_glide', params: { distance: 40, balance: 0.1 }, text: { sk: 'Prejdi 40\u00a0m rovno s váhou na oboch lyžiach', en: 'Glide 40\u00a0m straight with weight on both skis' } },
    ],
    good: [
      { sk: 'Presne tak, váha je nad stredom lyží.', en: 'That is it, your weight is centred.' },
      { sk: 'Pokojné ramená, mäkké kolená. Výborne.', en: 'Quiet shoulders, soft knees. Great.' },
    ],
    faults: ['weight_back', 'legs_stiff', 'weight_forward'],
    instruments: ['foreaft', 'outside'],
    zones: { outside: [40, 60] },
    slopeDeg: [3, 7],
  },
  {
    id: 'wedge',
    title: { sk: 'Pluh a brzdenie', en: 'The wedge and braking' },
    goal: { sk: 'Spomaľ a zastav pluhom presne tam, kde chceš.', en: 'Slow down and stop with a wedge exactly where you want to.' },
    why: { sk: 'Pluh je tvoja prvá brzda. Päty od seba, špičky pri sebe, obe lyže na vnútorných hranách.', en: 'The wedge is your first brake: heels apart, tips together, both skis on their inside edges.' },
    body: [
      { sk: 'Nohy daj široko a päty vytoč von.', en: 'Set your feet wide with the heels out.' },
      { sk: 'Čím širšie stojíš, tým viac brzdíš.', en: 'The wider you stand, the harder you brake.' },
    ],
    steps: [
      { condition: 'wedge_hold', params: { wedge: 0.5, hold: 3 }, text: { sk: 'Za jazdy vytlač päty do strán a drž pluh, spolu 3\u00a0s', en: 'While gliding, push your heels out and hold the wedge, 3\u00a0s in total' } },
      { condition: 'wedge_speed_control', params: { min: 1.5, max: 4.5, distance: 50 }, text: { sk: 'Prejdi 50\u00a0m pomaly, najviac 16\u00a0km/h', en: 'Ski 50\u00a0m slowly, 16\u00a0km/h at most' } },
      { condition: 'wedge_stop', params: { from: 4, count: 2 }, text: { sk: 'Dvakrát úplne zastav pluhom', en: 'Come to a full stop in a wedge, twice' } },
    ],
    good: [
      { sk: 'Pekný pluh, obe lyže brzdia rovnako.', en: 'Nice wedge, both skis brake evenly.' },
      { sk: 'Rýchlosť máš pod kontrolou.', en: 'Your speed is under control.' },
    ],
    faults: ['wedge_narrow', 'weight_back', 'wedge_uneven', 'too_fast'],
    instruments: ['edge', 'outside', 'foreaft'],
    zones: { edge: [10, 30], outside: [40, 60] },
    slopeDeg: [5, 9],
  },
  {
    id: 'wedge-turn',
    title: { sk: 'Oblúk v pluhu', en: 'Wedge turns' },
    goal: { sk: 'Zatoč na obe strany tým, že zaťažíš vonkajšiu lyžu.', en: 'Turn both ways by weighting the outside ski.' },
    why: { sk: 'Zaťažíš pravú lyžu a ideš doľava. Tento princíp platí až po preteky.', en: 'Weight the right ski and you go left. The same rule holds all the way to racing.' },
    body: [
      { sk: 'Nohy široko a celým telom sa nakloň, kam chceš ísť.', en: 'Feet wide, and lean your whole body the way you want to go.' },
    ],
    steps: [
      { condition: 'wedge_turn_left', params: { turn: 50 }, text: { sk: 'V pluhu zaťaž pravú lyžu a zatoč doľava', en: 'In a wedge, weight the right ski and turn left' } },
      { condition: 'wedge_turn_right', params: { turn: 50 }, text: { sk: 'Zaťaž ľavú lyžu a zatoč doprava', en: 'Weight the left ski and turn right' } },
      { condition: 'wedge_turns_linked', params: { count: 6, turn: 40, max: 7, share: 0.58 }, text: { sk: 'Spoj 6 oblúkov, najviac 25\u00a0km/h', en: 'Link 6 turns, 25\u00a0km/h at most' } },
    ],
    good: [
      { sk: 'Vonkajšia lyža ťa vedie. Presne tak.', en: 'The outside ski is leading you. Exactly.' },
      { sk: 'Plynulý oblúk, pokračuj na druhú stranu.', en: 'Smooth turn, now the other way.' },
    ],
    faults: ['inside_ski', 'wedge_narrow', 'weight_back', 'too_fast'],
    instruments: ['outside', 'edge', 'foreaft'],
    zones: { edge: [10, 30], outside: [58, 80] },
    slopeDeg: [6, 10],
  },
  {
    id: 'sideslip',
    title: { sk: 'Zošuchovanie a zastavenie', en: 'Sideslip and hockey stop' },
    goal: { sk: 'Zošuchni sa bokom a rýchlo zastav obomi lyžami naraz.', en: 'Slip sideways and stop fast with both skis together.' },
    why: { sk: 'Keď vieš hranu povoliť aj zatlačiť, zvládneš bezpečne aj strmý či zľadovatený úsek.', en: 'Once you can release and set an edge, steep and icy sections become safe.' },
    body: [
      { sk: 'Zastavíš tak, že sa celým telom rýchlo otočíš bokom.', en: 'To stop, turn your whole body sideways, fast.' },
      { sk: 'V stoji sa zošuchneš, keď dáš nohy široko.', en: 'Once you stand, set your feet wide to slip down.' },
    ],
    steps: [
      { condition: 'sideslip', params: { distance: 8 }, text: { sk: 'Zastav naprieč svahom, podrž pluh a zošuchni sa 8\u00a0m', en: 'Stop across the hill, hold the wedge and slip down 8\u00a0m' } },
      { condition: 'hockey_stop_left', params: { from: 6, time: 3 }, text: { sk: 'Z rýchlosti 22\u00a0km/h prudko zastav doľava', en: 'From 22\u00a0km/h, stop sharply to the left' } },
      { condition: 'hockey_stop_right', params: { from: 6, time: 3 }, text: { sk: 'To isté doprava', en: 'The same to the right' } },
    ],
    good: [
      { sk: 'Hrany povoľuješ rovnomerne, skvelé.', en: 'You release the edges evenly, great.' },
      { sk: 'Rýchle a isté zastavenie.', en: 'A quick, solid stop.' },
    ],
    faults: ['edge_catch', 'weight_back', 'over_rotated', 'wedge_in_turn'],
    instruments: ['edge', 'skid', 'foreaft'],
    zones: { edge: [5, 25], skid: [60, 100] },
    slopeDeg: [9, 15],
  },
  {
    id: 'parallel',
    title: { sk: 'Paralelný oblúk', en: 'Parallel turns' },
    goal: { sk: 'Zatáčaj s lyžami vedľa seba od začiatku po koniec oblúka.', en: 'Turn with your skis side by side from start to finish.' },
    why: { sk: 'Obe lyže prehraníš naraz. Jazda je rýchlejšia, istejšia a menej unavuje.', en: 'Both skis change edges together. It is faster, steadier and less tiring.' },
    body: [
      { sk: 'Nakláňaj celé telo plynulo zo strany na stranu.', en: 'Lean your whole body smoothly from side to side.' },
      { sk: 'Nohy nechaj na šírku bokov.', en: 'Keep your feet hip-width apart.' },
    ],
    steps: [
      { condition: 'parallel_turn', params: { turn: 60, wedge: 0.12 }, text: { sk: 'Urob oblúk na každú stranu bez pluhu', en: 'Make one turn each way without a wedge' } },
      { condition: 'outside_ski_turns', params: { count: 4, turn: 60, share: 0.65 }, text: { sk: 'V 4 oblúkoch drž na vonkajšej lyži aspoň 65\u00a0% váhy', en: 'In 4 turns, keep at least 65% of your weight on the outside ski' } },
      { condition: 'parallel_turns_linked', params: { count: 8, turn: 50 }, text: { sk: 'Spoj 8 paralelných oblúkov bez zastavenia', en: 'Link 8 parallel turns without stopping' } },
    ],
    good: [
      { sk: 'Lyže idú spolu. Drž rytmus.', en: 'The skis move together. Keep the rhythm.' },
      { sk: 'Váha je na vonkajšej lyži, výborne.', en: 'Your weight is on the outside ski, excellent.' },
    ],
    faults: ['wedge_in_turn', 'inside_ski', 'over_rotated', 'weight_back', 'too_fast'],
    instruments: ['outside', 'skid', 'foreaft'],
    zones: { outside: [65, 85], skid: [0, 55] },
    slopeDeg: [9, 15],
  },
  {
    id: 'carving',
    title: { sk: 'Carving', en: 'Carving' },
    goal: { sk: 'Postav lyže na hranu a nechaj ich zatočiť bez šmyku.', en: 'Set the skis on edge and let them turn without skidding.' },
    why: { sk: 'Lyža je vykrojená. Keď ju nakloníš a zaťažíš, prehne sa a vyreže oblúk sama. V snehu ostanú dve tenké čiary.', en: 'A ski has a sidecut. Tip it and load it and it bends and cuts the turn itself, leaving two thin lines in the snow.' },
    body: [
      { sk: 'Nakláňaj celé telo od členkov, pokojne a výrazne.', en: 'Lean your whole body from the ankles, calmly and far.' },
      { sk: 'Čím väčší náklon, tým ostrejší oblúk.', en: 'The more you lean, the tighter the turn.' },
    ],
    steps: [
      { condition: 'edge_hold', params: { edge: 30, hold: 1 }, text: { sk: 'Nakloň lyže aspoň na 30° a drž hranu 1\u00a0s', en: 'Tip your skis to at least 30° and hold the edge for 1\u00a0s' } },
      { condition: 'carved_turn', params: { turn: 60, skid: 0.25 }, text: { sk: 'Vyrež jeden oblúk takmer bez zošuchu', en: 'Carve one turn with almost no skid' } },
      { condition: 'carved_turns_linked', params: { count: 6, turn: 50, skid: 0.3, g: 1.3 }, text: { sk: 'Spoj 6 rezaných oblúkov s preťažením 1,3\u00a0g', en: 'Link 6 carved turns reaching 1.3\u00a0g' } },
    ],
    good: [
      { sk: 'Čistý rez! Pozri na tie dve čiary.', en: 'A clean carve! Look at those two lines.' },
      { sk: 'Hrana drží, nechaj lyžu pracovať.', en: 'The edge holds, let the ski do the work.' },
    ],
    faults: ['skidding', 'edge_flat', 'inside_ski', 'lean_inside', 'weight_back'],
    instruments: ['edge', 'skid', 'radius'],
    zones: { edge: [30, 60], skid: [0, 25], radius: [10, 25] },
    slopeDeg: [9, 14],
  },
  {
    id: 'tuck',
    title: { sk: 'Zjazdový postoj', en: 'The tuck' },
    goal: { sk: 'Zlož sa do vajíčka, udrž stabilitu a bezpečne zabrzdi.', en: 'Fold into a tuck, stay stable and brake safely.' },
    why: { sk: 'Pri 100\u00a0km/h ťa brzdí hlavne vzduch. Nízky postoj zníži jeho odpor zhruba na polovicu.', en: 'At 100\u00a0km/h air is what slows you most. A low tuck roughly halves the drag.' },
    body: [
      { sk: 'Urob podrep, predkloň sa a ruky daj pred seba.', en: 'Crouch, bend forward and hold your hands in front.' },
      { sk: 'Zastavíš tak, že sa vystrieš a rozpažíš.', en: 'To stop, stand up and spread your arms.' },
    ],
    steps: [
      { condition: 'tuck_hold', params: { tuck: 0.8, hold: 5 }, text: { sk: 'Zlož sa do zjazdového postoja a drž ho 5\u00a0s', en: 'Fold into the tuck and hold it for 5\u00a0s' } },
      { condition: 'tuck_speed', params: { speed: 16.7 }, text: { sk: 'Dosiahni v postoji 60\u00a0km/h', en: 'Reach 60\u00a0km/h in the tuck' } },
      { condition: 'tuck_turn', params: { turn: 30, tuck: 0.6, skid: 0.35 }, text: { sk: 'Prejdi dlhý oblúk bez vystretia', en: 'Ski one long turn without standing up' } },
      { condition: 'brake_from_speed', params: { from: 14 }, text: { sk: 'Vystri sa a z 50\u00a0km/h úplne zastav', en: 'Stand up and stop completely from 50\u00a0km/h' } },
    ],
    good: [
      { sk: 'Nízko a pokojne. Vzduch ťa obteká.', en: 'Low and quiet. The air flows around you.' },
      { sk: 'Lyže bežia rovno, drž to.', en: 'The skis run straight, hold it.' },
    ],
    faults: ['tuck_open', 'tuck_unstable', 'weight_back', 'legs_stiff'],
    instruments: ['foreaft', 'outside', 'g'],
    zones: { outside: [40, 60], foreaft: [-4, 8], g: [0.8, 1.6] },
    slopeDeg: [9, 16],
  },
  {
    id: 'bumps',
    title: { sk: 'Nerovnosti a skok', en: 'Bumps and jumps' },
    goal: { sk: 'Pohlť nerovnosti nohami, odraz sa a mäkko dopadni.', en: 'Absorb bumps with your legs, take off and land softly.' },
    why: { sk: 'Nohy fungujú ako pruženie. Trup ostáva v pokoji a lyže kopírujú terén.', en: 'Your legs are the suspension. The upper body stays quiet while the skis follow the ground.' },
    body: [
      { sk: 'Vlny pohlcuj kolenami.', en: 'Soak up the rollers with your knees.' },
      { sk: 'Na hrane vyskoč a dopadni do mäkkých kolien.', en: 'Jump at the lip and land into soft knees.' },
    ],
    steps: [
      { condition: 'absorb_bumps', params: { count: 3 }, text: { sk: 'Prejdi 3 vlny tak, aby lyže neodlepili od snehu', en: 'Ride 3 rollers without the skis leaving the snow' } },
      { condition: 'jump_airtime', params: { air: 0.4 }, text: { sk: 'Odraz sa na hrane a leť aspoň 0,4\u00a0s', en: 'Take off at the lip and stay in the air for 0.4\u00a0s' } },
      { condition: 'landing_clean', params: { flex: 0.45, balance: 0.1 }, text: { sk: 'Dopadni do pokrčených kolien v rovnováhe', en: 'Land into soft knees and stay centred' } },
      { condition: 'jumps_series', params: { count: 3, air: 0.5 }, text: { sk: 'Zvládni 3 skoky v jednej jazde bez pádu', en: 'Land 3 jumps in one run without a fall' } },
    ],
    good: [
      { sk: 'Nohy pracujú, trup je v pokoji.', en: 'Your legs work, your body stays quiet.' },
      { sk: 'Mäkký dopad. Presne tak má byť.', en: 'Soft landing. Just as it should be.' },
    ],
    faults: ['landing_stiff', 'weight_back', 'air_pitch', 'legs_stiff'],
    instruments: ['foreaft', 'g', 'outside'],
    zones: { g: [0.4, 2.5], outside: [35, 65] },
    slopeDeg: [8, 16],
  },
];
