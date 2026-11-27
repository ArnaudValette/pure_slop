import type { Query } from '@anthropic-ai/claude-agent-sdk';

export interface Window { pct: number; resetsAt?: number }
export interface Usage {
  context?: number;
  fiveHour?: Window;
  week?: Window;
  cost?: number;
}

const toWindow = (w?: { utilization: number | null; resets_at: string | null } | null): Window | undefined =>
  typeof w?.utilization === 'number'
    ? { pct: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : undefined }
    : undefined;

export class UsageMeter {
  value: Usage = {};
  everyMs = 10_000;
  private last = 0;
  private q: Query;

  constructor(q: Query) { this.q = q; }

  async refresh(force = false): Promise<void> {
    if (!force && Date.now() - this.last < this.everyMs) return;
    this.last = Date.now();
    await Promise.all([
      this.q.getContextUsage({ detail: 'summary' }).then((c) => { this.value.context = c.percentage; }, () => {}),
      this.plan().catch(() => {}),
    ]);
  }

  private async plan() {
    const u = await this.q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.({ skipBehaviors: true });
    if (!u) return;
    this.value.cost = u.session.total_cost_usd;
    if (u.rate_limits) {
      this.value.fiveHour = toWindow(u.rate_limits.five_hour);
      this.value.week = toWindow(u.rate_limits.seven_day);
    }
  }
}

export function until(at: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((at - now) / 60_000));
  if (min < 60) return `${min}m`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
  return `${Math.round(min / (24 * 60))}d`;
}
