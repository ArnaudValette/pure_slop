// Put text on the system clipboard, two ways at once since neither works everywhere:
// the OSC 52 escape asks the terminal (works over ssh; some terminals refuse it), and
// a clipboard program, when one is installed, covers the terminals that ignore it.
import { spawn } from 'node:child_process';

function programs(): [string, ...string[]][] {
  if (process.platform === 'darwin') return [['pbcopy']];
  if (process.platform === 'win32') return [['clip']];
  return [
    ...(process.env.WAYLAND_DISPLAY ? [['wl-copy'] as [string]] : []),
    ...(process.env.DISPLAY ? [
      ['xclip', '-selection', 'clipboard'] as [string, ...string[]],
      ['xsel', '--clipboard', '--input'] as [string, ...string[]],
    ] : []),
  ];
}

export function copyToClipboard(text: string) {
  process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  const run = ([cmd, ...args]: [string, ...string[]], rest: [string, ...string[]][]) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', () => { if (rest.length) run(rest[0], rest.slice(1)); }); // not installed: try the next
    p.stdin.on('error', () => {});
    p.stdin.end(text);
    p.unref();
  };
  const [first, ...rest] = programs();
  if (first) run(first, rest);
}
