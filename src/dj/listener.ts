// Remembers how the human answers "is it too complex?" across sessions,
// so the DJ starts each set at roughly the right altitude.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIR = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'dj-claude');
const FILE = join(DIR, 'listener.json');

type Profile = { counts: Record<string, number>; recent: { at: string; topic?: string; answer: string }[] };

function load(): Profile {
  try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return { counts: {}, recent: [] }; }
}

export function recordAnswer(answer: string, topic?: string) {
  const p = load();
  const key = answer.length > 24 ? 'free text' : answer;
  p.counts[key] = (p.counts[key] ?? 0) + 1;
  p.recent.push({ at: new Date().toISOString(), topic, answer: answer.slice(0, 200) });
  p.recent = p.recent.slice(-30);
  try { mkdirSync(DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(p, null, 2)); } catch {}
}

export function listenerSummary(): string {
  const p = load();
  const total = Object.values(p.counts).reduce((a, b) => a + b, 0);
  if (!total) return 'Nothing yet. This is a new listener: start at a medium altitude and calibrate with `ask` early.';
  const counts = Object.entries(p.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ');
  const recent = p.recent.slice(-8).map((r) => `- ${r.topic ? `[${r.topic}] ` : ''}${r.answer}`).join('\n');
  return `Answer counts over past sessions: ${counts}.\nMost recent answers:\n${recent}`;
}
