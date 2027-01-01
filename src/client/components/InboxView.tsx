import { useEffect, useState } from 'react';
import {
  Ban,
  Bot,
  Mail,
  MessageSquare,
  Trophy,
  User,
  XCircle,
} from 'lucide-react';
import type {
  Business,
  ConversationMessage,
  ConversationThreadSummary,
  Quote,
} from '../../shared/types';
import { api } from '../lib/api';
import { SpotlightCard } from './SpotlightCard';
import { PilotRecordReply } from './PilotRecordReply';
import {QuoteReviewPlanPanel} from './QuoteReviewPlanPanel';

interface InboxViewProps {
  business: Business;
  quotes: Quote[];
  initialQuoteId?: number | null;
  onRefresh: () => Promise<void>;
  onGoToQuotes: () => void;
}

export function InboxView({ business, quotes, initialQuoteId, onRefresh, onGoToQuotes }: InboxViewProps) {
  const [threads, setThreads] = useState<ConversationThreadSummary[]>([]);
  const [selectedQuoteId, setSelectedQuoteId] = useState<number | null>(initialQuoteId ?? null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [statusNote, setStatusNote] = useState('');
  const [busy, setBusy] = useState(false);

  const loadThreads = async () => {
    const list = await api.getConversations(business.id);
    setThreads(list);
    if (!selectedQuoteId) {
      setSelectedQuoteId(list[0]?.quoteId ?? quotes[0]?.id ?? null);
    }
  };

  useEffect(() => {
    setSelectedQuoteId(initialQuoteId ?? null);
    loadThreads().catch(() => {});
  }, [business.id, initialQuoteId]);

  useEffect(() => {
    if (selectedQuoteId) {
      api.getQuoteMessages(business.id, selectedQuoteId).then(setMessages).catch(() => {});
    } else {
      setMessages([]);
    }
  }, [business.id, selectedQuoteId]);

  const activeQuote = quotes.find((q) => q.id === selectedQuoteId) ?? null;

  const handleQuickStatus = async (status: 'won' | 'lost') => {
    if (!activeQuote) return;
    setBusy(true);
    try {
      await api.updateQuoteStatus(business.id, activeQuote.id, status);
      setStatusNote(`Marked "${activeQuote.name}" as ${status.toUpperCase()}.`);
      await Promise.all([loadThreads(), onRefresh()]);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!activeQuote) return;
    setBusy(true);
    try {
      const response=await fetch('/api/pilot/businesses/'+business.id+'/quotes/'+activeQuote.id+'/opt-out',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      if (!response.ok) throw new Error('Unable to record opt-out.');
      setStatusNote(`STOP applied for "${activeQuote.name}". All future messages from this business are blocked.`);
      await Promise.all([
        api.getQuoteMessages(business.id, activeQuote.id).then(setMessages),
        loadThreads(),
        onRefresh(),
      ]);
    } finally {
      setBusy(false);
    }
  };

  // Show active threads first, then remaining quotes so user can test auto-replies on any quote immediately
  const threadQuoteIds = new Set(threads.map((t) => t.quoteId));
  const otherQuotes = quotes.filter((q) => !threadQuoteIds.has(q.id));

  return (
    <div className="reveal-panel space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div>
        <h1 className="text-2xl font-semibold">Inbox & Threads</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Review follow-up messages and customer replies. Replies stop the follow-up sequence.
        </p>
        </div>
        <button type="button" onClick={onGoToQuotes} className="min-h-[44px] border border-[var(--border)] px-4 text-sm hover:border-[var(--brand)]">Back to quotes</button>
      </div>

      {statusNote && (
        <div role="status" aria-live="polite" className="border border-[var(--brand)]/40 bg-[var(--brand-soft)] px-4 py-3 text-sm text-[var(--foreground)]">
          {statusNote}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Thread sidebar */}
        <SpotlightCard className="max-h-[700px] overflow-y-auto lg:col-span-4">
          <div className="border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3 font-mono text-[10px] tracking-widest text-[var(--muted)] uppercase">
            Active Conversations ({threads.length})
          </div>
          {threads.length === 0 ? (
            <p className="px-4 py-5 text-xs text-[var(--muted)]">
              No messages yet. Select a quote to record a customer response.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {threads.map((t) => {
                const active = t.quoteId === selectedQuoteId;
                return (
                  <li key={t.quoteId}>
                    <button
                      type="button"
                      onClick={() => setSelectedQuoteId(t.quoteId)}
                      className={`w-full px-4 py-3.5 text-left ${
                        active ? 'bg-[var(--brand-soft)] border-l-2 border-[var(--brand)]' : 'hover:bg-[var(--surface)]/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-[var(--foreground)]">{t.quoteName}</span>
                        <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--brand)]">{t.status}</span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[var(--muted)]">{t.service}</p>
                      <p className="mt-1 truncate text-xs text-[var(--foreground)]/80">{t.lastMessagePreview}</p>
                      <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-[var(--muted)]">
                        <span>{t.messageCount} msgs · {t.autoRepliesSent} auto</span>
                        <span>{new Date(t.lastMessageAt).toLocaleDateString()}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {otherQuotes.length > 0 && (
            <>
              <div className="border-y border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-mono text-[10px] tracking-widest text-[var(--muted)] uppercase">
                Other Quotes ({otherQuotes.length})
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {otherQuotes.map((q) => {
                  const active = q.id === selectedQuoteId;
                  return (
                    <li key={q.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedQuoteId(q.id)}
                        className={`w-full px-4 py-3 text-left ${
                          active ? 'bg-[var(--brand-soft)] border-l-2 border-[var(--brand)]' : 'hover:bg-[var(--surface)]/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-[var(--foreground)]">{q.name}</span>
                          <span className="font-mono text-[10px] text-[var(--muted)] uppercase">{q.status}</span>
                        </div>
                        <p className="truncate text-[11px] text-[var(--muted)]">{q.service}</p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </SpotlightCard>

        {/* Active conversation thread */}
        <SpotlightCard crosshairs className="flex flex-col lg:col-span-8">
          {!activeQuote ? (
            <div className="p-10 text-center text-sm text-[var(--muted)]">
              Select a quote or conversation to inspect its messages.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5 py-4">
                <div>
                  <h2 className="text-base font-semibold text-[var(--foreground)]">
                    {activeQuote.name}{' '}
                    <span className="ml-2 font-mono text-[11px] uppercase text-[var(--brand)]">
                      {activeQuote.status}
                    </span>
                  </h2>
                  <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                    {activeQuote.service} · Value {activeQuote.value.toLocaleString()} ·{' '}
                    {activeQuote.email ?? 'no email'} · {activeQuote.phone ?? 'no phone'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleQuickStatus('won')}
                    className="inline-flex min-h-[36px] items-center gap-1 border border-[var(--border)] px-2.5 font-mono text-[10px] text-[var(--success)] hover:border-[var(--success)]"
                  >
                    <Trophy className="h-3 w-3" aria-hidden="true" />
                    Won
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleQuickStatus('lost')}
                    className="inline-flex min-h-[36px] items-center gap-1 border border-[var(--border)] px-2.5 font-mono text-[10px] text-[var(--muted)] hover:border-[var(--foreground)]"
                  >
                    <XCircle className="h-3 w-3" aria-hidden="true" />
                    Lost
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleStop}
                    className="inline-flex min-h-[36px] items-center gap-1 border border-[var(--border)] px-2.5 font-mono text-[10px] text-[var(--danger)] hover:border-[var(--danger)]"
                  >
                    <Ban className="h-3 w-3" aria-hidden="true" />
                    STOP
                  </button>
                </div>
              </div>

              {['open','replied'].includes(activeQuote.status)&&<QuoteReviewPlanPanel key={activeQuote.id+'-'+activeQuote.updatedAt+'-'+activeQuote.lastReplyAt} businessId={business.id} quoteId={activeQuote.id}/>}
              {/* Message timeline */}
              <div className="max-h-[380px] min-h-[240px] space-y-3 overflow-y-auto p-5">
                {messages.length === 0 ? (
                  <p className="py-10 text-center text-xs text-[var(--muted)]">
                    No conversation history yet for {activeQuote.name}. Record a response below.
                  </p>
                ) : (
                  messages.map((m) => {
                    const isInbound = m.direction === 'inbound_reply';
                    const isAuto = m.direction === 'outbound_auto_reply';
                    const isManual = m.direction === 'outbound_manual';

                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isInbound ? 'items-start' : 'items-end'}`}
                      >
                        <div
                          className={`w-full max-w-[85%] rounded-xl border p-3.5 text-sm ${
                            isInbound
                              ? 'border-[var(--border)] bg-[var(--card-elevated)]'
                              : isAuto
                              ? 'border-[var(--brand)]/30 bg-[var(--brand-soft)]'
                              : isManual
                              ? 'border-[var(--success)]/30 bg-[var(--success-soft)]'
                              : 'border-[var(--border)] bg-[var(--card)]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase text-[var(--muted)]">
                            <span className="inline-flex items-center gap-1.5">
                              {isInbound ? (
                                <User className="h-3 w-3 text-[var(--foreground)]" aria-hidden="true" />
                              ) : isAuto ? (
                                <Bot className="h-3 w-3 text-[var(--brand)]" aria-hidden="true" />
                              ) : m.channel === 'email' ? (
                                <Mail className="h-3 w-3 text-[var(--brand)]" aria-hidden="true" />
                              ) : (
                                <MessageSquare className="h-3 w-3 text-[var(--brand)]" aria-hidden="true" />
                              )}
                              {isInbound
                                ? 'Customer Reply'
                                : isAuto
                                ? `Auto-Reply${m.matchedRuleName ? ` (${m.matchedRuleName})` : ''}`
                                : isManual
                                ? 'Manual Owner Reply'
                                : 'Scheduled Follow-Up'}
                            </span>
                            <span>
                              {m.channel} · {m.deliveryMode} · {m.status}
                            </span>
                          </div>
                          {m.subject && (
                            <p className="mt-1.5 text-xs font-semibold text-[var(--foreground)]">{m.subject}</p>
                          )}
                          <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--foreground)]">{m.body}</p>
                          <p className="mt-1.5 font-mono text-[10px] text-[var(--muted)]">
                            {new Date(m.createdAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <PilotRecordReply businessId={business.id} quoteId={activeQuote.id} onRefresh={async()=>{ await Promise.all([api.getQuoteMessages(business.id,activeQuote.id).then(setMessages),loadThreads(),onRefresh()]); }} />
            </>
          )}
        </SpotlightCard>
      </div>
    </div>
  );
}
