import { useEffect, useRef, useState } from 'react';
import { Building2, MessageSquare, Search, Zap } from 'lucide-react';
import type { Business, Quote } from '../../shared/types';
import type { NavTab } from '../lib/content';

interface QuickPaletteProps {
  open: boolean;
  businesses: Business[];
  quotes: Quote[];
  onClose: () => void;
  onJumpTab: (tab: NavTab) => void;
  onSelectBusiness: (id: number) => void;
  onOpenQuoteThread: (quoteId: number) => void;
  onRunNow: () => Promise<void>;
}

export function QuickPalette({
  open,
  businesses,
  quotes,
  onClose,
  onJumpTab,
  onSelectBusiness,
  onOpenQuoteThread,
  onRunNow,
}: QuickPaletteProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;
  const q = query.trim().toLowerCase();

  const actions = [
    { label: 'Go to Home', run: () => onJumpTab('home') },
    { label: 'Go to Enquiry Inbox', run: () => onJumpTab('leads') },
    { label: 'Go to Quotes & Inbox', run: () => onJumpTab('quotes') },
    { label: 'Go to Follow-up Approvals', run: () => onJumpTab('autoreply') },
    { label: 'Connect Zapier / Make / n8n / Sheets', run: () => onJumpTab('integrations') },
    { label: 'Open Reports & Settings', run: () => onJumpTab('settings') },
    { label: 'Run Follow-Ups Now', run: () => { void onRunNow(); } },
  ].filter((a) => !q || a.label.toLowerCase().includes(q));

  const matchedBiz = businesses.filter((b) => !q || b.name.toLowerCase().includes(q));
  const matchedQuotes = quotes
    .filter(
      (item) =>
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.service.toLowerCase().includes(q) ||
        (item.email ?? '').toLowerCase().includes(q)
    )
    .slice(0, 6);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick search"
      className="fixed inset-0 z-[70] flex items-start justify-center bg-slate-900/40 p-4 pt-20 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
            placeholder="Search quotes, switch businesses, or jump anywhere..."
            className="w-full bg-transparent text-sm outline-none"
          />
          <kbd className="rounded border border-[var(--border)] bg-[var(--card-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[420px] overflow-y-auto no-scrollbar p-2 text-sm">
          {actions.length > 0 && (
            <div className="p-1.5">
              <p className="mb-1 px-2 text-xs font-medium text-[var(--muted)]">Quick Actions</p>
              {actions.map((a) => (
                <button
                  key={a.label}
                  type="button"
                  onClick={() => {
                    a.run();
                    onClose();
                  }}
                  className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]"
                >
                  <Zap className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                  {a.label}
                </button>
              ))}
            </div>
          )}

          {matchedBiz.length > 0 && (
            <div className="p-1.5">
              <p className="mb-1 px-2 text-xs font-medium text-[var(--muted)]">Businesses</p>
              {matchedBiz.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    onSelectBusiness(b.id);
                    onClose();
                  }}
                  className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm hover:bg-[var(--card-elevated)]"
                >
                  <Building2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  {b.name}
                </button>
              ))}
            </div>
          )}

          {matchedQuotes.length > 0 && (
            <div className="p-1.5">
              <p className="mb-1 px-2 text-xs font-medium text-[var(--muted)]">Quotes</p>
              {matchedQuotes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onOpenQuoteThread(item.id);
                    onClose();
                  }}
                  className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-sm hover:bg-[var(--card-elevated)]"
                >
                  <span className="flex items-center gap-2 truncate">
                    <MessageSquare className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    <span className="font-medium">{item.name}</span>
                    <span className="truncate text-xs text-[var(--muted)]">{item.service}</span>
                  </span>
                  <span className="text-xs capitalize text-[var(--brand)]">{item.status}</span>
                </button>
              ))}
            </div>
          )}

          {actions.length === 0 && matchedBiz.length === 0 && matchedQuotes.length === 0 && (
            <p className="py-8 text-center text-sm text-[var(--muted)]">No matching actions, businesses, or quotes.</p>
          )}
        </div>
      </div>
    </div>
  );
}
