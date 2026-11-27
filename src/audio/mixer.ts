// The instrument side of the mixing desk: one fader and one mute per group of sounds
// (the groups of the catalog), and per sound inside a group.
import { DRUM_KITS, TONAL } from './catalog.ts';

export interface Group { id: string; label: string; sounds: Record<string, string> }

export const GROUPS: Group[] = [
  ...Object.entries(DRUM_KITS).map(([id, sounds]) => ({ id, label: id === 'drums' ? 'percussion' : id, sounds })),
  ...Object.entries(TONAL).map(([id, sounds]) => ({ id, label: id, sounds })),
];

const groupOf = new Map(GROUPS.flatMap((g) => Object.keys(g.sounds).map((s) => [s, g.id] as const)));

export const soundId = (sound: string) => `${groupOf.get(sound)}/${sound}`;

/** The sound a hap will be played with (same rule as the synth's). */
export const soundOf = (v: Record<string, any>): string => String(v.s ?? (v.note !== undefined ? 'triangle' : 'bd')).split(':')[0];

/** Gain of one sound on the desk: group fader × its own fader, 0 when either is muted. */
export function channelGain(sound: string, faders: Record<string, number>, mutes: string[]): number {
  const group = groupOf.get(sound);
  if (!group) return 1;
  const id = `${group}/${sound}`;
  if (mutes.includes(group) || mutes.includes(id)) return 0;
  return (faders[group] ?? 1) * (faders[id] ?? 1);
}
