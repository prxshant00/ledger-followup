import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, MessageSquare, PauseCircle, Play, Plus, Send, TrendingUp, Upload, Zap } from 'lucide-react';
import type { Business, DashboardMetrics } from '../../shared/types';
import { SpotlightCard } from './SpotlightCard';
import { RecoveryDeskPanel } from './RecoveryDeskPanel';
import type { RecoveryItem } from '../../shared/recovery-desk';
import {formatMoney} from '../lib/format';

interface DashboardViewProps {
  business: Business;
  metrics: DashboardMetrics;
  onResolveAlert: (alertId: number) => Promise<void>;
  onNavigateLeads: () => void;
  onAddEnquiry: () => void;
  onNavigateQuotes: () => void;
  onNavigateInbox: () => void;
  onNavigateIntegrations: () => void;
  onTogglePause: () => Promise<void>;
  onRunNow: () => Promise<void>;
  onReviewRecovery: (item: Pick<RecoveryItem,'id'|'kind'>) => void;
  onReviewApprovals: () => void;
}

export function DashboardView({
  business,
  metrics,
  onResolveAlert,
  onNavigateLeads,
  onAddEnquiry,
  onNavigateQuotes,
  onNavigateInbox,
  onNavigateIntegrations,
  onTogglePause,
  onRunNow,
  onReviewRecovery,
  onReviewApprovals,
}: DashboardViewProps) {
  const [pilotMode,setPilotMode]=useState<string>('Loading…');
  useEffect(()=>{
    let cancelled=false;
    setPilotMode('Loading…');
    fetch('/api/pilot/businesses/'+business.id).then(r=>{if(!r.ok)throw Error();return r.json();})
      .then(s=>{if(!cancelled)setPilotMode(s.live?'Live · approval required':'Test mode');})
      .catch(()=>{if(!cancelled)setPilotMode('Unavailable');});
    return ()=>{cancelled=true;};
  },[business.id]);
  const unresolvedAlerts = metrics.alerts.filter((a) => !a.isResolved);

  const stats = [
    { label: 'Due / pending', value: metrics.dueToday, detail: `${metrics.openQuotesCount} open quotes`, icon: Clock3, tone: 'due' },
    { label: 'Message records', value: metrics.sentTotal + metrics.autoRepliesTotal, detail: 'Includes test-mode history', icon: Send, tone: 'sent' },
    { label: 'Needs attention', value: unresolvedAlerts.length, detail: `${metrics.failedTotal} failed · ${metrics.repliesNeedingAction} replies`, icon: AlertTriangle, tone: 'attention' },
    { label: 'Recorded won quote value', value: formatMoney(metrics.wonValue,business.timeZone), detail: `${metrics.wonCount} marked won · not cash collected`, icon: TrendingUp, tone: 'won' },
  ];

  return (
    <div className="reveal-panel space-y-6">
      <div className="dashboard-hero">
        <div className="relative">
          <div className="hero-eyebrow"><span /> {business.isSample?'Fictional demo workspace':'Business overview'}</div>
          <h1>{business.name}</h1>
          <button type="button" className="lead-dashboard-link" onClick={onAddEnquiry}>Add enquiry <span aria-hidden="true">→</span></button>
          <p className="hero-status">
            {business.isPaused ? (
              <span className="font-medium text-[var(--warning)]">Paused — no reminders will send</span>
            ) : metrics.inSendingHours ? (
              <span className="font-medium text-[var(--success)]">Inside sending hours</span>
            ) : (
              <span>Outside sending hours ({business.sendingHoursStart}–{business.sendingHoursEnd})</span>
            )}{' '}
            · {business.timeZone} ({metrics.currentLocalTime})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onRunNow} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[var(--brand)] px-4 text-sm font-medium text-white hover:bg-[var(--brand-hover)]">
            <Play className="h-4 w-4" aria-hidden="true" /> Check Follow-Ups
          </button>
          <button type="button" onClick={onNavigateQuotes} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 text-sm font-medium hover:border-[var(--brand)]">
            <Plus className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" /> Add / Import Quotes
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 text-sm font-medium ${
              business.isPaused
                ? 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--foreground)]'
            }`}
          >
            <PauseCircle className="h-4 w-4" aria-hidden="true" />
            {business.isPaused ? 'Resume' : 'Pause'}
          </button>
        </div>
      </div>

      <RecoveryDeskPanel key={business.id} businessId={business.id} onReview={onReviewRecovery} onReviewApprovals={onReviewApprovals} onAddEnquiry={onNavigateLeads} onImportQuotes={onNavigateQuotes}/>

      <details className="saas-card p-4 sm:p-5">
        <summary className="text-sm font-semibold cursor-pointer">Operational details · {unresolvedAlerts.length} outstanding alerts</summary>
        <p className="mt-2 mb-4 text-xs text-[var(--muted)]">Automation status, workspace totals and system alerts. The Recovery Desk above is your daily action queue.</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <SpotlightCard key={s.label} className="metric-card">
            <div className="metric-card-top"><span className={`metric-icon metric-${s.tone}`}><s.icon size={19} aria-hidden="true" /></span><span className="metric-caption">Workspace</span></div>
            <p className="metric-number">{s.value}</p>
            <p className="metric-label">{s.label}</p>
            <p className="metric-detail">{s.detail}</p>
          </SpotlightCard>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <SpotlightCard className="p-6 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-4">
            <h2 className="text-lg font-semibold">Needs Your Attention ({unresolvedAlerts.length})</h2>
            <button type="button" onClick={onNavigateInbox} className="text-sm font-medium text-[var(--brand)] hover:underline">
              Open Inbox
            </button>
          </div>
          {unresolvedAlerts.length === 0 ? (
            <div className="flex items-center gap-3 py-8 text-sm text-[var(--muted)]">
              <CheckCircle2 className="h-5 w-5 text-[var(--success)]" aria-hidden="true" />
              Everything looks good. No outstanding alerts are waiting on you.
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {unresolvedAlerts.slice(0, 6).map((alert) => (
                <li key={alert.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
                  <div className="flex items-start gap-3">
                    <span className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${alert.type === 'send_failed' || alert.type === 'escalation' ? 'bg-[var(--danger-soft)] text-[var(--danger)]' : 'bg-[var(--brand-soft)] text-[var(--brand)]'}`}>
                      {alert.type === 'send_failed' || alert.type === 'escalation' ? <AlertTriangle className="h-4 w-4" aria-hidden="true" /> : <MessageSquare className="h-4 w-4" aria-hidden="true" />}
                    </span>
                    <div>
                      <p className="text-sm font-semibold">{alert.title}</p>
                      <p className="mt-0.5 text-sm text-[var(--muted)]">{alert.message}</p>
                      {['new_enquiry','follow_up_due'].includes(alert.type) && <button type="button" className="mt-1 text-sm font-medium text-[var(--brand)] hover:underline" onClick={onNavigateLeads}>Review enquiries</button>}
                    </div>
                  </div>
                  <button type="button" onClick={() => onResolveAlert(alert.id)} className="min-h-[38px] rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:border-[var(--brand)]">
                    Done
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SpotlightCard>

        <SpotlightCard className="flex flex-col justify-between p-6">
          <div>
            <h2 className="text-lg font-semibold">Automation Status</h2>
            <ul className="mt-4 space-y-3 text-sm">
              <li className="flex items-center justify-between"><span className="text-[var(--muted)]">Follow-up schedule</span><span className="font-medium">Days {business.followUpDays.join(', ')}</span></li>
              <li className="flex items-center justify-between gap-2"><span className="text-[var(--muted)]">Delivery mode</span><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${pilotMode.startsWith('Live')?'bg-[var(--success-soft)] text-[var(--success)]':pilotMode==='Unavailable'?'bg-[var(--danger-soft)] text-[var(--danger)]':'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>{pilotMode}</span></li>
              <li className="flex items-center justify-between"><span className="text-[var(--muted)]">Suppressed contacts</span><span className="font-medium">{metrics.suppressedCount} blocked</span></li>
            </ul>
          </div>
          <div className="mt-6 space-y-2 border-t border-[var(--border)] pt-4">
            <button type="button" onClick={onNavigateIntegrations} className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--brand-soft)] text-sm font-medium text-[var(--brand)] hover:bg-[var(--brand)] hover:text-white">
              <Zap className="h-4 w-4" aria-hidden="true" /> Connect API integrations
            </button>
            <button type="button" onClick={onNavigateQuotes} className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-[var(--border)] text-sm font-medium hover:border-[var(--brand)]">
              <Upload className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" /> Import Quotes CSV
            </button>
          </div>
        </SpotlightCard>
      </div>
      </details>
    </div>
  );
}
