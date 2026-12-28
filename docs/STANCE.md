# Stance

How trained skiers stand and move, as numbers. The pose solver (`src/character`) is held to this table: `tests/posture.test.ts` rides every situation to both sides and compares at least 95 % of the frames with it. `tools/character/table.ts` holds the same numbers for the test and the tools.

## Reading the numbers

- Joints in degrees with **0 = straight**. Most studies count the other way, with 180° for a straight joint: their 120° at the knee is a bend of 60° here.
- Shin, trunk: degrees ahead of the square to the ski or to the snow, unless the plumb line is named.
- *Outside* is the leg on the outside of a turn. Across a slope it is the lower leg, and "to the outside" means towards the valley.
- *Steering* is the part of a turn with more than 80 % of its largest lean, *edge change* the part with less than 15 %.
- The target is the middle of a range, the range is what still reads as good skiing.
- Sources are numbered below. **J** is a judgement of teaching practice: no measured angles were found for standing, straight running, the plough, side slips, deep snow, jumps and beginners.

## What the eye reads

| name | measure |
|---|---|
| `kneeOut` | knee bend, outside |
| `kneeIn` | knee bend, inside |
| `kneeLong` | knee bend, straighter leg |
| `hipOut` | hip bend, outside |
| `hipIn` | hip bend, inside |
| `shank` | shin ahead of the square to the ski |
| `trunk` | trunk ahead of the square to the snow |
| `spine` | trunk ahead of the shin |
| `plumb` | trunk ahead of the plumb line |
| `tilt` | trunk to the outside of the plumb line |
| `angulation` | bend at the hips towards the outside |
| `level` | shoulders against the snow |
| `chest` | chest turned to the outside |
| `lead` | inside boot ahead, cm |
| `off` | centre of mass beside the feet, cm |
| `hips` | neck above the hips, cm |
| `elbow` | elbow bend |
| `reach` | hands ahead of the shoulders, cm |
| `hands` | hands above the hips, cm |
| `apart` | between the hands, cm |
| `gaze` | eyes above the horizon |
| `view` | eyes above the slope |

Four rules hold in every situation of a trained skier:

1. **Shin and spine run parallel** seen from the side [9, 10]. At speed the trunk comes further forward against the wind.
2. **The hips stand over the feet** and never behind the heels; the centre of mass at rest is within 3 cm of the middle of the feet.
3. **The upper body is quiet and looks down the hill.** Across a slope, and more so on a steep one, chest and shoulders turn and lean to the valley over the lower ski, which carries more of the weight [12, 13].
4. **The hands stay in the field of view**, ahead of the hips [9] and wider than the elbows (J).

The uphill or inside ski runs a little ahead, because its leg bends more in a stiff boot; a lead of more than a boot's length reads as scissoring (J).

## Situations

| situation | permitted ranges | source |
|---|---|---|
| standing on the flat | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · tilt −4 … 4 · reach 10 … 45 · hands −12 … 20 | J, 14 |
| waiting | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · tilt −5 … 5 | J |
| standing across 6° | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 10 … 38 · chest −6 … 16 · tilt −4 … 8 · lead −3 … 12 · reach 10 … 45 · hands −12 … 28 | J |
| standing across 12° | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 15 … 42 · chest 0 … 28 · tilt 0 … 14 · lead 2 … 16 · reach 10 … 45 · hands −12 … 28 | J, 13 |
| standing across 25° | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 25 … 55 · chest 12 … 42 · tilt 4 … 20 · lead 4 … 18 · reach 10 … 45 · hands −12 … 28 | J, 12, 13 |
| standing across 35° | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 30 … 62 · chest 12 … 42 · tilt 4 … 22 · lead 4 … 20 · reach 10 … 45 · hands −12 … 28 | J, 12, 13 |
| standing after a stop, 14° | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 20 … 50 · chest 2 … 30 · tilt 0 … 16 · lead 2 … 20 · reach 10 … 45 · hands −12 … 28 | J |
| pushing with both poles | kneeLong 20 … 80 · shank 8 … 36 · trunk 30 … 82 · view −24 … 12 | J |
| straight running, 20 km/h | kneeOut 28 … 60 · kneeIn 28 … 60 · shank 12 … 27 · trunk 18 … 38 · spine −4 … 14 · level 0 … 4 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J, 9, 10 |
| straight running, 70 km/h | kneeOut 32 … 66 · kneeIn 32 … 66 · shank 12 … 28 · trunk 22 … 44 · spine −4 … 16 · level 0 … 4 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J, 9, 10 |
| compression, 70 km/h | kneeOut 32 … 85 · kneeIn 32 … 85 · shank 12 … 32 · trunk 20 … 50 · spine −4 … 20 · level 0 … 4 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J |
| tuck | kneeOut 80 … 118 · kneeIn 80 … 118 · shank 18 … 35 · trunk 64 … 88 · hips 2 … 24 · reach 34 … 60 · apart 0 … 16 · elbow 40 … 100 · view −34 … 6 · level 0 … 4 | 8, J |
| low tuck, 110 km/h | kneeOut 85 … 120 · kneeIn 85 … 120 · shank 18 … 36 · trunk 68 … 90 · hips 0 … 20 · reach 34 … 60 · apart 0 … 14 · elbow 40 … 100 · view −34 … 6 · level 0 … 4 | 8, J |
| gliding plough | kneeOut 28 … 58 · kneeIn 28 … 58 · shank 10 … 24 · trunk 14 … 36 · spine −4 … 16 · level 0 … 4 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J, 11 |
| braking plough | kneeOut 30 … 60 · kneeIn 30 … 60 · shank 8 … 24 · trunk 12 … 34 · spine −4 … 16 · level 0 … 4 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J, 11 |
| plough turn, steering | kneeOut 28 … 60 · kneeIn 40 … 82 · shank 8 … 26 · trunk 14 … 38 · spine −4 … 20 · tilt −3 … 28 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J, 11 |
| traverse, 17° | kneeOut 28 … 52 · kneeIn 42 … 78 · shank 10 … 24 · trunk 14 … 36 · spine −4 … 18 · chest 8 … 32 · tilt 4 … 26 · lead 2 … 18 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 12, 13, J |
| side slip, 22° | kneeOut 28 … 56 · kneeIn 40 … 75 · shank 10 … 28 · trunk 12 … 36 · spine −6 … 18 · chest 15 … 48 · tilt 6 … 34 · lead 2 … 18 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 12, 13, J |
| side slip, 35° | kneeOut 22 … 60 · kneeIn 45 … 90 · shank 8 … 30 · trunk 10 … 38 · chest 15 … 50 · tilt 6 … 44 · lead 2 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 12, 13, J |
| parallel turn, steering | kneeOut 15 … 62 · kneeIn 35 … 100 · hipOut 24 … 74 · hipIn 40 … 100 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 3, 4, 5 |
| parallel turn, edge change | kneeOut 35 … 78 · kneeIn 35 … 78 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 5, J |
| short turn, steering | kneeOut 20 … 70 · kneeIn 60 … 112 · hipOut 22 … 88 · hipIn 50 … 112 · shank 8 … 32 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 2, 4 |
| short turn, edge change | kneeOut 45 … 100 · kneeIn 45 … 100 · shank 10 … 33 · trunk 15 … 52 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 2, 5, J |
| short turn on 32°, steering | kneeOut 20 … 70 · kneeIn 60 … 115 · hipOut 20 … 90 · hipIn 45 … 118 · shank 8 … 30 · trunk 12 … 48 · spine −10 … 20 · lead 2 … 28 · angulation 0 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 4, J |
| carved turn, 45 km/h, steering | kneeOut 30 … 66 · kneeIn 50 … 100 · hipOut 27 … 74 · hipIn 50 … 100 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 5, 4 |
| carved turn, 45 km/h, edge change | kneeOut 40 … 78 · kneeIn 40 … 78 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 5 |
| carved turn, 65 km/h, steering | kneeOut 30 … 66 · kneeIn 55 … 108 · hipOut 27 … 80 · hipIn 50 … 108 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 5, 4 |
| carved turn, 65 km/h, edge change | kneeOut 40 … 80 · kneeIn 40 … 80 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 5 |
| carved turn, 80 km/h, steering | kneeOut 30 … 68 · kneeIn 60 … 116 · hipOut 30 … 85 · hipIn 55 … 115 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 5 |
| carved turn, 80 km/h, edge change | kneeOut 40 … 85 · kneeIn 40 … 85 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 5 |
| slalom, steering | kneeOut 29 … 75 · kneeIn 60 … 125 · hipOut 24 … 84 · hipIn 45 … 120 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 2 |
| slalom, edge change | kneeOut 42 … 100 · kneeIn 42 … 100 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 2 |
| giant slalom, steering | kneeOut 30 … 72 · kneeIn 66 … 125 · hipOut 30 … 90 · hipIn 55 … 122 · shank 8 … 34 · trunk 18 … 54 · spine −6 … 30 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −10 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 2, 6 |
| giant slalom, edge change | kneeOut 42 … 100 · kneeIn 42 … 100 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1, 2 |
| downhill turn, steering | kneeOut 28 … 80 · kneeIn 66 … 135 · hipOut 60 … 110 · hipIn 70 … 125 · shank 8 … 34 · trunk 28 … 66 · spine −4 … 40 · lead 2 … 28 · angulation 2 … 30 · reach 20 … 48 · hands −10 … 28 · elbow 50 … 110 · view −24 … 12 | 1 |
| downhill turn, edge change | kneeOut 40 … 100 · kneeIn 40 … 100 · shank 10 … 33 · trunk 22 … 66 · spine −4 … 40 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | 1 |
| deep snow, steering | kneeOut 25 … 75 · kneeIn 45 … 105 · hipOut 20 … 85 · hipIn 35 … 105 · shank 8 … 30 · trunk 12 … 42 · spine −10 … 20 · lead 0 … 28 · angulation 0 … 30 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J |
| deep snow, edge change | kneeOut 40 … 100 · kneeIn 40 … 100 · shank 10 … 33 · trunk 15 … 46 · spine −8 … 22 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J |
| hockey stop, braking | kneeOut 20 … 85 · kneeIn 45 … 118 · shank 5 … 34 · trunk 8 … 48 · view −24 … 12 | 12, J |
| hockey stop, at rest | kneeLong 5 … 25 · shank 5 … 17 · plumb −1 … 16 · off 0 … 3 · gaze −26 … 14 · kneeOut 5 … 25 · kneeIn 20 … 50 · chest 0 … 30 · tilt 0 … 16 · lead 2 … 22 · reach 10 … 45 · hands −12 … 28 | J |
| crouch before a jump | kneeOut 55 … 120 · kneeIn 55 … 120 · shank 15 … 41 · trunk 25 … 76 · level 0 … 4 · view −28 … 12 | J |
| flight | kneeOut 25 … 100 · kneeIn 25 … 100 · shank 5 … 32 · trunk 18 … 55 · reach 15 … 50 · level 0 … 8 · view −28 … 12 | J |
| landing | kneeOut 25 … 118 · kneeIn 25 … 118 · shank 8 … 40 · trunk 16 … 66 · level 0 … 8 · view −28 … 12 | J |
| small bumps | kneeOut 20 … 80 · kneeIn 20 … 80 · shank 8 … 32 · trunk 12 … 46 · spine −6 … 20 · level 0 … 6 · reach 20 … 48 · hands −6 … 28 · elbow 50 … 110 · view −24 … 12 | J |
| balance regained after a knock | kneeOut 25 … 65 · kneeIn 25 … 65 · shank 8 … 30 · trunk 14 … 42 · level 0 … 8 · view −24 … 12 | J |
| first day, plough turn | kneeOut 18 … 60 · kneeIn 30 … 82 · shank 4 … 22 · trunk 14 … 46 · reach 10 … 48 · hands −10 … 30 · view −40 … 8 | J, 11 |
| first day, running | kneeOut 18 … 55 · kneeIn 18 … 55 · shank 5 … 20 · trunk 16 … 44 · spine 4 … 28 · view −40 … 2 | J |

## Measured angles behind the table

Bend in degrees with 0 = straight, converted from the definition of the study.

| study | who | outside knee | inside knee | outside hip | inside hip |
|---|---|---|---|---|---|
| 1, slalom | 20 members of a national team | at least 51 ± 11 | at most 113 ± 12 | at least 54 ± 15 | at most 87 ± 21 |
| 1, giant slalom | same | at least 48 ± 9 | at most 116 ± 9 | at least 52 ± 18 | at most 90 ± 18 |
| 1, super-G | same | at least 53 ± 8 | at most 120 ± 8 | at least 74 ± 9 | at most 110 ± 6 |
| 1, downhill | same | at least 52 ± 17 | at most 122 ± 9 | at least 91 ± 6 | at most 114 ± 3 |
| 2, slalom | one racer | mean 68 ± 5 (48 … 99) | mean 79 ± 7 (62 … 100) | – | – |
| 2, giant slalom | one racer | mean 58 ± 6 (42 … 85) | mean 92 ± 7 (67 … 113) | – | – |
| 3, parallel turn, fall line | 11 recreational skiers | 19 and 24 | 38 and 40 | 36 and 42 | 53 and 55 |
| 4, short turn, fall line | demonstrator | 38 and 48 | 82 and 89 | 31 and 33 | 70 and 72 |
| 5, carved turn of 21 m | 6 highly skilled skiers | 45 … 53 in the steering, 65 at its ends | – | – | – |

Other values used: lean in giant slalom 43° on average and 59° at most, centre of mass 8 to 12 cm ahead of the outside ankle on average [6]; trunk bent 39° forward, 15° sideways and turned 8° in giant slalom [7]; drag rises with every degree that the trunk stands above the flow, and a low tuck has clearly less of it than a high one [8]; the shaft of a ski boot leans 12 to 14° forward, which is the shin of a skier at rest [14].

## Change of turn

- From the old edges to the new ones ankles, knees, hips and trunk move in one go: no stop when the body is upright and no knee that changes sides twice.
- Boots tip at a mean of 41 ± 16 °/s in steered parallel turns, 69 ± 17 °/s in moderate carved turns and 82 ± 20 °/s in race carving, with largest edge angles of 35, 54 and 62° [15]; one expert, 32 turns of each kind.
- `tests/flow.test.ts` watches this, `node tools/physics/run.mjs ../character/fluid` prints the numbers. From one picture to the next, at 60 per second, a knee turns by less than 3° around the line from hip to ankle, and the way of knees and hips changes by less than 8 mm; single pictures go further, most of all at 30 km/h with the key held.
- Not there yet: in quick turns a knee sometimes drifts up to 7° to the other side and back within 0.6 s, on downhill skis a knee turns by up to 4° from one picture to the next, and knees stand 8 to 12 cm beside the line from hip to ankle.

## Sources

1. Alhammoud M. et al. (2020). Frontiers in Sports and Active Living 2:56. Knee and hip angles of racers in four disciplines.
2. Kröll J. et al. (2015). International Conference on Biomechanics in Sports, Konstanz archive 6526. Knee angles of both legs in slalom and giant slalom.
3. Bon I. (2026). Hrvatski športskomedicinski vjesnik 41(1):90–96. Joint angles of recreational skiers in parallel turns.
4. Cigrovski V. et al. (2020). Kinesiology 52(2):187–195. Joint angles of a demonstrator in short turns.
5. Zorko M. et al. (2015). Journal of Sports Science and Medicine 14(3):606–619. Outside knee through a carved turn.
6. Spörri J. et al. (2012). British Journal of Sports Medicine 46:1072–1077, and the giant slalom data in PMC4717421. Lean and position fore and aft.
7. Spörri J. et al. (2015). American Journal of Sports Medicine. Movement of the back in giant slalom.
8. Elfmark O. et al. (2021). Journal of Biomechanics 119:110327, and Sports Engineering (2022), 10.1007/s12283-022-00385-2. Drag of tuck positions.
9. Teaching text on the ski stance, getcarv.com/blog/ski-stance.
10. Teaching text on the athletic stance, huskywintersports.github.io/fundamentals.
11. Teaching texts on the snowplough: tips together, tails wide, knees rolled in a little, weight on both skis.
12. Teaching texts on steep slopes, sierradescents.com: upper body to the valley, lower ski loaded.
13. Teaching texts on traverse and side slip, psia-nw.org, and on the lead of the inside ski, skiinghistory.org.
14. Forward lean of alpine ski boots as given by their makers.
15. Thorwartl C. et al. (2025). icSPORTS 2025, pp. 25–28. Edging velocity in parallel steering, moderate carving and race carving.
