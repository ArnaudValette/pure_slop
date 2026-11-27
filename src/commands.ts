// Slash commands: the "/" palette. Two sources share one list:
//   - dj:     handled locally by this app (mute, evolve, scene, model, ...)
//   - claude: Claude Code's own commands + the user's/project's skills, as reported by the SDK.
//             Those are sent to the agent as the prompt text ("/compact", "/review 12"...).

export interface Command {
  name: string; // without the slash
  description: string;
  argumentHint?: string;
  aliases?: string[];
  source: 'dj' | 'claude';
}

/** Commands matching what's typed after "/", best first: name prefix, alias prefix, name substring, description. */
export function matchCommands(cmds: Command[], query: string): Command[] {
  const q = query.toLowerCase();
  const scored: [number, Command][] = [];
  for (const c of cmds) {
    const n = c.name.toLowerCase();
    let score = -1;
    if (n === q) score = 0;
    else if (n.startsWith(q)) score = 1;
    else if (c.aliases?.some((a) => a.toLowerCase().startsWith(q))) score = 2;
    else if (q && n.includes(q)) score = 3;
    else if (q.length > 1 && c.description.toLowerCase().includes(q)) score = 4;
    if (score >= 0) scored.push([score, c]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map(([, c]) => c);
}

/** Splits "/name some args" → { name, args }. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1], args: (m[2] ?? '').trim() } : null;
}

/** Merge local and SDK commands; local ones win on name clashes. */
export function mergeCommands(local: Command[], remote: Command[]): Command[] {
  const taken = new Set(local.flatMap((c) => [c.name, ...(c.aliases ?? [])]));
  return [...local, ...remote.filter((c) => !taken.has(c.name))];
}
