import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Building2,
  CheckCircle2,
  Home,
  LayoutGrid,
  Inbox,
  MessageSquare,
  Plus,
  Search,
  Settings,
  X,
  Zap,
} from 'lucide-react';
import type {
  Business,
  DashboardMetrics,
  MonthlyReport,
  OutboxMessage,
  Quote,
  SuppressionItem,
} from '../shared/types';
import { api } from './lib/api';
import { APP_CONTENT, type NavTab } from './lib/content';
import { formatMoney } from './lib/format';
import { PilotPanel, PilotLogout } from './components/PilotAccess';
import { WorkflowBuilderView } from './components/WorkflowBuilderView';
import { ExternalConnectorsPanel } from './components/ExternalConnectorsPanel';
import { AutomationAgentChat } from './components/AutomationAgentChat';
import { DashboardView } from './components/DashboardView';
import { LeadInboxView } from './components/LeadInboxView';
import { QuotesView } from './components/QuotesView';
import { InboxView } from './components/InboxView';
import { AutoReplyView } from './components/AutoReplyView';
import { IntegrationsView } from './components/IntegrationsView';
import { OutboxView } from './components/OutboxView';
import { ReportView } from './components/ReportView';
import { SettingsView } from './components/SettingsView';
import { QuickPalette } from './components/QuickPalette';
import { SpotlightCard } from './components/SpotlightCard';

const NAV_META: Record<NavTab, { icon: typeof Home; short: string }> = {
  home: { icon: Home, short: 'Home' },
  leads: { icon: Inbox, short: 'Leads' },
  quotes: { icon: MessageSquare, short: 'Quotes' },
  autoreply: { icon: Bot, short: 'Replies' },
  integrations: { icon: Zap, short: 'Tools' },
  settings: { icon: Settings, short: 'Settings' },
};

function BrandMark() {
  return (
    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--brand)] text-white shadow-sm">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 7h14" />
        <path d="M5 12h10" />
        <path d="M5 17h7" />
        <path d="m16 15 2 2 4-4" />
      </svg>
    </span>
  );
}

export function App() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState<number | null>(null);
  const [showAllBusinesses, setShowAllBusinesses] = useState(false);
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof api.getOverview>> | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [quotesSubTab, setQuotesSubTab] = useState<'list' | 'inbox' | 'outbox'>('list');
  const [integrationsSubTab, setIntegrationsSubTab] = useState<'agent' | 'builder' | 'api'>('agent');
  const [settingsSubTab, setSettingsSubTab] = useState<'report' | 'settings'>('report');
  const [inboxQuoteId, setInboxQuoteId] = useState<number | null>(null);

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [suppressions, setSuppressions] = useState<SuppressionItem[]>([]);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newBizName, setNewBizName] = useState('');
  const [newBizServices, setNewBizServices] = useState('');
  const [newBizEmail, setNewBizEmail] = useState('');
  const [newBizTz, setNewBizTz] = useState('Europe/London');
  const [loadError, setLoadError] = useState('');

  const selectedBusiness = businesses.find((b) => b.id === selectedBusinessId) ?? null;

  const notify = useCallback((msg: string, tone: 'success' | 'error' = 'success') => {
    setToast({ msg, tone });
    setTimeout(() => setToast((curr) => (curr?.msg === msg ? null : curr)), 3800);
  }, []);

  const refreshGlobal = useCallback(async () => {
    const [, bizList, ov] = await Promise.all([api.getState(), api.getBusinesses(), api.getOverview()]);
    setBusinesses(bizList);
    setOverview(ov);
    setSelectedBusinessId((prev) => {
      if (prev && bizList.some((b) => b.id === prev)) return prev;
      return bizList[0]?.id ?? null;
    });
  }, []);

  const refreshBusinessData = useCallback(
    async (bizId: number, month?: string) => {
      const m = month ?? selectedMonth;
      const [dash, qs, ob, supp, rep, ov] = await Promise.all([
        api.getDashboard(bizId),
        api.getQuotes(bizId),
        api.getOutbox(bizId),
        api.getSuppressions(bizId),
        api.getReport(bizId, m),
        api.getOverview(),
      ]);
      setMetrics(dash);
      setQuotes(qs);
      setOutbox(ob);
      setSuppressions(supp);
      setReport(rep);
      setOverview(ov);
    },
    [selectedMonth]
  );

  useEffect(() => {
    refreshGlobal().catch((err) => setLoadError(err instanceof Error ? err.message : 'Unable to connect to local server.'));
  }, [refreshGlobal]);

  useEffect(() => {
    if (selectedBusinessId) {
      refreshBusinessData(selectedBusinessId).catch(() => {});
    } else {
      setMetrics(null);
      setQuotes([]);
      setOutbox([]);
      setSuppressions([]);
      setReport(null);
    }
  }, [selectedBusinessId, refreshBusinessData]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (selectedBusinessId) {
        api.getState().catch(() => {});
        refreshBusinessData(selectedBusinessId).catch(() => {});
      }
    }, 30_000);
    return () => clearInterval(id);
  }, [selectedBusinessId, refreshBusinessData]);

  const handleCreateBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBizName.trim()) return;
    const created = await api.createBusiness({
      name: newBizName.trim(),
      services: newBizServices.trim(),
      ownerEmail: newBizEmail.trim(),
      timeZone: newBizTz,
    });
    setShowCreateModal(false);
    setNewBizName('');
    setNewBizServices('');
    setNewBizEmail('');
    setShowAllBusinesses(false);
    await refreshGlobal();
    setSelectedBusinessId(created.id);
    notify(`Created "${created.name}".`);
  };

  const currentTabLabel = showAllBusinesses
    ? 'All Businesses'
    : APP_CONTENT.navItems.find((i) => i.id === activeTab)?.label ?? 'Home';

  return (
    <div className="relative min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <div aria-hidden="true" className="film-grain pointer-events-none fixed inset-0 z-50 opacity-[0.015]" />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-lg focus:border focus:border-[var(--brand)] focus:bg-[var(--card)] focus:px-4 focus:py-2 focus:text-sm">
        {APP_CONTENT.skipLink}
      </a>

      {/* Compact Sticky Mobile Top Bar (< lg) — keeps viewport open and airy */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/95 px-3 backdrop-blur lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <BrandMark />
          {businesses.length > 0 ? (
            <select
              aria-label="Select business"
              value={showAllBusinesses ? 'all' : String(selectedBusinessId ?? '')}
              onChange={(e) => {
                if (e.target.value === 'all') {
                  setShowAllBusinesses(true);
                } else {
                  setShowAllBusinesses(false);
                  setSelectedBusinessId(Number(e.target.value));
                }
              }}
              className="!h-9 max-w-[165px] rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] px-2.5 text-sm font-medium"
            >
              {businesses.length > 1 && <option value="all">All Businesses</option>}
              {businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-display text-base font-bold">{APP_CONTENT.brandName}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Quick search"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--muted)]"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            aria-label="Add business"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--brand)] text-white"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="flex min-h-screen">
        {/* Desktop Sticky Sidebar (>= lg) */}
        <aside className="workspace-sidebar hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border)] lg:bg-[var(--surface)]">
          <div className="flex items-center gap-3 px-5 py-5">
            <BrandMark />
            <div className="min-w-0">
              <span className="font-display text-base font-bold leading-none text-[var(--foreground)]">
                {APP_CONTENT.brandName}
              </span>
              <p className="mt-0.5 text-xs text-[var(--muted)]">Quote Follow-Ups</p>
            </div>
          </div>

          <div className="px-4 pb-3">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-9 w-full items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] px-3 text-xs text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--foreground)]"
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                Quick search...
              </span>
              <kbd className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-medium">
                ⌘K
              </kbd>
            </button>
          </div>

          {/* Business Switcher */}
          <div className="border-y border-[var(--border)] px-4 py-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                Businesses
              </span>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-medium text-[var(--brand)] hover:bg-[var(--brand-soft)]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add
              </button>
            </div>
            <div className="space-y-1">
              {businesses.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowAllBusinesses(true)}
                  className={`flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium ${
                    showAllBusinesses
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'text-[var(--muted)] hover:bg-[var(--card-elevated)]'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                  All Businesses ({businesses.length})
                </button>
              )}
              {businesses.map((biz) => {
                const active = !showAllBusinesses && biz.id === selectedBusinessId;
                return (
                  <button
                    key={biz.id}
                    type="button"
                    onClick={() => {
                      setShowAllBusinesses(false);
                      setSelectedBusinessId(biz.id);
                    }}
                    className={`flex h-9 w-full items-center justify-between rounded-lg px-2.5 text-left text-sm ${
                      active
                        ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                        : 'text-[var(--foreground)] hover:bg-[var(--card-elevated)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{biz.name}</span>
                    </span>
                    {biz.isPaused && (
                      <span className="ml-1.5 rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                        Paused
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="Main navigation" className="flex-1 space-y-1 p-3">
            {APP_CONTENT.navItems.map((item) => {
              const Icon = NAV_META[item.id].icon;
              const active = !showAllBusinesses && activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setShowAllBusinesses(false);
                    setActiveTab(item.id);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`workspace-nav-item flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium ${
                    active
                      ? 'bg-[var(--brand)] text-white shadow-sm'
                      : 'text-[var(--muted)] hover:bg-[var(--card-elevated)] hover:text-[var(--foreground)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <footer className="border-t border-[var(--border)] px-5 py-3.5 text-[11px] leading-relaxed text-[var(--muted)]">
            {APP_CONTENT.footerNote}
          </footer>
        </aside>

        {/* Main Scrolling Content */}
        <div className="flex min-w-0 flex-1 flex-col pb-20 lg:pb-0">
          <header className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-5 py-3 lg:px-8">
            <span className="text-sm font-medium text-[var(--muted)]">{selectedBusiness ? selectedBusiness.name + ' / ' + currentTabLabel : currentTabLabel}</span>
            <PilotLogout />
          </header>

          <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 p-4 focus:outline-none lg:px-8 lg:py-7">
            {loadError && (
              <div role="alert" className="mb-5 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">
                {loadError}
              </div>
            )}

            {showAllBusinesses && overview ? (
              <div className="reveal-panel space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-2xl font-semibold">All Businesses</h1>
                    <p className="mt-1 text-sm text-[var(--muted)]">Combined totals across {overview.totals.businesses} workspaces.</p>
                  </div>
                  <button type="button" onClick={() => setShowCreateModal(true)} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-sm font-medium text-white shadow-sm hover:bg-[var(--brand-hover)]">
                    <Plus className="h-4 w-4" aria-hidden="true" /> Add Business
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <SpotlightCard className="p-5"><p className="text-xs font-medium text-[var(--muted)]">Due Today</p><p className="mt-1.5 font-display text-2xl font-semibold text-[var(--brand)]">{overview.totals.dueToday}</p></SpotlightCard>
                  <SpotlightCard className="p-5"><p className="text-xs font-medium text-[var(--muted)]">Open Quotes</p><p className="mt-1.5 font-display text-2xl font-semibold">{overview.totals.openQuotes}</p></SpotlightCard>
                  <SpotlightCard className="p-5"><p className="text-xs font-medium text-[var(--muted)]">Open Alerts</p><p className="mt-1.5 font-display text-2xl font-semibold">{overview.totals.openAlerts}</p></SpotlightCard>
                  <SpotlightCard className="p-5"><p className="text-xs font-medium text-[var(--muted)]">Total Won</p><p className="mt-1.5 font-display text-2xl font-semibold text-[var(--brand)]">{formatMoney(overview.totals.wonValue)}</p></SpotlightCard>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {overview.businesses.map((b) => (
                    <SpotlightCard key={b.id} className="p-5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h2 className="text-base font-semibold">{b.name}</h2>
                          <p className="text-xs text-[var(--muted)]">{b.timeZone}</p>
                        </div>
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${b.isPaused ? 'bg-[var(--warning-soft)] text-[var(--warning)]' : 'bg-[var(--success-soft)] text-[var(--success)]'}`}>
                          {b.isPaused ? 'Paused' : 'Active'}
                        </span>
                      </div>
                      <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
                        <div className="rounded-lg bg-[var(--card-elevated)] p-2.5"><p className="text-[var(--muted)]">Due</p><p className="mt-0.5 text-base font-semibold">{b.dueToday}</p></div>
                        <div className="rounded-lg bg-[var(--card-elevated)] p-2.5"><p className="text-[var(--muted)]">Alerts</p><p className="mt-0.5 text-base font-semibold">{b.openAlerts}</p></div>
                        <div className="rounded-lg bg-[var(--card-elevated)] p-2.5"><p className="text-[var(--muted)]">Won</p><p className="mt-0.5 text-base font-semibold text-[var(--brand)]">{formatMoney(b.wonValue, b.timeZone)}</p></div>
                      </div>
                      <button type="button" onClick={() => { setSelectedBusinessId(b.id); setShowAllBusinesses(false); }} className="mt-4 h-10 w-full rounded-lg border border-[var(--border)] text-sm font-medium hover:border-[var(--brand)] hover:text-[var(--brand)]">
                        Open {b.name}
                      </button>
                    </SpotlightCard>
                  ))}
                </div>
              </div>
            ) : !selectedBusiness ? (
              <div className="saas-card mx-auto mt-10 max-w-md p-8 text-center">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
                  <Building2 className="h-6 w-6" aria-hidden="true" />
                </div>
                <h1 className="text-xl font-semibold">{APP_CONTENT.emptyState.title}</h1>
                <p className="mt-2 text-sm text-[var(--muted)]">{APP_CONTENT.emptyState.description}</p>
                <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
                  <button type="button" onClick={() => setShowCreateModal(true)} className="h-10 rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white shadow-sm hover:bg-[var(--brand-hover)]">
                    {APP_CONTENT.emptyState.createButton}
                  </button>

                </div>
              </div>
            ) : (
              <>
                {activeTab === 'home' && metrics && (
                  <DashboardView
                    business={selectedBusiness}
                    metrics={metrics}
                    onResolveAlert={async (alertId) => {
                      await api.resolveAlert(selectedBusiness.id, alertId);
                      await refreshBusinessData(selectedBusiness.id);
                    }}
                    onNavigateLeads={() => setActiveTab('leads')}
                    onNavigateQuotes={() => { setQuotesSubTab('list'); setActiveTab('quotes'); }}
                    onNavigateInbox={() => { setQuotesSubTab('inbox'); setActiveTab('quotes'); }}
                    onNavigateIntegrations={() => setActiveTab('integrations')}
                    onTogglePause={async () => {
                      await api.togglePause(selectedBusiness.id, !selectedBusiness.isPaused);
                      await refreshGlobal();
                      await refreshBusinessData(selectedBusiness.id);
                      notify(selectedBusiness.isPaused ? 'Business resumed.' : 'Business paused.');
                    }}
                    onRunNow={async () => {
                      const res = await api.runScheduler(selectedBusiness.id);
                      await refreshBusinessData(selectedBusiness.id);
                      notify(`Checked follow-ups: ${res.result.sent} sent, ${res.result.blocked} blocked.`);
                    }}
                  />
                )}

                {activeTab === 'leads' && <LeadInboxView key={selectedBusiness.id} businessId={selectedBusiness.id} onRefresh={() => refreshBusinessData(selectedBusiness.id)} />}
                {activeTab === 'quotes' && (
                  <div className="space-y-5">
                    <div className="no-scrollbar flex w-fit max-w-full overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-1 shadow-xs">
                      {[
                        { id: 'list', label: 'Quotes' },
                        { id: 'inbox', label: 'Inbox' },
                        { id: 'outbox', label: 'Outbox' },
                      ].map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => setQuotesSubTab(sub.id as typeof quotesSubTab)}
                          className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-4 text-sm font-medium ${
                            quotesSubTab === sub.id
                              ? 'bg-[var(--brand)] text-white shadow-xs'
                              : 'text-[var(--muted)] hover:text-[var(--foreground)]'
                          }`}
                        >
                          {sub.label}
                        </button>
                      ))}
                    </div>

                    {quotesSubTab === 'list' && (
                      <QuotesView
                        business={selectedBusiness}
                        quotes={quotes}
                        onRefresh={() => refreshBusinessData(selectedBusiness.id)}
                        onOpenInbox={(qId) => { setInboxQuoteId(qId); setQuotesSubTab('inbox'); }}
                        onNotify={notify}
                      />
                    )}
                    {quotesSubTab === 'inbox' && (
                      <InboxView
                        business={selectedBusiness}
                        quotes={quotes}
                        initialQuoteId={inboxQuoteId}
                        onRefresh={() => refreshBusinessData(selectedBusiness.id)}
                        onGoToQuotes={() => setQuotesSubTab('list')}
                      />
                    )}
                    {quotesSubTab === 'outbox' && (
                      <OutboxView
                        businessId={selectedBusiness.id}
                        messages={outbox}
                        suppressions={suppressions}
                        onRefresh={() => refreshBusinessData(selectedBusiness.id)}
                        onNotify={notify}
                      />
                    )}
                  </div>
                )}

                {activeTab === 'autoreply' && <PilotPanel businessId={selectedBusiness.id} section="approvals" />}
                {activeTab === 'integrations' && (
                  <div className="space-y-5">
                    <div className="no-scrollbar flex w-fit max-w-full overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-1 shadow-xs">
                      {[
                        { id: 'agent', label: 'Agent Chat' },
                        { id: 'builder', label: 'Visual Workflows' },
                        { id: 'api', label: 'API & Webhooks' },
                      ].map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => setIntegrationsSubTab(sub.id as typeof integrationsSubTab)}
                          className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-4 text-sm font-medium ${
                            integrationsSubTab === sub.id
                              ? 'bg-[var(--brand)] text-white shadow-xs'
                              : 'text-[var(--muted)] hover:text-[var(--foreground)]'
                          }`}
                        >
                          {sub.label}
                        </button>
                      ))}
                    </div>
                    {integrationsSubTab === 'agent' && (
                      <>
                        <ExternalConnectorsPanel key={`conn-${selectedBusiness.id}`} businessId={selectedBusiness.id} />
                        <AutomationAgentChat
                          key={`agent-${selectedBusiness.id}`}
                          businessId={selectedBusiness.id}
                          onOpenBuilder={() => setIntegrationsSubTab('builder')}
                        />
                      </>
                    )}
                    {integrationsSubTab === 'builder' && (
                      <>
                        <ExternalConnectorsPanel key={`conn-b-${selectedBusiness.id}`} businessId={selectedBusiness.id} />
                        <WorkflowBuilderView key={selectedBusiness.id} businessId={selectedBusiness.id} />
                      </>
                    )}
                    {integrationsSubTab === 'api' && <PilotPanel businessId={selectedBusiness.id} section="integrations" />}
                  </div>
                )}

                {activeTab === 'settings' && (
                  <div className="space-y-5">
                    <div className="no-scrollbar flex w-fit max-w-full overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-1 shadow-xs">
                      {[
                        { id: 'report', label: 'Monthly Report' },
                        { id: 'settings', label: 'Settings & Templates' },
                      ].map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => setSettingsSubTab(sub.id as typeof settingsSubTab)}
                          className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-4 text-sm font-medium ${
                            settingsSubTab === sub.id
                              ? 'bg-[var(--brand)] text-white shadow-xs'
                              : 'text-[var(--muted)] hover:text-[var(--foreground)]'
                          }`}
                        >
                          {sub.label}
                        </button>
                      ))}
                    </div>

                    {settingsSubTab === 'report' && report && (
                      <ReportView
                        business={selectedBusiness}
                        report={report}
                        selectedMonth={selectedMonth}
                        onMonthChange={async (month) => {
                          setSelectedMonth(month);
                          const rep = await api.getReport(selectedBusiness.id, month);
                          setReport(rep);
                        }}
                      />
                    )}
                    {settingsSubTab === 'settings' && <PilotPanel businessId={selectedBusiness.id} section="settings" />}
                    {settingsSubTab === 'settings' && (
                      <SettingsView
                        business={selectedBusiness}
                        onSaved={async () => {
                          await refreshGlobal();
                          await refreshBusinessData(selectedBusiness.id);
                        }}
                        onDeleted={async () => {
                          await refreshGlobal();
                          setActiveTab('home');
                        }}
                        onNotify={notify}
                      />
                    )}
                  </div>
                )}
              </>
            )}
          </main>
        </div>
      </div>

      {/* Fixed Mobile Bottom Navigation Bar (< lg) — zero horizontal scrollbar! */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid h-16 grid-cols-6 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur lg:hidden"
      >
        {APP_CONTENT.navItems.map((item) => {
          const Icon = NAV_META[item.id].icon;
          const active = !showAllBusinesses && activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setShowAllBusinesses(false);
                setActiveTab(item.id);
              }}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium ${
                active ? 'text-[var(--brand)]' : 'text-[var(--muted)]'
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span className="truncate">{NAV_META[item.id].short}</span>
            </button>
          );
        })}
      </nav>

      <QuickPalette
        open={paletteOpen}
        businesses={businesses}
        quotes={quotes}
        onClose={() => setPaletteOpen(false)}
        onJumpTab={(t) => { setShowAllBusinesses(false); setActiveTab(t); }}
        onSelectBusiness={(id) => { setShowAllBusinesses(false); setSelectedBusinessId(id); }}
        onOpenQuoteThread={(qId) => { setShowAllBusinesses(false); setInboxQuoteId(qId); setQuotesSubTab('inbox'); setActiveTab('quotes'); }}
        onRunNow={async () => {
          const res = await api.runScheduler(selectedBusinessId ?? undefined);
          if (selectedBusinessId) await refreshBusinessData(selectedBusinessId);
          notify(`Follow-ups checked: ${res.result.sent} sent.`);
        }}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed right-4 bottom-20 z-[80] flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg lg:bottom-5 ${
            toast.tone === 'error'
              ? 'border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger)]'
              : 'border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]'
          }`}
        >
          <CheckCircle2 className={`h-4 w-4 shrink-0 ${toast.tone === 'error' ? 'text-[var(--danger)]' : 'text-[var(--success)]'}`} aria-hidden="true" />
          <span>{toast.msg}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification" className="ml-1 text-[var(--muted)] hover:text-[var(--foreground)]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {showCreateModal && (
        <div role="dialog" aria-modal="true" aria-label="Add business" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]">
          <form onSubmit={handleCreateBusiness} className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-xl">
            <div>
              <h2 className="text-lg font-semibold">Add a Business</h2>
              <p className="mt-1 text-sm text-[var(--muted)]">Each business keeps its own quotes, rules, and integrations.</p>
            </div>
            <div>
              <label htmlFor="new-biz-name" className="mb-1 block text-xs font-medium text-[var(--muted)]">Business Name *</label>
              <input id="new-biz-name" required value={newBizName} onChange={(e) => setNewBizName(e.target.value)} className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </div>
            <div>
              <label htmlFor="new-biz-services" className="mb-1 block text-xs font-medium text-[var(--muted)]">Services</label>
              <input id="new-biz-services" value={newBizServices} onChange={(e) => setNewBizServices(e.target.value)} placeholder="Painting, waterproofing, repairs" className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </div>
            <div>
              <label htmlFor="new-biz-email" className="mb-1 block text-xs font-medium text-[var(--muted)]">Owner Email</label>
              <input id="new-biz-email" type="email" value={newBizEmail} onChange={(e) => setNewBizEmail(e.target.value)} className="h-10 w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </div>
            <div>
              <label htmlFor="new-biz-tz" className="mb-1 block text-xs font-medium text-[var(--muted)]">Time Zone</label>
              <select id="new-biz-tz" value={newBizTz} onChange={(e) => setNewBizTz(e.target.value)} className="w-full rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {APP_CONTENT.timeZones.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreateModal(false)} className="h-10 rounded-lg border border-[var(--border)] px-4 text-sm text-[var(--muted)]">Cancel</button>
              <button type="submit" className="h-10 rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white shadow-sm hover:bg-[var(--brand-hover)]">Create</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
