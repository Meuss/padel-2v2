/**
 * Where each recorded take sits in the two sound files, as [start, length] in seconds. Generated
 * together with the files (see public/audio/SOURCE.md): change them together.
 */
export type Take = readonly [start: number, length: number];

/** `v` changes with the file, so a cached old one is never read with a new map. */
export const HITS = {
  file: "hits.mp3",
  v: "ce298f49",
  takes: {
    firm: [[0.12, 0.2702], [0.4803, 0.2702], [0.8405, 0.2702], [1.2007, 0.2702], [1.561, 0.2702], [1.9212, 0.2702]],
    smash: [[2.2815, 0.2325], [2.604, 0.2325], [2.9266, 0.2325], [3.2491, 0.2325], [3.5717, 0.2325]],
    soft: [[3.8942, 0.2857], [4.2699, 0.2857], [4.6456, 0.2857], [5.0213, 0.2857], [5.3971, 0.2857]],
    rim: [[5.7728, 0.2325], [6.0953, 0.2325], [6.4178, 0.2325], [6.7404, 0.2325]],
    floor: [[7.0629, 0.215], [7.368, 0.215], [7.673, 0.215], [7.978, 0.215], [8.2831, 0.215], [8.5881, 0.215]],
    glass: [[8.8931, 0.5435], [9.5266, 0.5556], [10.1722, 0.4902], [10.7523, 0.5], [11.3423, 0.5154]],
    fence: [[11.9478, 0.4421], [12.4799, 0.4667], [13.0366, 0.433], [13.5595, 0.4565], [14.106, 0.4421]],
    net: [[14.6381, 0.4], [15.1281, 0.4545], [15.6727, 0.3571]],
    step: [[16.1198, 0.16], [16.3698, 0.16], [16.6198, 0.16], [16.8698, 0.16], [17.1198, 0.16], [17.3698, 0.16]],
    skid: [[17.6198, 0.26], [17.9698, 0.26], [18.3197, 0.26], [18.6698, 0.26]],
    squeak: [[19.0197, 0.2097], [19.3194, 0.1935], [19.6029, 0.2258]],
    swing: [[19.9187, 0.3], [20.3087, 0.3], [20.6987, 0.3], [21.0887, 0.3]],
  } satisfies Record<string, readonly Take[]>,
} as const;

export const CROWD = {
  file: "crowd.mp3",
  v: "ca18fb32",
  takes: {
    roar: [[0.12, 7.1176], [7.3276, 7.6332]],
    cheer: [[15.0508, 5.3917], [20.5325, 5.3409], [25.9634, 5.1379]],
    applause: [[31.1913, 7.1], [38.3813, 6.9265]],
    ooh: [[45.3978, 3.4599], [48.9477, 2.8656]],
    gasp: [[51.9034, 1.2689], [53.2623, 1.1914], [54.5437, 0.8252]],
    clap: [[55.4589, 0.42], [55.9689, 0.42], [56.4789, 0.42]],
    calm: [[57.1389, 15]],
    hot: [[72.5289, 13]],
  } satisfies Record<string, readonly Take[]>,
} as const;

/** Every file opens with a click at this time (s): it tells how far a browser's decoder shifted it. */
export const MARKER_S = 0.05;
