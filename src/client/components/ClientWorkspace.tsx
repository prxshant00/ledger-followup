import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  BarChart3,
  CalendarClock,
  Check,
  ChevronDown,
  FileText,
  Inbox,
  Plus,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import type { ConversationMessage, MonthlyReport, Quote } from '../../shared/types';
import { api } from '../lib/api';
import { currencyForTimeZone } from '../lib/format';
import { LeadInboxView } from './LeadInboxView';
import { PilotRecordReply } from './PilotRecordReply';
import {QuoteReviewPlanPanel} from './QuoteReviewPlanPanel';
import { ReportView } from './ReportView';
import { RecoveryDeskPanel } from './RecoveryDeskPanel';

export type Client = {
  id: number;
  businessId: number;
  businessName: string;
  timeZone: string;
  email: string;
  live: boolean;
  paused: boolean;
  sample?:boolean;
};
const tabs = [
  ['recovery', 'Recovery desk', BarChart3],
  ['leads', 'Enquiries', Inbox],
  ['quotes', 'Quotes', FileText],
  ['drafts', 'Follow-ups', CalendarClock],
  ['reports', 'Reports', BarChart3],
  ['account', 'Account', UserRound],
] as const;
type Tab = (typeof tabs)[number][0];
type Draft = {
  id: number;
  state: string;
  quoteId: number;
  payload: { to: string; subject: string; body: string };
};

async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Unable to load your data.');
  return data;
}
function useResource<T>(load: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    setData(null);
    load()
      .then((result) => {
        if (current) setData(result);
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [key, revision]);
  function refresh() {
    setRevision((n) => n + 1);
  }
  const status = error ? (
    <div role="alert" className="lead-error">
      {error}
      <button className="underline" onClick={refresh}>
        Try again
      </button>
    </div>
  ) : data === null ? (
    <p role="status">Loading…</p>
  ) : null;
  return { data, status, refresh };
}
function Messages({ businessId, quoteId }: { businessId: number; quoteId: number }) {
  const { data, status } = useResource<ConversationMessage[]>(
    () => api.getQuoteMessages(businessId, quoteId),
    businessId + '/' + quoteId
  );
  return (
    <div className="grid gap-3 px-5 pb-5">
      {status}
      {data?.map((message) => (
        <div key={message.id} className="client-message">
          <strong>
            {message.direction === 'inbound_reply' ? 'Customer' : 'Business'} ·{' '}
            {new Date(message.createdAt).toLocaleString()}
          </strong>
          <p className="whitespace-pre-wrap">{message.body}</p>
        </div>
      ))}
      {data?.length === 0 && <p className="lead-help">No messages recorded yet.</p>}
    </div>
  );
}
function QuoteRegister({client,initialQuoteId}:{client:Client;initialQuoteId?:number|null}) {
  const b = client.businessId;
  const { data, status, refresh } = useResource(() => api.getQuotes(b), String(b));
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<number | null>(initialQuoteId??null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const money = new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: currencyForTimeZone(client.timeZone),
  });
  const visible = data?.filter(
    (q) =>
      (filter === 'all' || q.status === filter) &&
      [q.name, q.service, q.email, q.phone].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  );
  async function mark(q: Quote, outcome: 'won' | 'lost') {
    if (
      !window.confirm('Mark the quote for ' + q.name + ' as ' + outcome + '? Further follow-ups will stop.')
    )
      return;
    setBusy(true);
    setFeedback('');
    try {
      await api.updateQuoteStatus(b, q.id, outcome);
      setFeedback(q.name + ' marked ' + outcome + '.');
      setSelected(null);
      refresh();
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : 'Could not update quote.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="lead-workspace">
      <div className="lead-heading">
        <div>
          <div className="lead-kicker">Sales pipeline</div>
          <h1>Quotes</h1>
          <p>Move an enquiry to Quoted to add it here.</p>
        </div>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      <section className="lead-list">
        <div className="lead-list-head">
          <h2>Quote register</h2>
          <span className="lead-count">
            {visible?.length ?? 0} {visible?.length === 1 ? 'result' : 'results'}
          </span>
        </div>
        <div className="lead-tools">
          <label className="lead-search">
            <Search size={17} />
            <input
              aria-label="Search quotes"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer or service"
            />
          </label>
          <select
            aria-label="Quote status"
            className="lead-field"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="replied">Replied</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
          </select>
        </div>
        {status}
        {visible?.length === 0 && (
          <p className="lead-empty">{data?.length ? 'No quotes match your filters.' : 'No quotes yet.'}</p>
        )}
        {visible?.map((q) => (
          <article className="client-quote" key={q.id}>
            <button
              className="client-quote-row"
              aria-expanded={selected === q.id}
              onClick={() => setSelected(selected === q.id ? null : q.id)}
            >
              <span className="lead-person">
                <strong>{q.name}</strong>
                <small>
                  {q.service} · {q.quoteDate}
                </small>
              </span>
              <strong>{money.format(q.value)}</strong>
              <span className={'lead-badge capitalize lead-badge-' + q.status}>{q.status}</span>
              <ChevronDown size={17} />
            </button>
            {selected === q.id && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 p-5 pt-0">
                  <div>
                    <p>{[q.email, q.phone].filter(Boolean).join(' · ')}</p>
                    <p className="lead-help">
                      {q.isSuppressed
                        ? 'Opted out or suppressed'
                        : q.consent
                          ? 'Email permission recorded'
                          : 'No email permission'}
                    </p>
                  </div>
                  <div className="lead-action-row">
                    {q.status !== 'won' && (
                      <button className="lead-primary" disabled={busy} onClick={() => void mark(q, 'won')}>
                        <Check size={15} />
                        Mark won
                      </button>
                    )}
                    {q.status !== 'lost' && (
                      <button className="lead-secondary" disabled={busy} onClick={() => void mark(q, 'lost')}>
                        <X size={15} />
                        Mark lost
                      </button>
                    )}
                  </div>
                </div>
                {["open","replied"].includes(q.status)&&<QuoteReviewPlanPanel key={q.id+"-"+q.updatedAt+"-"+q.lastReplyAt} businessId={b} quoteId={q.id}/>}
                <Messages businessId={b} quoteId={q.id} />
                <PilotRecordReply
                  businessId={b}
                  quoteId={q.id}
                  onRefresh={async () => {
                    setFeedback('Customer response saved.');
                    refresh();
                  }}
                />
              </>
            )}
          </article>
        ))}
      </section>
    </div>
  );
}
function DraftList({ client }: { client: Client }) {
  const { data, status, refresh } = useResource(
    () => read<Draft[]>('/api/pilot/businesses/' + client.businessId + '/approvals'),
    String(client.businessId)
  );
  const pending=data?.filter(d=>d.state==='awaiting_approval')??[];
  const previews=data?.filter(d=>d.state==='simulated')??[];
  const messageCard=(d:Draft)=><article className="saas-card grid gap-3 p-6 [overflow-wrap:anywhere]" key={d.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{d.payload.to}</span>
            <span className="lead-badge">{d.state==='simulated'?'Test preview':'Awaiting approval'}</span>
          </div>
          <h2 className="text-xl font-semibold">{d.payload.subject}</h2>
          <p className="whitespace-pre-wrap">{d.payload.body}</p>
        </article>;
  return (
    <div className="lead-workspace">
      <div className="lead-heading">
        <div>
          <div className="lead-kicker">Review queue</div>
          <h1>Follow-ups</h1>
          <p>Your administrator reviews and approves customer emails. Test previews stay unsent.</p>
        </div>
        <button className="lead-secondary" onClick={refresh}>
          Refresh
        </button>
      </div>
      {status}
      {data && pending.length === 0 && (
        <section className="saas-card lead-empty">
          <CalendarClock />
          <h3>No drafts awaiting approval</h3>
          <p>Your administrator will review new consented email drafts when ready.</p>
        </section>
      )}
      {data&&pending.length>0&&<p role="status">{pending.length} awaiting administrator approval</p>}
      {pending.map(messageCard)}
      {previews.length>0&&<details className="saas-card p-4">
        <summary className="cursor-pointer font-semibold">Test previews · {previews.length} (not sent)</summary>
        <div className="mt-3 grid gap-3">{previews.map(messageCard)}</div>
      </details>}
    </div>
  );
}
function Reports({ client }: { client: Client }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const { data, status } = useResource<MonthlyReport>(
    () => api.getReport(client.businessId, month),
    client.businessId + '/' + month
  );
  return (
    <>
      {status}
      {data && (
        <ReportView
          business={{ id: client.businessId, name: client.businessName, timeZone: client.timeZone }}
          report={data}
          showRecoveryReport
          selectedMonth={month}
          onMonthChange={(m) => {
            if (m) setMonth(m);
          }}
        />
      )}
    </>
  );
}
function Account({ client }: { client: Client }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function change(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    if (values.get('password') !== values.get('confirm')) return setNotice('New passwords do not match.');
    setBusy(true);
    setNotice('');
    try {
      await read('/api/client/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: values.get('password'), currentPassword: values.get('current') }),
      });
      setNotice('Password changed. Your other devices have been signed out.');
      form.reset();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="member-panel saas-card max-w-xl">
      <div className="lead-kicker">{client.businessName}</div>
      <h1>Account</h1>
      <p>{client.email}</p>
      <form onSubmit={change} className="grid gap-4">
        <label>
          Current password
          <input
            name="current"
            className="lead-field"
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        <label>
          New password
          <input
            name="password"
            className="lead-field"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            required
          />
          <small>Use at least 12 characters.</small>
        </label>
        <label>
          Confirm new password
          <input
            name="confirm"
            className="lead-field"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            required
          />
        </label>
        {notice && <p role="status">{notice}</p>}
        <button className="lead-primary" disabled={busy}>
          Change password
        </button>
      </form>
    </section>
  );
}
export function ClientWorkspace({
  client,
  logout,
  brand,
}: {
  client: Client;
  logout: ReactNode;
  brand: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>('recovery');
  const [createLead,setCreateLead]=useState(false);
  const [focusLead,setFocusLead]=useState<number|null>(null);
  const [focusQuote,setFocusQuote]=useState<number|null>(null);
  return (
    <div className="client-shell">
      <a href="#client-main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-lg focus:border focus:border-[var(--brand)] focus:bg-[var(--card)] focus:px-4 focus:py-2 focus:text-sm">Skip to main content</a>
      <header>
        <div className="client-wrap">
          <div className="client-top">
            {brand}
            <strong>{client.businessName}</strong>
            <span className="lead-badge">
              {client.sample?'Demo · test only':client.paused ? 'Paused' : client.live ? 'Live · approval required' : 'Test mode'}
            </span>
            {logout}
          </div>
          <nav aria-label="Workspace">
            {tabs.map(([key, title, Icon]) => (
              <button
                type="button"
                key={key}
                aria-current={tab === key ? 'page' : undefined}
                onClick={() => {setCreateLead(false);setFocusLead(null);setFocusQuote(null);setTab(key);}}
              >
                <Icon size={17} aria-hidden="true" />
                {title}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <main id="client-main" tabIndex={-1} className="client-wrap reveal-panel" key={tab}>
        {tab==='recovery'&&<>
          <div className="lead-heading mb-4">
            <div><h1>Today's work</h1><p>Review what needs attention or record a new enquiry.</p></div>
            <button type="button" className="lead-primary" onClick={()=>{setFocusLead(null);setCreateLead(true);setTab('leads');}}><Plus size={17} aria-hidden="true"/>Add enquiry</button>
          </div>
          <RecoveryDeskPanel key={client.businessId} businessId={client.businessId} canManage={false} onAddEnquiry={()=>setTab('leads')} onImportQuotes={()=>setTab('quotes')} onReviewApprovals={()=>setTab('drafts')} onReview={item=>{if(item.kind==='enquiry'){setCreateLead(false);setFocusLead(item.id);setTab('leads');}else{setFocusQuote(item.id);setTab('quotes');}}}/></>}
        {tab === 'leads' && (
          <LeadInboxView businessId={client.businessId} clientMode timeZone={client.timeZone} initialLeadId={focusLead} initialCreate={createLead} onFocusHandled={()=>setFocusLead(null)} onCreateHandled={()=>setCreateLead(false)}/>
        )}
        {tab === 'quotes' && <QuoteRegister client={client} initialQuoteId={focusQuote}/>}
        {tab === 'drafts' && <DraftList client={client} />}
        {tab === 'reports' && <Reports client={client} />}
        {tab === 'account' && <Account client={client} />}
      </main>
    </div>
  );
}
