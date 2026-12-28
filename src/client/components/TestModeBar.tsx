import { useState } from 'react';
import { Clock, Database, FastForward, RotateCcw } from 'lucide-react';
import type { AppState, SchedulerRunResult } from '../../shared/types';

interface TestModeBarProps {
  state: AppState;
  pageTitle: string;
  onToggleTestMode: (enabled: boolean) => Promise<void>;
  onSeed: () => Promise<void>;
  onAdvance: (payload: { hours?: number; days?: number; targetIso?: string }) => Promise<SchedulerRunResult | null>;
  onResetClock: () => Promise<void>;
}

export function TestModeBar({
  state,
  pageTitle,
  onToggleTestMode,
  onSeed,
  onAdvance,
  onResetClock,
}: TestModeBarProps) {
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');

  const run = async (fn: () => Promise<SchedulerRunResult | null | void>, label: string) => {
    setBusy(true);
    try {
      const res = await fn();
      if (res) {
        setSummary(`${label}: ${res.sent} sent · ${res.retried} retrying · ${res.failed} failed · ${res.blocked} blocked`);
      } else {
        setSummary(label);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hidden border-b border-[var(--border)] bg-[var(--surface)]/95 px-6 py-2.5 backdrop-blur lg:block lg:px-8">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-[var(--muted)]">{pageTitle}</span>
          {state.testMode && (
            <span className="rounded-full bg-[var(--brand-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--brand)]">
              Simulated clock:{' '}
              {new Date(state.currentTime).toLocaleString(undefined, {
                month: 'short',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.testMode && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(onSeed, 'Sample data loaded')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--brand)]"
              >
                <Database className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                Load Samples
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => onAdvance({ hours: 1 }), '+1h')}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]"
              >
                <FastForward className="h-3 w-3 text-[var(--brand)]" aria-hidden="true" />
                +1h
              </button>
              <button type="button" disabled={busy} onClick={() => run(() => onAdvance({ days: 1 }), '+1d')} className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]">+1d</button>
              <button type="button" disabled={busy} onClick={() => run(() => onAdvance({ days: 3 }), '+3d')} className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]">+3d</button>
              <button type="button" disabled={busy} onClick={() => run(() => onAdvance({ days: 7 }), '+7d')} className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-medium hover:border-[var(--brand)]">+7d</button>
              <button type="button" disabled={busy} onClick={() => run(onResetClock, 'Clock reset')} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-xs text-[var(--muted)] hover:text-[var(--foreground)]" title="Reset clock">
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => onToggleTestMode(!state.testMode), state.testMode ? 'Test Mode off' : 'Test Mode on')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium ${
              state.testMode
                ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--foreground)]'
            }`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {state.testMode ? 'Test Mode On' : 'Test Mode'}
          </button>
        </div>
      </div>
      {summary && (
        <p role="status" aria-live="polite" className="mx-auto mt-1.5 max-w-6xl text-xs font-medium text-[var(--brand)]">
          {summary}
        </p>
      )}
    </div>
  );
}
