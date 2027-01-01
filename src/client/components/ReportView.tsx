import { Download } from 'lucide-react';
import type { Business, MonthlyReport } from '../../shared/types';
import { SpotlightCard } from './SpotlightCard';
import { formatMoney } from '../lib/format';
import { LeadReportPanel } from './LeadReportPanel';

interface ReportViewProps {
  business: Pick<Business, 'id'|'name'|'timeZone'>;
  report: MonthlyReport;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  showRecoveryReport?: boolean;
}

export function ReportView({ business, report, selectedMonth, onMonthChange, showRecoveryReport = false }: ReportViewProps) {
  const stats = [
    { code: 'R-01', label: 'Quotes Chased', value: report.quotesChased, sub: `${report.messagesSent} follow-ups sent` },
    { code: 'R-02', label: 'Replies', value: report.replies, sub: `${report.autoRepliesSent} auto-replies sent` },
    { code: 'R-03', label: 'Won Quotes Updated', value: report.jobsWon, sub: `${report.jobsLost} lost quotes updated · ${report.optOuts} opt-outs` },
    { code: 'R-04', label: 'Value of Updated Won Quotes', value: formatMoney(report.valueWon, business.timeZone), sub: 'Last-updated month, not a win date or collected payments' },
  ];

  return (
    <div className="reveal-panel space-y-6">
      {showRecoveryReport && <LeadReportPanel key={business.id} businessId={business.id} revision={0} defaultOpen/>}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-5">
        <div>
          <h1 className="text-2xl font-semibold">
            Monthly Report — {business.name}
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Calendar-month activity for this business in {business.timeZone}. Won and lost counts below group quotes by their last update; use the revenue recovery report for recorded wins.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="report-month" className="block font-mono text-[10px] tracking-widest text-[var(--muted)] uppercase">
              Select Month
            </label>
            <input
              id="report-month"
              type="month"
              value={selectedMonth}
              onChange={(e) => onMonthChange(e.target.value)}
              className="mt-1 min-h-[44px] border border-[var(--field-border)] bg-[var(--card)] px-3 font-mono text-sm text-[var(--foreground)]"
            />
          </div>
          <a
            href={`/api/businesses/${business.id}/report/export-csv?month=${selectedMonth}`}
            className="inline-flex min-h-[44px] items-center gap-2 border border-[var(--border)] bg-[var(--card)] px-4 text-xs font-medium text-[var(--foreground)] hover:border-[var(--brand)]"
          >
            <Download className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
            Export CSV
          </a>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <SpotlightCard key={s.code} className="p-6">
            <p className="text-sm font-medium text-[var(--muted)]">{s.label}</p>
            <p className="mt-2 font-display text-4xl font-semibold text-[var(--brand)]">{s.value}</p>
            <p className="mt-2 text-xs text-[var(--muted)]">{s.sub}</p>
          </SpotlightCard>
        ))}
      </div>
    </div>
  );
}
