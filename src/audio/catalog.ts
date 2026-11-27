// Every sound the synth can play, with the one-line description the models choose from.
// Adding an instrument: list it here, then give it a generator (instruments.ts, or drum() in synth.ts).

/** Drums are unpitched; their group is also the mixer channel the arrangement mutes. */
export const DRUM_KITS = {
  kick: {
    bd: 'punchy kick', boom: '808 kick, long sub tail',
  },
  hats: {
    hh: 'closed hat', oh: 'open hat', cr: 'crash', rd: 'ride cymbal', sh: 'shaker', tb: 'tambourine',
  },
  drums: {
    sd: 'snare', cp: 'clap', snap: 'finger snap', rim: 'rimshot', lt: 'low tom', mt: 'mid tom', ht: 'high tom',
    conga: 'hand drum, n 0..4 goes higher', clave: 'woody click', cb: 'cowbell', perc: 'blip, n picks the pitch',
  },
};

export const TONAL = {
  'bass': {
    bass: 'round sine bass', sub: '808 sub', reese: 'dark detuned DnB bass', acid: 'resonant 303, set cutoff and resonance',
    moog: 'fat analog bass, filter pluck', wobble: 'dubstep wobble, speed 1 = 4 Hz',
  },
  'keys and mallets': {
    piano: 'acoustic-ish piano', rhodes: 'warm electric piano', organ: 'drawbar organ', marimba: 'woody mallet',
    kalimba: 'thumb piano', vibes: 'vibraphone, tremolo', bell: 'glassy metal bell', fm: '2-op FM bell, fmi = index, fmh = ratio',
  },
  'sustained': {
    pad: 'wide detuned pad', strings: 'slow string section', choir: 'wordless "aah" voices', flute: 'breathy flute',
    brass: 'brass swell',
  },
  'plucks and leads': {
    pluck: 'short synth pluck', guitar: 'plucked nylon string', stab: 'chord stab', supersaw: 'big detuned lead',
    hoover: 'rave hoover lead', chip: '25% pulse chiptune',
  },
  'raw waves': {
    sine: '', sawtooth: '', saw: '', square: '', triangle: '', tri: '', noise: '',
  },
  'focus': {
    binaural: 'two pure tones, one per ear; hz = beat rate between them, default 10; needs headphones',
    brown: 'deep soft noise', pink: 'balanced noise', om: 'deep wordless chanting voice',
  },
};

/** The only sounds heard in the focus mood. */
export const FOCUS_SOUNDS = new Set(Object.keys(TONAL.focus));

export const DRUMS = new Set<string>(Object.values(DRUM_KITS).flatMap((g) => Object.keys(g)));

export const KNOWN_SOUNDS = [...DRUMS, ...Object.values(TONAL).flatMap((g) => Object.keys(g))];

const line = (name: string, group: Record<string, string>) =>
  `  ${name}: ${Object.entries(group).map(([s, what]) => (what ? `${s} (${what})` : s)).join(', ')}`;

/** The instrument list as it appears in prompts. */
export const SOUND_GUIDE = [
  ...Object.entries(DRUM_KITS).map(([name, g]) => line(name === 'drums' ? 'percussion' : name, g)),
  ...Object.entries(TONAL).map(([name, g]) => line(name, g)),
].join('\n');
