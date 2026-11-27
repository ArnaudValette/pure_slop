// Startup auto-sync with GitHub. Fast-forward only: local work is never touched,
// and any failure leaves the installed version as it was.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const UPDATE_URL = 'git@github.com:ArnaudValette/pure_slop.git';

export interface Update {
  updated: boolean;
  message?: string; // nothing to say when already up to date
}

function run(cwd: string, cmd: string, args: string[], timeout = 180_000): string {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oConnectTimeout=4' };
  return execFileSync(cmd, args, { cwd, env, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Installs new dependencies if needed and swaps in a freshly built dist/. */
function install(root: string, changed: string[]) {
  if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) {
    run(root, 'npm', ['install', '--no-save', '--ignore-scripts']);
    run(root, 'npm', ['rebuild']);
  }
  // Built aside, so a broken build leaves the old dist/ in place.
  const next = join(root, 'dist.next');
  rmSync(next, { recursive: true, force: true });
  try {
    run(root, join(root, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.build.json', '--outDir', next]);
    chmodSync(join(next, 'main.js'), 0o755);
    rmSync(join(root, 'dist'), { recursive: true, force: true });
    renameSync(next, join(root, 'dist'));
  } finally {
    rmSync(next, { recursive: true, force: true });
  }
}

export function autoUpdate(root: string, url = UPDATE_URL, build = install): Update {
  const skip = (why: string): Update => ({ updated: false, message: `update skipped: ${why}` });
  const git = (...args: string[]) => run(root, 'git', args, 8000);
  if (!existsSync(join(root, '.git'))) return { updated: false };
  let head: string;
  let latest: string;
  try {
    if (git('branch', '--show-current') !== 'main') return skip('not on branch main');
    git('fetch', '--quiet', url, 'main');
    head = git('rev-parse', 'HEAD');
    latest = git('rev-parse', 'FETCH_HEAD');
  } catch {
    return skip('could not reach GitHub');
  }
  try {
    // Already contains the latest commit (equal, or ahead with local commits).
    if (git('merge-base', head, latest) === latest) return { updated: false };
    if (git('merge-base', head, latest) !== head) return skip('local commits have diverged from GitHub');
    if (git('status', '--porcelain')) return skip('there are uncommitted changes');
    const changed = git('diff', '--name-only', head, latest).split('\n');
    git('merge', '--quiet', '--ff-only', latest);
    try {
      build(root, changed);
    } catch {
      git('reset', '--quiet', '--keep', head);
      return skip('the new version failed to build');
    }
    return { updated: true, message: `updated to ${latest.slice(0, 7)}` };
  } catch {
    return skip('git failed');
  }
}
