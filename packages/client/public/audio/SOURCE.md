# Sound sources

`hits.mp3` (racket, court, feet; mono, 44.1 kHz) and `crowd.mp3` (stereo, 32 kHz) are edits of the
recordings below. Every take is listed in `src/audio/sprites.ts`, which belongs to these exact
files. All sources were downloaded on 2026-12-22.

## Credit due (CC BY 4.0)

- **"Audio of pickleball noise from 4 courts"**, Kathleen Romito, <https://zenodo.org/records/15566001>
  (doi 10.5281/zenodo.15566001), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: single hits cut out,
  denoised, slowed down, filtered and layered with other recordings. Used in the racket sounds.

## Public domain, as marked by the recordist

- "Gladstone Park - Tennis Courts", Tiago CarvE, radio aporee,
  <https://archive.org/details/aporee_54970_62843>, [Public Domain Mark](https://creativecommons.org/publicdomain/mark/1.0/).
  The ball: racket hits and bounces.

## CC0 1.0: USC Cinema / Sunset Editorial sound effects, Internet Archive

| Item | Recordings | Used for |
| --- | --- | --- |
| <https://archive.org/details/SSE_Library_SPORTS> | Basketball hard against backboard | glass |
| <https://archive.org/details/SSE_Library_CROWDS> | Outdoor crowd reactions, cheering, very happy; Filtered auditorium crowd atmosphere; Large crowd, mostly men, talking | cheers; beds |
| <https://archive.org/details/Red_Library_Crowds_Sports> | R07-09 Crowd Watching Sporting Event; R07-10 Sparse Cheers and Burst; R08-38 Cheering Crowd at Sporting Event; R19-35 Golf Crowd Reacts to Good Shot | rally bed; roar; single claps |
| <https://archive.org/details/Red_Library_Crowds_Applause> | R02-04 Steady Applause | applause |

## CC0 1.0: Freesound clips, from the FSD50K dataset

Taken from the dataset (<https://zenodo.org/records/4060432>, files from its copy at
<https://huggingface.co/datasets/Fhrozen/FSD50k>), not from Freesound itself. The licence of each clip is the one
recorded for it in FSD50K's `*_clips_info_FSD50K.json`. A clip's page is `https://freesound.org/s/<id>/`.

| Id | Title | Author | Used for |
| --- | --- | --- | --- |
| 376308 | glasstomp.wav | Alexromanski | glass |
| 392782 | golpealvidrio | lucho0880 | glass |
| 189223, 189224 | Fence Rattle 2 Rear / Front | Starvolt | fence |
| 389999 | thump- cloth | morganveilleux | net |
| 319225 | Running Dirt Tennis Shoes | worthahep88 | steps, scuffs, sand in the bounce |
| 218537 | Wet Shoe Squeek | Caboosey1186 | squeaks |
| 60001, 60005, 60013 | Air Cutting 14, Sharp Swosh 18, Clean Whoosh Sound | qubodup | swing |
| 427823 | Whoosh #1 | Kinoton | swing |
| 412162 | Scored Basket at a Basketball Game | phillyfan972 | roar |
| 397434 | Crowd Cheer | FoolBoyMedia | roar |
| 277022 | Applause 1 | Sandermotions | applause |
| 432327, 432329 | Medium Crowd Clapping 4, 2 | jentlemen | applause |
| 391326 | Light Applause | ojosdedurazno | single claps |
| 198938 | Applause | gieltman | single claps |
| 324890, 324895 | Crowd Oooh, Crowd gasp | Adam_N | ooh, gasp |
| 124996 | aww.wav | phmiller42 | ooh |
| 333396, 333402 | Gasp 4, Gasp 5 | jayfrosting | gasp |
| 360702 | Large_crowd_far_away_stereo | eguobyte | resting bed |

## How they were made

- **Racket**: no openly licensed recording of a padel racket was found. Each take layers a tennis hit (the
  felt ball) with a hit from a composite pickleball paddle slowed by about a quarter (the hollow face), aligned to
  the sample. The balance was set against the spectrum and decay of real padel hits, which were analysed only and are not
  in these files.
- **Glass, fence, net, floor**: the ball, plus a struck window and a backboard, chain-link rattle, cloth, or a
  little sand.
- **Rhythmic claps**: 44 single claps cut from real applause, almost together.
- **Beds**: excerpts crossfaded at equal power round a loop, with their swells evened out. Left and right are different
  excerpts. The file continues past both ends of each loop.
- Every take starts within 2 ms (a hit), is brought to its family's loudness and fades to silence. Each file opens with a click at
  50 ms, which `samples.ts` uses to cancel the silence MP3 decoders add.
- Encoding: `libmp3lame`, 128 kbit/s mono and 96 kbit/s joint stereo.
