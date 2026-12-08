# subdivide

A rhythm game for learning to sight-read rhythms.

<p align="center">
  <img src="docs/play.gif" width="960" alt="A line of rhythm notation scrolls toward the playhead. Each note turns green as it is played, and a small dot hops from note to note.">
</p>

One line of percussion notation scrolls toward the playhead. Press any key (or
tap) on every note and leave the rests silent. Notes you hit turn green, the
staff line rings like a plucked string, and a small dot hops onto each note you
play. If you're a little early or late, it still lands on the note: it eases
into place rather than jumping.

All you hear is the metronome and your own taps. A tap on a note makes a crisp
click, a little softer the further off the beat you were; a tap where there's
no note sounds muffled. In Settings you can swap the click for **Thock**, the
soft, deep sound of a keyboard key bottoming out, or **Wood**, the deep tok of
a big wooden block. Or choose **Melody**, and your taps play the notes as a
tune over soft chords.

No accounts, no build step and no dependencies. It runs in any recent browser,
on a computer or a phone.

## Run it

ES modules don't load from `file://`, so serve the folder with any static
server:

```bash
git clone https://github.com/jamesliuai/subdivide.git
cd subdivide
python3 -m http.server 5174
```

Then open <http://localhost:5174>. It's a static site with no build step, so
any static host can serve the folder as it is.

## Modes

### Play

Choose a difficulty and you get eight bars written for you on the spot. When
the round ends, the next one is set by how you did: play well and it gets
harder, struggle and it gets easier. You can start at Easy and end up at
Expert, or the other way round.

| | What you'll read | Tempo |
| --- | --- | --- |
| Easy | Quarters, eighths, dotted quarters and a few rests | ♩ = 85 |
| Medium | Sixteenths, triplets, dotted rhythms, syncopation, the odd group of five or six | ♩ = 79 |
| Hard | Dotted sixteenths, sixteenth rests, fives and sixes, some thirty-seconds | ♩ = 74 |
| Expert | All of it, including groups of seven and quintuplets with rests inside | ♩ = 71 |

Rounds are mostly in 4/4, with some 3/4, and some 6/8 from Medium up. The
tempo comes with the difficulty and eases off a little as the rhythms get
denser.

### Endless

One piece that doesn't stop. It starts gently and gets denser and faster after
every clean bar. A bar under 60% costs one of your three lives and eases the
difficulty back; four near-perfect bars win a lost life back. Your best is
counted in bars.

### Learn

Thirteen chapters, each adding one idea to the last: Pulse, Eighths, Offbeats,
Dotted notes, Sixteenths, Gallops, Syncopation, Triplets, Dotted sixteenths,
Sixteenth rests, Six-eight, Fives and sixes, and Everything. Rhythms are written
fresh every time, so you read rather than memorise, and you set each chapter's
tempo yourself.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/menu.png" alt="The Play menu: Easy, Medium, Hard, Expert and Endless set in large type, with a preview staff playing underneath."></td>
    <td width="50%"><img src="docs/play.png" alt="A Hard round in progress, with a dotted rhythm, a triplet with a rest, a sextuplet and a quintuplet."></td>
  </tr>
  <tr>
    <td><img src="docs/results.png" alt="The results screen: 97.8%, grade A, counts for each judgement, a meter showing the next round is harder, and a timing histogram."></td>
    <td><img src="docs/learn.png" alt="The Learn menu with thirteen chapters; Fives and sixes is selected."></td>
  </tr>
  <tr>
    <td><img src="docs/dark.png" alt="An Expert round in the dark theme."></td>
    <td align="center"><img src="docs/phone.png" width="200" alt="The Play menu on a phone."></td>
  </tr>
</table>

## Controls

| | Keyboard | Touch |
| --- | --- | --- |
| Play a note | any key | tap anywhere |
| Pause | Esc | ‖ at the top |
| Choose a level or chapter | ↑ ↓, or the number keys | tap it |
| Switch between Play and Learn | ← →, or P and L | tap the tab |
| Start | Enter or Space | Start |
| Chapter tempo (Learn) | `-` and `=`, with Shift for steps of 1 | − and + |
| Settings | S, then ↑ ↓ to choose a setting and ← → to change it | Settings |
| Paused, or after a round | ← → to choose a button and Enter to press it; R for the same rhythm again, Esc for the menu | the buttons |

The game also pauses itself when you switch tabs or windows.

Settings has the metronome and its volume, the tap sound and its volume, a
click on every subdivision, beat marks under the staff, note spacing, light and
dark themes, reduced motion, and **calibration**: tap along to a click and it
measures how late your taps land, then corrects for it.

## Scoring

| | Within | Points |
| --- | --- | --- |
| Perfect | ±45 ms | 1 |
| Great | ±85 ms | 0.8 |
| Good | ±130 ms | 0.5 |
| Miss | | 0 |

Where notes are packed closer than that, the windows shrink to half the gap so
that every tap belongs to exactly one note. A tap with no note near it is an
extra tap: it breaks your run and counts against your accuracy. Grades are S
from 98%, A from 93%, B from 85% and C from 75%.

Timing is measured against when you *hear* each note, using the output latency
the browser reports, not when the audio was scheduled.

## How the rhythms are written

Rhythms are built from one-beat cells written in a small notation language:

| Write | For |
| --- | --- |
| `q` `e` `s` `t` `h` `w` | quarter, eighth, sixteenth, thirty-second, half, whole |
| `.` | dotted, as in `e. s` |
| `r` | a rest, as in `sr s s s` |
| `~` | tied to the next note |
| `[5 s s s s s]` | a tuplet: five sixteenths in the time of four |

Every Play cell has a difficulty rating from 0 to 10, from `q` (0) up to
`[7 s s s s s s s]` (10). A round at difficulty *d* picks cells weighted around
*d*: easier cells keep turning up, while harder ones are rare. Bars come in
four-bar phrases (A B A′ C), so the music has some shape, and each round has its
own seed, which is how *Same rhythm* replays exactly what you just played.

After each round the difficulty moves by your accuracy:

| Accuracy | Difficulty |
| --- | --- |
| 96% or more | +0.8 |
| 90 to 96% | +0.45 |
| 80 to 90% | +0.15 |
| 70 to 80% | −0.2 |
| under 70% | −0.6 |

Easy starts at 2.5, Medium at 5.6, Hard at 7.8 and Expert at 9.5, on a scale
that runs from 0.5 to 12.

## Code

Plain JavaScript modules and a canvas. The notation is drawn by hand: beams,
flags, rests and dots are all paths, and only the time signatures and tuplet
numbers use a font.

| File | |
| --- | --- |
| `js/rhythm.js` | the notation language, phrase generator, and `Chart` with timing and melody |
| `js/levels.js` | Play difficulty (rated cells, tempo, adaptation) and the Learn chapters |
| `js/notation.js` | engraving: beams, beamlets, tuplets, ties, rests and glyph paths |
| `js/audio.js` | WebAudio: the heard-time clock, metronome, tap sounds, marimba, chord pad and reverb |
| `js/game.js` | judging, scheduling, the hopping dot, the plucked staff, HUD and rendering |
| `js/sheets.js` | the results screen's transcript and timing histogram |
| `js/main.js` | screens, menus, input, settings and calibration |
| `js/storage.js` | settings and best scores, kept in `localStorage` |
| `js/util.js` | easing, springs, a seeded random number generator, colour helpers |

The `dev/` folder has tools for working on it:

- `dev/glyphs.html` engraves a sample of every chapter on one page.
- `dev/sheet.html?cells=e. s|[5 s s s s s]` engraves whatever cells you pass.
- `dev/shots.mjs` regenerates the images in `docs/` with headless Chrome and a
  bot that plays along. It needs Node 22 or later and ffmpeg, and the site
  running on port 5174.

Type is [Host Grotesk](https://fonts.google.com/specimen/Host+Grotesk) and
[Source Serif 4](https://fonts.google.com/specimen/Source+Serif+4), from Google
Fonts.

The Thock and Wood tap sounds are [hitfit](https://github.com/jamesliuai/hitfit)
recipes, fitted to two public-domain recordings: a large key on a mechanical
keyboard ([Freesound 813210](https://freesound.org/s/813210/), by Capt.Jack)
and a carved wooden frog block
([Freesound 219162](https://freesound.org/s/219162/), by Jagadamba). The
keystroke was then lowered and softened into a thock. The block was lowered as
if it were much bigger, its high overtones were left out, and its ring was
shortened so that fast notes stay clear. `js/audio.js` renders both with a port
of hitfit's renderer; none of either recording is used.
