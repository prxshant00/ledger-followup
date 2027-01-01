import { useState } from 'react';
import { Bot, Mail, MessageSquare, ShieldBan, Trash2, User } from 'lucide-react';
import type { OutboxMessage, SuppressionItem } from '../../shared/types';
import { api } from '../lib/api';
import { SpotlightCard } from './SpotlightCard';

interface OutboxViewProps {
  businessId: number;
  messages: OutboxMessage[];
  suppressions: SuppressionItem[];
  onRefresh: () => Promise<void>;
  onNotify?: (msg: string) => void;
}

export function OutboxView({ businessId, messages, suppressions, onRefresh, onNotify }: OutboxViewProps) {
  const [filter, setFilter] = useState<'all' | 'followup' | 'auto_reply' | 'manual'>('all');
  const visible = filter === 'all' ? messages : messages.filter((m) => m.messageType === filter);

  const handleUnblock = async (supp: SuppressionItem) => {
    await api.removeSuppression(businessId, supp.id);
    onNotify?.(`Removed ${supp.contactValue} from STOP list.`);
    await onRefresh();
  };

  return (
    <div className="reveal-panel space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Sent Outbox ({visible.length})</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Every outbound follow-up, auto-reply, and manual message recorded locally or sent to your tools.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'followup', 'auto_reply', 'manual'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilter(t)}
              className={`min-h-[38px] rounded-lg px-3.5 text-xs font-medium capitalize ${
                filter === t
                  ? 'bg-[var(--brand)] text-white'
                  : 'border border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      <SpotlightCard className="p-5">
        {visible.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--muted)]">No messages match this filter yet.</p>
        ) : (
          <div className="space-y-3">
            {visible.map((m) => {
              const badge =
                m.status === 'sent'
                  ? 'bg-[var(--success-soft)] text-[var(--success)]'
                  : m.status === 'failed'
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                  : m.status === 'retrying'
                  ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                  : 'bg-[var(--card-elevated)] text-[var(--muted)]';
              return (
                <article key={m.id} className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {m.messageType === 'auto_reply' ? (
                        <Bot className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                      ) : m.messageType === 'manual' ? (
                        <User className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />
                      ) : m.channel === 'email' ? (
                        <Mail className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                      ) : (
                        <MessageSquare className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                      )}
                      <span className="font-semibold">{m.quoteName ?? `Quote #${m.quoteId}`}</span>
                      <span className="text-xs text-[var(--muted)]">to {m.recipient}</span>
                      <span className="rounded-full bg-[var(--card)] px-2 py-0.5 text-xs text-[var(--muted)]">
                        {m.stepNumber === null ? m.messageType.replace('_', ' ') : m.stepNumber < 0 ? 'Enquiry' : m.stepNumber >= 100 ? 'Reviewed draft' : `Step ${m.stepNumber}`}
                      </span>
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${badge}`}>
                      {m.status} · {m.deliveryMode}
                    </span>
                  </div>
                  {m.subject && <p className="mt-2 text-xs font-semibold">{m.subject}</p>}
                  <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--muted)]">{m.body}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
                    <span>
                      {m.sentAt
                        ? `Sent ${new Date(m.sentAt).toLocaleString()}`
                        : m.nextRetryAt
                        ? `Next retry ${new Date(m.nextRetryAt).toLocaleString()}`
                        : new Date(m.createdAt).toLocaleString()}
                    </span>
                    {m.errorReason && <span className="text-[var(--danger)]">{m.errorReason}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </SpotlightCard>

      <SpotlightCard className="p-6">
        <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3">
          <ShieldBan className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
          <h2 className="text-base font-semibold">Unsubscribed Contacts / STOP List ({suppressions.length})</h2>
        </div>
        {suppressions.length === 0 ? (
          <p className="py-4 text-sm text-[var(--muted)]">No one is blocked for this business.</p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
            {suppressions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <span className="rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-xs font-medium uppercase text-[var(--danger)]">
                    {s.contactType}
                  </span>{' '}
                  <span className="font-medium">{s.contactValue}</span>
                  <span className="ml-2 text-xs text-[var(--muted)]">{s.reason}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleUnblock(s)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] px-3 text-xs text-[var(--muted)] hover:border-[var(--danger)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </SpotlightCard>
    </div>
  );
}
