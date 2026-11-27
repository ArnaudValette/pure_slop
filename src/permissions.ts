import type { CanUseTool, PermissionMode, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { TUI } from './tui.ts';

export const MODES: Record<PermissionMode, { label: string; help: string; color: [number, number, number] }> = {
  default: { label: '○ manual mode', help: 'ask before edits and commands', color: [170, 170, 170] },
  acceptEdits: { label: '⏵⏵ accept edits on', help: 'file edits run without asking', color: [180, 140, 255] },
  plan: { label: '⏸ plan mode on', help: 'research and plan, change nothing until you approve', color: [90, 200, 190] },
  auto: { label: '⏵⏵ auto mode on', help: 'a classifier approves or blocks each call', color: [255, 200, 60] },
  dontAsk: { label: '⊘ don\'t ask', help: 'anything not pre-approved is denied', color: [200, 120, 120] },
  bypassPermissions: { label: '⏵⏵ bypass permissions on', help: 'everything runs, nothing asks', color: [255, 90, 70] },
};

const ALIASES: Record<string, PermissionMode> = {
  manual: 'default', ask: 'default', default: 'default',
  acceptedits: 'acceptEdits', 'accept-edits': 'acceptEdits', accept: 'acceptEdits', edits: 'acceptEdits',
  plan: 'plan', auto: 'auto', dontask: 'dontAsk', 'dont-ask': 'dontAsk',
  bypasspermissions: 'bypassPermissions', bypass: 'bypassPermissions',
};
export const parseMode = (s: string): PermissionMode | undefined => ALIASES[s.trim().toLowerCase()];

/** shift+tab order, as in Claude Code. Bypass only joins when the session was started allowing it. */
export function nextMode(mode: PermissionMode, opts: { bypass: boolean; auto: boolean }): PermissionMode {
  const ring: PermissionMode[] = ['default', 'acceptEdits', 'plan', ...(opts.auto ? ['auto' as const] : []), ...(opts.bypass ? ['bypassPermissions' as const] : [])];
  return ring[(ring.indexOf(mode) + 1) % ring.length];
}

const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

/**
 * Would switching to `mode` have made this pending request unnecessary? Deliberately narrow:
 * only plain file edits (nothing the CLI flagged, like a path outside the project or a sensitive
 * file). Shell commands keep waiting, since auto mode's classifier never saw them.
 */
export function modeCovers(mode: PermissionMode, name: string, options: Pick<Parameters<CanUseTool>[2], 'suggestions' | 'decisionReason' | 'blockedPath'>): boolean {
  if (mode === 'bypassPermissions') return true;
  if (mode !== 'acceptEdits' && mode !== 'auto') return false;
  return EDIT_TOOLS.includes(name) && !options.decisionReason && !options.blockedPath
    && !!options.suggestions?.some((s) => s.type === 'setMode' && s.mode === 'acceptEdits');
}

export const PLAN_CHOICES =['yes, auto-accept edits', 'yes, approve edits manually', 'no, keep planning'];

interface Hooks {
  ui: TUI;
  allowed: string[];
  /** the mode changed because of an answer given here */
  onMode: (m: PermissionMode) => void;
  /** something is waiting for the human (a sound cue) */
  onWaiting: (what: string) => void;
  /** nothing is waiting any more */
  onAnswered: () => void;
}

const stopped: PermissionResult = { behavior: 'deny', message: 'The request was cancelled.' };

export function permissionHandler({ ui, allowed, onMode, onWaiting, onAnswered }: Hooks): CanUseTool {
  const askHuman: CanUseTool = async (name, input, options) => {
    const { signal, suggestions, suppressAlwaysAllowRule } = options;
    if (name === 'ExitPlanMode') {
      onWaiting('the plan is ready');
      const answer = await ui.ask('Build this plan? (or type what to change)', PLAN_CHOICES, {
        signal, read: { title: 'the plan', text: String(input.plan ?? '(no plan text received)') },
      });
      if (answer === null) return stopped;
      const mode: PermissionMode | undefined = answer === PLAN_CHOICES[0] ? 'acceptEdits' : answer === PLAN_CHOICES[1] ? 'default' : undefined;
      if (!mode) {
        const note = answer === PLAN_CHOICES[2] ? '' : ` They said: ${answer}`;
        return { behavior: 'deny', message: `The human wants to keep planning.${note}` };
      }
      onMode(mode);
      return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] };
    }

    if (name === 'AskUserQuestion') {
      const answers: Record<string, string> = {};
      for (const q of (input.questions ?? []) as { question: string; multiSelect?: boolean; options: { label: string; description?: string }[] }[]) {
        onWaiting(q.question);
        const answer = await ui.ask(`${q.question}${q.multiSelect ? ' (type several, comma separated)' : ''}`, q.options.map((o) => o.label), {
          signal, read: { title: q.question, text: q.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`).join('\n') },
        });
        if (answer === null) return stopped;
        answers[q.question] = answer;
      }
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }

    const detail = name === 'Bash' ? String(input.command ?? '') : String(input.file_path ?? input.path ?? input.url ?? input.pattern ?? '');
    // say why we're asking: "even in auto mode?" should answer itself
    const what = `${name}${detail ? `: ${detail}` : ''}${options.decisionReason ? `\n(${options.decisionReason})` : ''}`;
    onWaiting(what);
    const canAlways = !!suggestions?.length && !suppressAlwaysAllowRule;
    const answer = await ui.confirm(what, { signal, always: canAlways, covered: (mode) => modeCovers(mode, name, options) });
    if (answer === null) return stopped;
    if (answer === 'no') return { behavior: 'deny', message: 'The human said no.' };
    return { behavior: 'allow', updatedInput: input, ...(answer === 'always' ? { updatedPermissions: suggestions } : {}) };
  };

  return async (name, input, options) => {
    if (allowed.includes(name)) return { behavior: 'allow', updatedInput: input };
    try { return await askHuman(name, input, options); }
    finally { if (ui.mode.kind === 'prompt') onAnswered(); }
  };
}
