// Study mode's mixing: the music steps back, and further back while the voice talks.

/** Share of the music's volume left in study mode. */
export const STUDY_MIX = { quiet: 0.55, speaking: 0.18 };

/** Seconds to cover most of the way down (before the first word) and back up (unhurried). */
const DOWN = 0.12, UP = 0.6;

export class Ducker {
  /** what the music is multiplied by right now */
  gain = 1;
  private down: number;
  private up: number;

  constructor(sampleRate: number) {
    const step = (sec: number) => 1 - Math.exp(-1 / (sec * sampleRate));
    this.down = step(DOWN);
    this.up = step(UP);
  }

  /** One sample further: glide toward the level this moment asks for, so it never clicks. */
  next(study: boolean, speaking: boolean): number {
    const target = !study ? 1 : speaking ? STUDY_MIX.speaking : STUDY_MIX.quiet;
    this.gain += (target - this.gain) * (target < this.gain ? this.down : this.up);
    return this.gain;
  }
}
