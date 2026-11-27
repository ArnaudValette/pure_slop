import { query } from '@anthropic-ai/claude-agent-sdk';

export const SMALL_MODEL = 'claude-haiku-5-5';

export async function oneShot(prompt: string, opts: { system: string; model?: string; cwd?: string }): Promise<{ text: string; costUsd: number }> {
  const q = query({
    prompt,
    options: {
      model: opts.model ?? SMALL_MODEL, cwd: opts.cwd, systemPrompt: opts.system,
      tools: [], maxTurns: 1, settingSources: [], persistSession: false, stderr: () => {},
    },
  });
  let text = '', costUsd = 0;
  for await (const m of q as AsyncIterable<any>) {
    if (m.type === 'assistant') {
      for (const b of m.message.content ?? []) if (b.type === 'text') text += b.text;
    } else if (m.type === 'result' && typeof m.total_cost_usd === 'number') costUsd += m.total_cost_usd;
  }
  return { text, costUsd };
}
