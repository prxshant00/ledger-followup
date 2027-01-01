import { Fragment, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Trophy,
  Upload,
  XCircle,
} from 'lucide-react';
import type { Business, ChannelPreference, CsvImportResult, Quote, QuoteEvent, QuoteStatus } from '../../shared/types';
import { api } from '../lib/api';
import { quoteEditChanges, quoteEditVersion } from '../../shared/quote-edit';
import { SpotlightCard } from './SpotlightCard';
import { currencyForTimeZone,formatMoney } from '../lib/format';

interface QuotesViewProps {
  business: Business;
  quotes: Quote[];
  onRefresh: () => Promise<void>;
  onOpenInbox: (quoteId: number) => void;
  onNotify?: (msg: string, tone?: 'success' | 'error') => void;
}

const STATUS_BADGE: Record<QuoteStatus, string> = {
  open: 'bg-[var(--brand-soft)] text-[var(--brand)]',
  replied: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  won: 'bg-[var(--success-soft)] text-[var(--success)]',
  lost: 'bg-[var(--card-elevated)] text-[var(--muted)]',
};

export function QuotesView({ business, quotes, onRefresh, onOpenInbox, onNotify }: QuotesViewProps) {
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [showImport, setShowImport] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editingQuote, setEditingQuote] = useState<Quote | null>(null);
  const [originalQuote, setOriginalQuote] = useState<Quote | null>(null);
  const [editError, setEditError] = useState('');
  const [savingQuote, setSavingQuote] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);
  const [importError, setImportError] = useState('');
  const [previewSource,setPreviewSource]=useState<string|null>(null);
  const [importBusy,setImportBusy]=useState(false);
  const [expandedQuoteId, setExpandedQuoteId] = useState<number | null>(null);
  const [historyMap, setHistoryMap] = useState<Record<number, QuoteEvent[]>>({});

  const [newQuote, setNewQuote] = useState({
    name: '',
    email: '',
    phone: '',
    service: '',
    quoteDate: new Date().toISOString().slice(0, 10),
    value: '0',
    consent: false,
    preferredChannel: 'auto' as ChannelPreference,
    notes: '',
  });

  const notify = (msg: string, tone: 'success' | 'error' = 'success') => onNotify?.(msg, tone);

  const filtered = quotes.filter((q) => {
    if (statusFilter && q.status !== statusFilter) return false;
    if (search.trim()) {
      const s = search.toLowerCase();
      return (
        q.name.toLowerCase().includes(s) ||
        q.service.toLowerCase().includes(s) ||
        (q.email ?? '').toLowerCase().includes(s) ||
        (q.phone ?? '').toLowerCase().includes(s)
      );
    }
    return true;
  });

  const allSelected = filtered.length > 0 && filtered.every((q) => selectedIds.includes(q.id));

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : filtered.map((q) => q.id));
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulk = async (action: 'mark_won' | 'mark_lost' | 'mark_open' | 'enable_consent' | 'disable_consent' | 'delete') => {
    if (selectedIds.length === 0) return;
    if (action === 'enable_consent' && !window.confirm('Confirm you have recorded permission for email follow-ups for every selected customer.')) return;
    if (action === 'delete' && !window.confirm('Permanently delete the selected quotes and their history?')) return;
    try {
      const res = await api.bulkQuotesAction(business.id, selectedIds, action);
      setSelectedIds([]);
      notify(`Updated ${res.affected} quote(s).`);
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update quotes.', 'error');
    }
  };

  const updateCsv=(text:string)=>{setCsvText(text);setPreviewSource(null);setImportResult(null);setImportError('');};
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file=e.target.files?.[0];if(!file)return;
    const reader=new FileReader();reader.onload=()=>updateCsv(String(reader.result??''));
    reader.onerror=()=>setImportError('Could not read this CSV file.');
    reader.readAsText(file);
  };
  const handleImportSubmit = async (preview:boolean) => {
    if(importBusy)return;
    setImportError('');
    if(!csvText.trim()){setImportError('Paste CSV text or choose a file first.');return;}
    if(!preview&&previewSource!==csvText){setImportError('Preview the current CSV before importing.');return;}
    setImportBusy(true);
    if(preview){setPreviewSource(null);setImportResult(null);}
    try{
      const result=await api.importCsv(business.id,csvText,preview);
      setImportResult(result);
      if(preview)setPreviewSource(csvText);
      else {
        setPreviewSource(null);
        notify(`Imported ${result.inserted} new, updated ${result.updated}, rejected ${result.rejected}.`);
        await onRefresh();
      }
    }catch(err){setImportError(err instanceof Error?err.message:'Import failed.');}
    finally{setImportBusy(false);}
  };

  const handleCreateQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingQuote) return;
    setSavingQuote(true);
    try {
      await api.createQuote(business.id, { ...newQuote, value: Number(newQuote.value || 0), status: 'open' });
      setShowAdd(false);
      setNewQuote({ ...newQuote, name: '', email: '', phone: '', service: '', value: '0', notes: '', consent: false });
      notify('Quote added.');
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create quote.', 'error');
    } finally { setSavingQuote(false); }
  };

  const openEdit = (quote: Quote) => {
    setOriginalQuote({ ...quote });
    setEditingQuote({ ...quote });
    setEditError('');
  };

  const closeEdit = () => {
    setEditingQuote(null);
    setOriginalQuote(null);
    setEditError('');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQuote || !originalQuote || savingQuote) return;
    const changes = quoteEditChanges(originalQuote, editingQuote);
    if (Object.keys(changes).length === 0) {
      closeEdit();
      return;
    }
    setSavingQuote(true);
    setEditError('');
    try {
      await api.updateQuote(business.id, editingQuote.id, {
        ...changes,
        expectedVersion: quoteEditVersion(originalQuote),
      });
      closeEdit();
      notify('Quote saved.');
      await onRefresh();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update quote.');
      // Keep unsaved text visible; closing and reopening retrieves the latest revision.
      await onRefresh().catch(() => {});
    } finally { setSavingQuote(false); }
  };

  const toggleHistory = async (quoteId: number) => {
    if (expandedQuoteId === quoteId) {
      setExpandedQuoteId(null);
      return;
    }
    setExpandedQuoteId(quoteId);
    try {
      const events = await api.getQuoteHistory(business.id, quoteId);
      setHistoryMap((prev) => ({ ...prev, [quoteId]: events }));
    } catch (err) {
      setExpandedQuoteId(null);
      notify(err instanceof Error ? err.message : 'Could not load history.', 'error');
    }
  };

  const handleStatus = async (quote: Quote, status: QuoteStatus) => {
    try {
      await api.updateQuoteStatus(business.id, quote.id, status);
      notify(`Marked "${quote.name}" as ${status}.`);
      await onRefresh();
      if (expandedQuoteId === quote.id) {
        const events = await api.getQuoteHistory(business.id, quote.id);
        setHistoryMap((prev) => ({ ...prev, [quote.id]: events }));
      }
    } catch (err) { notify(err instanceof Error ? err.message : 'Could not update status.', 'error'); }
  };

  const handleDelete = async (quote: Quote) => {
    if (!window.confirm(`Permanently delete the quote for "${quote.name}" and its history?`)) return;
    try {
      await api.deleteQuote(business.id, quote.id);
      notify(`Deleted quote "${quote.name}".`);
      await onRefresh();
    } catch (err) { notify(err instanceof Error ? err.message : 'Could not delete quote.', 'error'); }
  };

  return (
    <div className="reveal-panel space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Quotes ({quotes.length})</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Add, edit, bulk-update, or import CSV quotes. Re-importing updates existing quotes without restarting reminders.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-sm font-medium text-white hover:bg-[var(--brand-hover)]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Quote
          </button>
          <button
            type="button"
            onClick={() => setShowImport((v) => !v)}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[var(--brand)] bg-[var(--brand-soft)] px-4 text-sm font-medium text-[var(--brand)] hover:bg-[var(--brand)] hover:text-white"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            {showImport ? 'Hide Import' : 'Import CSV'}
          </button>
          <a
            href={`/api/businesses/${business.id}/quotes/export-csv`}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 text-sm font-medium hover:border-[var(--brand)]"
          >
            <Download className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
            Export
          </a>
        </div>
      </div>

      {/* Add Quote Form */}
      {showAdd && (
        <SpotlightCard className="p-6">
          <form onSubmit={handleCreateQuote} className="space-y-4">
            <h2 className="text-base font-semibold">Add a New Quote</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input required aria-label="Customer name" placeholder="Customer name *" value={newQuote.name} onChange={(e) => setNewQuote({ ...newQuote, name: e.target.value })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input required aria-label="Service" placeholder="Service *" value={newQuote.service} onChange={(e) => setNewQuote({ ...newQuote, service: e.target.value })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input type="email" aria-label="Email" placeholder="Email" value={newQuote.email} onChange={(e) => setNewQuote({ ...newQuote, email: e.target.value, consent: false })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input aria-label="Phone" placeholder="Phone (e.g. 07700 900123)" value={newQuote.phone} onChange={(e) => setNewQuote({ ...newQuote, phone: e.target.value, consent: false })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input type="date" aria-label="Quote date" required value={newQuote.quoteDate} onChange={(e) => setNewQuote({ ...newQuote, quoteDate: e.target.value })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input type="number" min={0} max={100000000} step="0.01" aria-label="Quote value" placeholder="Value" value={newQuote.value} onChange={(e) => setNewQuote({ ...newQuote, value: e.target.value })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <select aria-label="Preferred channel" value={newQuote.preferredChannel} onChange={(e) => setNewQuote({ ...newQuote, preferredChannel: e.target.value as ChannelPreference })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                <option value="auto">Channel: Auto</option>
                <option value="email">Channel: Email</option>
                <option value="sms">Channel: SMS</option>
              </select>
              <label className="flex min-h-[42px] cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] px-3 text-sm">
                <input type="checkbox" disabled={!newQuote.email.trim()} checked={newQuote.consent} onChange={(e) => setNewQuote({ ...newQuote, consent: e.target.checked })} className="h-4 w-4 accent-[var(--brand)]" />
                Email follow-up permitted
              </label>
            </div>
            <input aria-label="Notes" placeholder="Notes (optional)" value={newQuote.notes} onChange={(e) => setNewQuote({ ...newQuote, notes: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="min-h-[40px] rounded-lg border border-[var(--border)] px-4 text-sm text-[var(--muted)]">Cancel</button>
              <button type="submit" disabled={savingQuote} className="min-h-[40px] rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white disabled:opacity-60">{savingQuote ? "Saving…" : "Save Quote"}</button>
            </div>
          </form>
        </SpotlightCard>
      )}

      {/* CSV Import Panel */}
      {showImport && (
        <SpotlightCard className="space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Import Quotes from CSV</h2>
              <p className="text-xs text-[var(--muted)]">
                Columns: name, phone, email, service, quote date, value, status, consent, preferred channel. Use {currencyForTimeZone(business.timeZone)} amounts with decimal points and yes/no consent. Preview before importing.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={`/api/businesses/${business.id}/quotes/sample-csv`} className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:border-[var(--brand)]">
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> CSV template
              </a>
              <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:border-[var(--brand)]">
                <Upload className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" /> Choose File
                <input type="file" accept=".csv,text/csv" onChange={handleFileUpload} disabled={importBusy} className="sr-only" />
              </label>
            </div>
          </div>
          <textarea aria-label="Quote CSV content" value={csvText} disabled={importBusy} onChange={(e) => updateCsv(e.target.value)} rows={5} placeholder="Paste CSV content here or choose a file..." className="w-full rounded-lg border border-[var(--field-border)] p-3 font-mono text-xs" />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={importBusy} onClick={()=>void handleImportSubmit(true)} className="min-h-[42px] rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white">{importBusy?'Working…':'Preview import'}</button>
            {previewSource===csvText&&importResult&&(importResult.inserted+importResult.updated)>0&&<button type="button" disabled={importBusy} onClick={()=>void handleImportSubmit(false)} className="min-h-[42px] rounded-lg bg-[var(--success)] px-5 text-sm font-medium text-white">Confirm import of valid rows</button>}
            <button
              type="button"
              onClick={async () => {
                try{const res=await fetch(`/api/businesses/${business.id}/quotes/sample-csv`);
                  if(!res.ok)throw Error('Could not load the CSV template.');
                  updateCsv(await res.text());
                }catch(err){setImportError(err instanceof Error?err.message:'Could not load template.');}
              }}
              className="min-h-[42px] rounded-lg border border-[var(--border)] px-4 text-sm font-medium hover:border-[var(--brand)]"
            >
              Load CSV template
            </button>
          </div>
          {importError && <p role="alert" className="rounded-lg bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">{importError}</p>}
          {importResult && (
            <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4 text-sm" aria-live="polite">
              <p className="font-semibold">{previewSource===csvText?'Preview only — no data changed':'Import result'}</p>
              {previewSource===csvText&&<p className="text-xs text-[var(--muted)]">Confirm to save valid rows. Rejected rows will be skipped. Counts are recalculated against the current database; an import never grants missing permission on an existing quote.</p>}
              <div className="flex flex-wrap gap-4 font-medium">
                <span>Total: {importResult.totalRows}</span>
                <span className="text-[var(--success)]">{previewSource===csvText?'Would add':'Added'}: {importResult.inserted}</span>
                <span className="text-[var(--brand)]">{previewSource===csvText?'Would update':'Updated'}: {importResult.updated}</span>
                <span className={importResult.rejected > 0 ? 'text-[var(--danger)]' : 'text-[var(--muted)]'}>Rejected: {importResult.rejected}</span>
              </div>
              {!!importResult.warnings?.length&&<ul className="space-y-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--warning)]">{importResult.warnings.map(w=><li key={w.row}>Row {w.row} ({w.name}): {w.reasons.join(' ')}</li>)}</ul>}
              {importResult.errors.length > 0 && (
                <ul className="space-y-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--danger)]">
                  {importResult.errors.map((err, i) => (
                    <li key={i}>Row {err.row} ({err.name}): {err.reasons.join(' ')}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </SpotlightCard>
      )}

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {['', 'open', 'replied', 'won', 'lost'].map((st) => (
            <button
              key={st || 'all'}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`min-h-[38px] rounded-lg px-3.5 text-sm font-medium capitalize ${
                statusFilter === st
                  ? 'bg-[var(--brand)] text-white'
                  : 'border border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {st || 'All'}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
          <input type="search" aria-label="Search quotes" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, service, email..." className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] pl-9 pr-3 text-sm" />
        </div>
      </div>

      {/* Bulk action bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-3 text-sm">
          <span className="font-medium text-[var(--brand)]">{selectedIds.length} quote(s) selected</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => handleBulk('mark_won')} className="min-h-[34px] rounded-lg bg-[var(--success)] px-3 text-xs font-medium text-white">Mark Won</button>
            <button type="button" onClick={() => handleBulk('mark_lost')} className="min-h-[34px] rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-medium">Mark Lost</button>
            <button type="button" onClick={() => handleBulk('enable_consent')} className="min-h-[34px] rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-medium">Set Consent Yes</button>
            <button type="button" onClick={() => handleBulk('delete')} className="min-h-[34px] rounded-lg bg-[var(--danger)] px-3 text-xs font-medium text-white">Delete</button>
          </div>
        </div>
      )}

      {/* Compact, actionable cards on narrow screens: no horizontal table scrolling. */}
      {filtered.length>0 && <section aria-label="Quote cards" className="space-y-3 md:hidden">
        {filtered.map(q=><article key={q.id} className="saas-card min-w-0 space-y-3 p-4">
          <div className="flex items-start gap-3">
            <input type="checkbox" aria-label={`Select ${q.name}`} checked={selectedIds.includes(q.id)} onChange={()=>toggleSelectOne(q.id)} className="mt-1 h-5 w-5 shrink-0 accent-[var(--brand)]"/>
            <div className="min-w-0 flex-1 break-words"><h2 className="font-semibold">{q.name}</h2><p className="text-sm">{q.service}</p><p className="text-xs text-[var(--muted)]">{q.email ?? q.phone ?? 'No contact'}</p></div>
            <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium capitalize ${STATUS_BADGE[q.status]}`}>{q.status}</span>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-y border-[var(--border)] py-2.5 text-sm">
            <strong>{formatMoney(q.value,business.timeZone)}</strong>
            <span className="text-[var(--muted)]">{q.quoteDate} · {q.sentCount ?? 0} sent</span>
            <span className={q.isSuppressed?'text-[var(--danger)]':'text-[var(--muted)]'}>{q.isSuppressed?'Opted out':q.consent?'Email permitted':'No permission'}</span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs font-medium">
            <button type="button" onClick={()=>openEdit(q)} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3">Edit Quote</button>
            <button type="button" onClick={()=>onOpenInbox(q.id)} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3">Messages</button>
            {q.status!=='won'&&<button type="button" onClick={()=>handleStatus(q,'won')} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3 text-[var(--success)]">Mark Won</button>}
            {q.status!=='lost'&&<button type="button" onClick={()=>handleStatus(q,'lost')} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3">Mark Lost</button>}
            {q.status!=='open'&&<button type="button" onClick={()=>handleStatus(q,'open')} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3">Reopen</button>}
            <button type="button" aria-expanded={expandedQuoteId===q.id} onClick={()=>toggleHistory(q.id)} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3">History</button>
            <button type="button" onClick={()=>handleDelete(q)} className="min-h-[44px] rounded-lg border border-[var(--border)] px-3 text-[var(--danger)]">Delete</button>
          </div>
          {expandedQuoteId===q.id&&<ul className="space-y-2 border-l-2 border-[var(--brand)]/30 pl-3 text-xs">{(historyMap[q.id]??[]).map(ev=><li key={ev.id}><strong>{ev.summary}</strong><p className="text-[var(--muted)]">{new Date(ev.createdAt).toLocaleString('en-GB')}</p>{ev.details&&<p className="break-words">{ev.details}</p>}</li>)}</ul>}
        </article>)}
      </section>}
      {/* Table */}
      <SpotlightCard className={filtered.length>0?"hidden md:block":""}>
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--muted)]">
            No quotes found. Click <strong>Add Quote</strong> or <strong>Import CSV</strong> above to get started.
          </div>
        ) : (
          <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--card-elevated)] text-xs font-medium text-[var(--muted)]">
                <th className="w-10 px-4 py-3">
                  <button type="button" aria-label="Select all quotes" onClick={toggleSelectAll} className={`flex h-5 w-5 items-center justify-center rounded border ${allSelected ? 'border-[var(--brand)] bg-[var(--brand)] text-white' : 'border-[var(--field-border)] bg-[var(--card)]'}`}>
                    {allSelected && <Check className="h-3.5 w-3.5" />}
                  </button>
                </th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Service</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3 text-right">Value</th>
                <th className="px-4 py-3">Consent</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filtered.map((q) => {
                const isExpanded = expandedQuoteId === q.id;
                const events = historyMap[q.id] ?? [];
                const checked = selectedIds.includes(q.id);
                return (
                  <Fragment key={q.id}>
                    <tr className={`hover:bg-[var(--card-elevated)]/60 ${checked ? 'bg-[var(--brand-soft)]/40' : ''}`}>
                      <td className="px-4 py-3.5 align-top">
                        <button type="button" aria-label={`Select ${q.name}`} onClick={() => toggleSelectOne(q.id)} className={`flex h-5 w-5 items-center justify-center rounded border ${checked ? 'border-[var(--brand)] bg-[var(--brand)] text-white' : 'border-[var(--field-border)] bg-[var(--card)]'}`}>
                          {checked && <Check className="h-3.5 w-3.5" />}
                        </button>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-semibold">{q.name}</div>
                        <div className="text-xs text-[var(--muted)]">{q.email ?? q.phone ?? 'No contact'}</div>
                        {q.isSuppressed && (
                          <span className="mt-1 inline-block rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--danger)]">
                            Unsubscribed (STOP)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div>{q.service}</div>
                        {q.notes && <div className="mt-0.5 truncate max-w-[180px] text-xs text-[var(--muted)]">{q.notes}</div>}
                      </td>
                      <td className="px-4 py-3.5 align-top text-xs text-[var(--muted)]">
                        <div>{q.quoteDate}</div>
                        <div className="text-[var(--brand)]">{q.sentCount ?? 0} sent</div>
                      </td>
                      <td className="px-4 py-3.5 align-top text-right font-medium">{formatMoney(q.value,business.timeZone)}</td>
                      <td className="px-4 py-3.5 align-top text-xs">
                        <span className={q.consent ? 'font-medium text-[var(--success)]' : 'font-medium text-[var(--danger)]'}>
                          {q.consent ? 'Yes' : 'No'}
                        </span>
                        <div className="capitalize text-[var(--muted)]">{q.preferredChannel}</div>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${STATUS_BADGE[q.status]}`}>
                          {q.status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="flex flex-wrap justify-end gap-1">
                          <button type="button" onClick={() => onOpenInbox(q.id)} title="Open Messages" className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] px-2 text-xs text-[var(--brand)] hover:border-[var(--brand)]">
                            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button type="button" onClick={() => openEdit(q)} title="Edit Quote" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2 text-xs hover:border-[var(--brand)]">
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          {q.status !== 'won' && (
                            <button type="button" onClick={() => handleStatus(q, 'won')} title="Mark Won" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2 text-xs text-[var(--success)] hover:border-[var(--success)]">
                              <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                          {q.status !== 'lost' && (
                            <button type="button" onClick={() => handleStatus(q, 'lost')} title="Mark Lost" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2 text-xs text-[var(--muted)] hover:border-[var(--foreground)]">
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                          {q.status !== 'open' && (
                            <button type="button" onClick={() => handleStatus(q, 'open')} title="Reopen Quote" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2 text-xs text-[var(--brand)] hover:border-[var(--brand)]">
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                          <button type="button" onClick={() => toggleHistory(q.id)} title="History Log" aria-expanded={isExpanded} className="inline-flex min-h-[34px] items-center gap-0.5 rounded-lg border border-[var(--border)] px-2 text-xs hover:border-[var(--brand)]">
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                          </button>
                          <button type="button" onClick={() => handleDelete(q)} title="Delete Quote" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2 text-xs text-[var(--muted)] hover:border-[var(--danger)] hover:text-[var(--danger)]">
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr key={`${q.id}-history`} className="bg-[var(--card-elevated)]/70">
                        <td colSpan={8} className="px-6 py-4">
                          <p className="text-xs font-semibold text-[var(--foreground)]">History for {q.name}</p>
                          {events.length === 0 ? (
                            <p className="mt-1 text-xs text-[var(--muted)]">No events yet.</p>
                          ) : (
                            <ul className="mt-2 space-y-1.5 border-l-2 border-[var(--brand)]/30 pl-4 text-xs">
                              {events.map((ev) => (
                                <li key={ev.id}>
                                  <span className="text-[var(--muted)]">{new Date(ev.createdAt).toLocaleString()}</span> ·{' '}
                                  <span className="font-medium">{ev.summary}</span>
                                  {ev.details && <span className="text-[var(--muted)]"> — {ev.details}</span>}
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table></div>
        )}
      </SpotlightCard>

      {/* Edit Quote Modal */}
      {editingQuote && (
        <div role="dialog" aria-modal="true" aria-label="Edit quote" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4">
          <form onSubmit={handleSaveEdit} aria-busy={savingQuote} className="my-auto w-full max-w-lg space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6">
            <h2 className="text-lg font-semibold">Edit Quote — {editingQuote.name}</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="quote-edit-name" className="mb-1 block text-xs font-medium text-[var(--muted)]">Customer Name</label>
                <input required id="quote-edit-name" disabled={savingQuote} value={editingQuote.name} onChange={(e) => setEditingQuote({ ...editingQuote, name: e.target.value })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-service" className="mb-1 block text-xs font-medium text-[var(--muted)]">Service</label>
                <input required id="quote-edit-service" disabled={savingQuote} value={editingQuote.service} onChange={(e) => setEditingQuote({ ...editingQuote, service: e.target.value })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-email" className="mb-1 block text-xs font-medium text-[var(--muted)]">Email</label>
                <input type="email" aria-label="Edit email" id="quote-edit-email" disabled={savingQuote} value={editingQuote.email ?? ''} onChange={(e) => setEditingQuote({ ...editingQuote, email: e.target.value || null, consent: false })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-phone" className="mb-1 block text-xs font-medium text-[var(--muted)]">Phone</label>
                <input id="quote-edit-phone" disabled={savingQuote} value={editingQuote.phone ?? ''} onChange={(e) => setEditingQuote({ ...editingQuote, phone: e.target.value || null, consent: false })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-quoteDate" className="mb-1 block text-xs font-medium text-[var(--muted)]">Quote Date</label>
                <input type="date" id="quote-edit-quoteDate" disabled={savingQuote} value={editingQuote.quoteDate} onChange={(e) => setEditingQuote({ ...editingQuote, quoteDate: e.target.value })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-value" className="mb-1 block text-xs font-medium text-[var(--muted)]">Value</label>
                <input type="number" min={0} id="quote-edit-value" disabled={savingQuote} value={editingQuote.value} onChange={(e) => setEditingQuote({ ...editingQuote, value: Number(e.target.value) })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              </div>
              <div>
                <label htmlFor="quote-edit-status" className="mb-1 block text-xs font-medium text-[var(--muted)]">Status</label>
                <select id="quote-edit-status" disabled={savingQuote} value={editingQuote.status} onChange={(e) => setEditingQuote({ ...editingQuote, status: e.target.value as QuoteStatus })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm">
                  <option value="open">Open</option>
                  <option value="replied">Replied</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                </select>
              </div>
              <div>
                <label htmlFor="quote-edit-preferredChannel" className="mb-1 block text-xs font-medium text-[var(--muted)]">Preferred Channel</label>
                <select id="quote-edit-preferredChannel" disabled={savingQuote} value={editingQuote.preferredChannel} onChange={(e) => setEditingQuote({ ...editingQuote, preferredChannel: e.target.value as ChannelPreference })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm">
                  <option value="auto">Auto</option>
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                </select>
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" disabled={savingQuote || !editingQuote.email || editingQuote.isSuppressed} checked={editingQuote.consent && Boolean(editingQuote.email)} onChange={(e) => setEditingQuote({ ...editingQuote, consent: e.target.checked })} className="h-4 w-4 accent-[var(--brand)]" />
              Customer consented to follow-up messages
            </label>
            <div>
              <label htmlFor="quote-edit-notes" className="mb-1 block text-xs font-medium text-[var(--muted)]">Notes</label>
              <textarea rows={2} id="quote-edit-notes" disabled={savingQuote} value={editingQuote.notes ?? ''} onChange={(e) => setEditingQuote({ ...editingQuote, notes: e.target.value })} className="w-full rounded-lg border border-[var(--field-border)] p-2.5 text-sm" />
            </div>
            {editError && <p role="alert" className="rounded-lg bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">{editError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={savingQuote} onClick={closeEdit} className="min-h-[40px] rounded-lg border border-[var(--border)] px-4 text-sm text-[var(--muted)]">Cancel</button>
              <button type="submit" disabled={savingQuote} className="min-h-[40px] rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white disabled:opacity-60">{savingQuote ? "Saving…" : "Save Changes"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
