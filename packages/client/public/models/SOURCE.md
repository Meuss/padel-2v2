# player.glb

Realistic padel players: one body and four heads (`Head_0`…`Head_3`, one per seat: A1, A2,
B1, B2) skinned onto one rig. About 2 MB. The file holds no animation clips: movement is
computed in `src/world/player/`, the legs from strides measured from motion capture (see
[Strides](#strides) below).

## Sources and licences

| Part | Source | Licence |
|---|---|---|
| Body | Microsoft Rocketbox `Professions/Sports_Male_02` | MIT (notice below) |
| `Head_0`, `Head_2` | Microsoft Rocketbox `Professions/Sports_Male_04`, `Sports_Male_03` | MIT (notice below) |
| `Head_1`, `Head_3` | Microsoft Rocketbox `Adults/Male_Adult_16`, `Male_Adult_12` | MIT (notice below) |
| Skeleton | Quaternius, Universal Animation Library [Standard] | CC0 1.0 |

- Rocketbox: https://github.com/microsoft/Microsoft-Rocketbox (the `Assets/Avatars/.../Export/<Name>.fbx`
  files and their `Textures/*.tga`).
- Universal Animation Library: https://quaternius.com/packs/universalanimationlibrary.html, download
  https://opengameart.org/sites/default/files/universal_animation_librarystandard.zip
  (`Godot/AnimationLibrary_Godot_Standard.glb`).

### Microsoft Rocketbox licence

```
MIT License

Copyright (c) 2020 Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Rebuilding

Put each Rocketbox avatar in its own folder (its `Export/<Name>.fbx` next to its `Textures/*.tga`),
then (macOS: textures go through `sips`), body first, then the heads in seat order:

```bash
node scripts/build-player-model.mjs \
  "<ual>/Godot/AnimationLibrary_Godot_Standard.glb" \
  packages/client/public/models/player.glb \
  <rocketbox>/Sports_Male_02 \
  <rocketbox>/Sports_Male_04 <rocketbox>/Male_Adult_16 <rocketbox>/Sports_Male_03 <rocketbox>/Male_Adult_12
```

What the script does (details in its comments):

- Fits the UAL skeleton onto the Rocketbox (3ds Max Biped) joints and binds the Rocketbox
  meshes to it.
- Keeps the body of the first avatar and the head of every other. Each head carries
  `extras.skinTint`, which the client applies to the body's arms and legs.
- Repaints the body texture as a plain, near-white kit and cuts the football socks down to
  crew socks (colour and normals); takes the studs off the boots and sinks the lip of the old
  sock into the calf (`tidyBody`).

The client prints each seat's kit, with the player's name, over the plain fabric; see
`src/world/player/kit.ts`.

# Strides

`src/world/player/strides.ts` (generated, about 23 KB) holds one stride each of real walking,
running, side-shuffling and backpedalling: the paths of the feet and the motion of the hips and chest.

| Strides | Source | Licence |
|---|---|---|
| `walk`, `jog`, `run`, `sprint` | Microsoft Rocketbox animations `m_walk_neutral`, `m_run_slow_01`, `m_run_neutral`, `m_run_fast_01` | MIT (notice above) |
| `sideStep`, `shuffle`, `quickShuffle`, `backWalk`, `backpedal`, `quickBackpedal` | 100STYLE dataset, Ian Mason, Sebastian Starke and Taku Komura: `Neutral_SW`, `Neutral_SR`, `Rushed_SR`, `Neutral_BW`, `Neutral_BR`, `Rushed_BR` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

- Rocketbox: `Assets/Animations/all_animations_max_motextr_xy/` in the repository above.
- 100STYLE: https://www.ianxmason.com/100style/, download https://zenodo.org/records/8127870.
- Changes made to both: cut to one stride, measured as foot, hip and chest paths in leg lengths,
  resampled, and (all but the shuffles) averaged with their mirror image.

To rebuild (the clips and the frames they are cut at are listed in the script):

```bash
node scripts/build-gaits.mjs <rocketbox-animations> <rocketbox>/Sports_Male_02/Sports_Male_02.fbx \
  <100style-bvh> packages/client/src/world/player/strides.ts
```
