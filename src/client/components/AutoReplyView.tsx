import { useEffect, useState } from 'react';
import { Bot, FlaskConical, Pencil, Plus, Trash2 } from 'lucide-react';
import type {
  AutoReplyAction,
  AutoReplyChannelMode,
  AutoReplyMatchType,
  AutoReplyRule,
  AutoReplyTestResult,
  Business,
  BusinessAutomationConfig,
} from '../../shared/types';
import { api } from '../lib/api';
import { APP_CONTENT } from '../lib/content';
import { SpotlightCard } from './SpotlightCard';

interface AutoReplyViewProps {
  business: Business;
  onRefreshDashboard: () => Promise<void>;
  onNotify?: (msg: string, tone?: 'success' | 'error') => void;
}

export function AutoReplyView({ business, onRefreshDashboard, onNotify }: AutoReplyViewProps) {
  const [config, setConfig] = useState<BusinessAutomationConfig | null>(null);
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [editingRule, setEditingRule] = useState<AutoReplyRule | null>(null);

  const [newRule, setNewRule] = useState<{
    name: string;
    priority: number;
    matchType: AutoReplyMatchType;
    pattern: string;
    action: AutoReplyAction;
    channelMode: AutoReplyChannelMode;
    replySubject: string;
    replyTemplate: string;
  }>({
    name: '',
    priority: 25,
    matchType: 'keywords_any',
    pattern: '',
    action: 'auto_reply_and_stop',
    channelMode: 'same',
    replySubject: 'Re: Your {service} quote — {business}',
    replyTemplate:
      'Hi {name}, thanks for replying about {service}! Our team at {business} will get back to you shortly. Reply STOP to opt out.',
  });

  const [testMsg, setTestMsg] = useState('Hi, can we get a better price or discount?');
  const [testChannel, setTestChannel] = useState<'email' | 'sms'>('email');
  const [testResult, setTestResult] = useState<AutoReplyTestResult | null>(null);

  const loadAll = async () => {
    const [cfg, rs] = await Promise.all([
      api.getAutomationConfig(business.id),
      api.getAutoReplyRules(business.id),
    ]);
    setConfig(cfg);
    setRules(rs);
  };

  useEffect(() => {
    loadAll().catch(() => {});
  }, [business.id]);

  const handleConfigPatch = async (patch: Partial<BusinessAutomationConfig>) => {
    const updated = await api.updateAutomationConfig(business.id, patch);
    setConfig(updated);
    onNotify?.('Auto-reply settings saved.');
    await onRefreshDashboard();
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createAutoReplyRule(business.id, newRule);
      setShowAdd(false);
      setNewRule({ ...newRule, name: '', pattern: '' });
      onNotify?.('Auto-reply rule created.');
      await loadAll();
      await onRefreshDashboard();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to create rule.', 'error');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRule) return;
    try {
      await api.updateAutoReplyRule(business.id, editingRule.id, {
        name: editingRule.name,
        priority: editingRule.priority,
        matchType: editingRule.matchType,
        pattern: editingRule.pattern,
        action: editingRule.action,
        channelMode: editingRule.channelMode,
        replySubject: editingRule.replySubject,
        replyTemplate: editingRule.replyTemplate,
        isActive: editingRule.isActive,
      });
      setEditingRule(null);
      onNotify?.('Rule updated.');
      await loadAll();
      await onRefreshDashboard();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to update rule.', 'error');
    }
  };

  const handleToggleRule = async (rule: AutoReplyRule) => {
    await api.updateAutoReplyRule(business.id, rule.id, { isActive: !rule.isActive });
    await loadAll();
    await onRefreshDashboard();
  };

  const handleDeleteRule = async (ruleId: number) => {
    await api.deleteAutoReplyRule(business.id, ruleId);
    onNotify?.('Rule deleted.');
    await loadAll();
    await onRefreshDashboard();
  };

  const handleTest = async () => {
    const res = await api.testAutoReply(business.id, { message: testMsg, channel: testChannel });
    setTestResult(res);
  };

  return (
    <div className="reveal-panel space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Auto-Replies</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Automatic replies based on keywords and rules — free, instant, and predictable. STOP always takes top priority.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 text-sm font-medium text-white hover:bg-[var(--brand-hover)]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {showAdd ? 'Cancel' : 'Add Rule'}
        </button>
      </div>

      {config && (
        <SpotlightCard className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-medium">
              <input type="checkbox" checked={config.autoReplyEnabled} onChange={(e) => handleConfigPatch({ autoReplyEnabled: e.target.checked })} className="h-4 w-4 accent-[var(--brand)]" />
              <Bot className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
              Auto-replies turned on for {business.name}
            </label>
            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--muted)]">
              <label className="flex items-center gap-2">
                Cooldown (mins)
                <input type="number" min={0} value={config.autoReplyCooldownMinutes} onChange={(e) => handleConfigPatch({ autoReplyCooldownMinutes: Number(e.target.value) })} className="w-20 rounded-lg border border-[var(--field-border)] px-2 py-1.5 text-[var(--foreground)]" />
              </label>
              <label className="flex items-center gap-2">
                Max per quote
                <input type="number" min={1} max={20} value={config.autoReplyMaxPerQuote} onChange={(e) => handleConfigPatch({ autoReplyMaxPerQuote: Number(e.target.value) })} className="w-20 rounded-lg border border-[var(--field-border)] px-2 py-1.5 text-[var(--foreground)]" />
              </label>
            </div>
          </div>
        </SpotlightCard>
      )}

      {showAdd && (
        <SpotlightCard className="p-6">
          <form onSubmit={handleCreateRule} className="space-y-4">
            <h2 className="text-base font-semibold">New Auto-Reply Rule</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <input required placeholder="Rule name *" value={newRule.name} onChange={(e) => setNewRule({ ...newRule, name: e.target.value })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input type="number" placeholder="Priority (lower runs first)" value={newRule.priority} onChange={(e) => setNewRule({ ...newRule, priority: Number(e.target.value) })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <select value={newRule.channelMode} onChange={(e) => setNewRule({ ...newRule, channelMode: e.target.value as AutoReplyChannelMode })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                <option value="same">Reply on same channel</option>
                <option value="preferred">Customer preferred channel</option>
                <option value="email">Always Email</option>
                <option value="sms">Always SMS</option>
              </select>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <select value={newRule.matchType} onChange={(e) => setNewRule({ ...newRule, matchType: e.target.value as AutoReplyMatchType })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {Object.entries(APP_CONTENT.matchTypeLabels).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
              <select value={newRule.action} onChange={(e) => setNewRule({ ...newRule, action: e.target.value as AutoReplyAction })} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {Object.entries(APP_CONTENT.actionLabels).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <input required placeholder="Keywords (e.g. weekend, saturday, sunday)" value={newRule.pattern} onChange={(e) => setNewRule({ ...newRule, pattern: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            <input placeholder="Email subject" value={newRule.replySubject} onChange={(e) => setNewRule({ ...newRule, replySubject: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            <textarea rows={3} placeholder="Reply message (supports {name}, {business}, {service}, {value})" value={newRule.replyTemplate} onChange={(e) => setNewRule({ ...newRule, replyTemplate: e.target.value })} className="w-full rounded-lg border border-[var(--field-border)] p-3 text-sm" />
            <button type="submit" className="min-h-[42px] rounded-lg bg-[var(--brand)] px-6 text-sm font-medium text-white">Save Rule</button>
          </form>
        </SpotlightCard>
      )}

      {/* Tester */}
      <SpotlightCard className="space-y-3 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <FlaskConical className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
          Try a Sample Customer Reply
        </div>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Test message" value={testMsg} onChange={(e) => setTestMsg(e.target.value)} placeholder="Type a message a customer might send..." className="min-h-[42px] min-w-[240px] flex-1 rounded-lg border border-[var(--field-border)] px-3 text-sm" />
          <select aria-label="Test channel" value={testChannel} onChange={(e) => setTestChannel(e.target.value as 'email' | 'sms')} className="min-h-[42px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
            <option value="email">Email</option>
            <option value="sms">SMS</option>
          </select>
          <button type="button" onClick={handleTest} className="min-h-[42px] rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white">Test Match</button>
        </div>
        {testResult && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4 text-sm">
            <p className={`text-xs font-semibold ${testResult.isStopOverride ? 'text-[var(--danger)]' : testResult.matched ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>
              {testResult.isStopOverride ? 'STOP Unsubscribe Override' : testResult.matched ? `Matched: ${testResult.rule?.name}` : 'No rule matched'}
            </p>
            <p className="mt-1 text-xs text-[var(--muted)]">{testResult.reason}</p>
            {testResult.renderedSubject && <p className="mt-2 text-xs font-semibold">Subject: {testResult.renderedSubject}</p>}
            {testResult.renderedBody && <p className="mt-1 whitespace-pre-wrap text-sm">{testResult.renderedBody}</p>}
          </div>
        )}
      </SpotlightCard>

      {/* Rules list */}
      <div className="space-y-3">
        {rules.map((r) => (
          <SpotlightCard key={r.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-[var(--brand-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--brand)]">
                    Priority {r.priority}
                  </span>
                  <h3 className="text-base font-semibold">{r.name}</h3>
                  <span className="rounded-full bg-[var(--card-elevated)] px-2.5 py-0.5 text-xs text-[var(--muted)]">
                    {APP_CONTENT.actionLabels[r.action]}
                  </span>
                  <span className="text-xs text-[var(--muted)]">{r.hitCount} match(es)</span>
                </div>
                <p className="text-xs text-[var(--muted)]">When message has: <strong>{r.pattern}</strong></p>
                {r.replyTemplate && <p className="text-sm text-[var(--foreground)]/85">{r.replyTemplate}</p>}
              </div>

              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setEditingRule({ ...r })} className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:border-[var(--brand)]">
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                </button>
                <button type="button" onClick={() => handleToggleRule(r)} className={`min-h-[38px] rounded-lg px-3 text-xs font-medium ${r.isActive ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--card-elevated)] text-[var(--muted)]'}`}>
                  {r.isActive ? 'On' : 'Paused'}
                </button>
                <button type="button" aria-label={`Delete ${r.name}`} onClick={() => handleDeleteRule(r.id)} className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--border)] px-2.5 text-[var(--danger)] hover:border-[var(--danger)]">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </SpotlightCard>
        ))}
      </div>

      {/* Edit Rule Modal */}
      {editingRule && (
        <div role="dialog" aria-modal="true" aria-label="Edit auto-reply rule" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleSaveEdit} className="w-full max-w-lg space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6">
            <h2 className="text-lg font-semibold">Edit Rule</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input required value={editingRule.name} onChange={(e) => setEditingRule({ ...editingRule, name: e.target.value })} placeholder="Rule name" className="min-h-[40px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
              <input type="number" value={editingRule.priority} onChange={(e) => setEditingRule({ ...editingRule, priority: Number(e.target.value) })} placeholder="Priority" className="min-h-[40px] rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <select value={editingRule.matchType} onChange={(e) => setEditingRule({ ...editingRule, matchType: e.target.value as AutoReplyMatchType })} className="min-h-[40px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {Object.entries(APP_CONTENT.matchTypeLabels).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
              <select value={editingRule.action} onChange={(e) => setEditingRule({ ...editingRule, action: e.target.value as AutoReplyAction })} className="min-h-[40px] rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {Object.entries(APP_CONTENT.actionLabels).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <input required value={editingRule.pattern} onChange={(e) => setEditingRule({ ...editingRule, pattern: e.target.value })} placeholder="Keywords / pattern" className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            <input value={editingRule.replySubject} onChange={(e) => setEditingRule({ ...editingRule, replySubject: e.target.value })} placeholder="Email subject" className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            <textarea rows={3} value={editingRule.replyTemplate} onChange={(e) => setEditingRule({ ...editingRule, replyTemplate: e.target.value })} className="w-full rounded-lg border border-[var(--field-border)] p-3 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingRule(null)} className="min-h-[40px] rounded-lg border border-[var(--border)] px-4 text-sm text-[var(--muted)]">Cancel</button>
              <button type="submit" className="min-h-[40px] rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white">Save Changes</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
