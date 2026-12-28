import { useEffect, useState } from 'react';
import { Download, Eye, Layers, Plus, Save, Trash2 } from 'lucide-react';
import type { Business, FollowUpStepConfig } from '../../shared/types';
import { api } from '../lib/api';
import { APP_CONTENT } from '../lib/content';
import { SpotlightCard } from './SpotlightCard';

interface SettingsViewProps {
  business: Business;
  onSaved: (updated: Business) => void;
  onDeleted?: () => Promise<void>;
  onNotify?: (msg: string, tone?: 'success' | 'error') => void;
}

export function SettingsView({ business, onSaved, onDeleted, onNotify }: SettingsViewProps) {
  const [form, setForm] = useState({
    name: business.name,
    services: business.services,
    tone: business.tone,
    ownerEmail: business.ownerEmail,
    timeZone: business.timeZone,
    sendingHoursStart: business.sendingHoursStart,
    sendingHoursEnd: business.sendingHoursEnd,
    dailyCap: business.dailyCap,
    followUpDaysText: business.followUpDays.join(', '),
    minGapDays: business.minGapDays,
    maxRetries: business.maxRetries,
    retryDelayMinutes: business.retryDelayMinutes,
    mockFailMode: business.mockFailMode,
    emailSubject: business.templates.emailSubject,
    emailBody: business.templates.emailBody,
    smsBody: business.templates.smsBody,
    emailOptOut: business.templates.emailOptOut,
    smsOptOut: business.templates.smsOptOut,
  });

  const [steps, setSteps] = useState<FollowUpStepConfig[]>([]);
  const [previewName, setPreviewName] = useState('Aarav Mehta');
  const [previewService, setPreviewService] = useState('Full Home Repainting');
  const [emailPreview, setEmailPreview] = useState<{ ok: boolean; subject: string | null; body: string; errors: string[] } | null>(null);
  const [smsPreview, setSmsPreview] = useState<{ ok: boolean; subject: string | null; body: string; errors: string[] } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setForm({
      name: business.name,
      services: business.services,
      tone: business.tone,
      ownerEmail: business.ownerEmail,
      timeZone: business.timeZone,
      sendingHoursStart: business.sendingHoursStart,
      sendingHoursEnd: business.sendingHoursEnd,
      dailyCap: business.dailyCap,
      followUpDaysText: business.followUpDays.join(', '),
      minGapDays: business.minGapDays,
      maxRetries: business.maxRetries,
      retryDelayMinutes: business.retryDelayMinutes,
      mockFailMode: business.mockFailMode,
      emailSubject: business.templates.emailSubject,
      emailBody: business.templates.emailBody,
      smsBody: business.templates.smsBody,
      emailOptOut: business.templates.emailOptOut,
      smsOptOut: business.templates.smsOptOut,
    });
    api.getSteps(business.id).then(setSteps).catch(() => {});
    setConfirmDelete(false);
  }, [business]);

  useEffect(() => {
    const templates = {
      emailSubject: form.emailSubject,
      emailBody: form.emailBody,
      smsBody: form.smsBody,
      emailOptOut: form.emailOptOut,
      smsOptOut: form.smsOptOut,
    };
    Promise.all([
      api.previewTemplate(business.id, { channel: 'email', name: previewName, service: previewService, businessName: form.name, templates }),
      api.previewTemplate(business.id, { channel: 'sms', name: previewName, service: previewService, businessName: form.name, templates }),
    ])
      .then(([ep, sp]) => {
        setEmailPreview(ep);
        setSmsPreview(sp);
      })
      .catch(() => {});
  }, [form.name, form.emailSubject, form.emailBody, form.smsBody, form.emailOptOut, form.smsOptOut, previewName, previewService, business.id]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const followUpDays = form.followUpDaysText
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0);

      const updated = await api.updateBusiness(business.id, {
        name: form.name,
        services: form.services,
        tone: form.tone,
        ownerEmail: form.ownerEmail,
        timeZone: form.timeZone,
        sendingHoursStart: form.sendingHoursStart,
        sendingHoursEnd: form.sendingHoursEnd,
        dailyCap: Number(form.dailyCap),
        followUpDays,
        minGapDays: Number(form.minGapDays),
        maxRetries: Number(form.maxRetries),
        retryDelayMinutes: Number(form.retryDelayMinutes),
        mockFailMode: form.mockFailMode,
        templates: {
          emailSubject: form.emailSubject,
          emailBody: form.emailBody,
          smsBody: form.smsBody,
          emailOptOut: form.emailOptOut,
          smsOptOut: form.smsOptOut,
        },
      });
      if (steps.length > 0) await api.saveSteps(business.id, steps);
      onSaved(updated);
      onNotify?.('Business settings saved.');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    }
  };

  const addStep = () => {
    const nextNum = steps.length + 1;
    const lastDay = steps[steps.length - 1]?.delayDays ?? 14;
    setSteps([
      ...steps,
      {
        id: -nextNum,
        businessId: business.id,
        stepNumber: nextNum,
        delayDays: lastDay + 7,
        emailSubject: 'Final check on your {service} quote — {business}',
        emailBody: 'Hi {name}, reaching out once more about {service}. Reply STOP to unsubscribe.',
        smsBody: 'Hi {name}, last check from {business} on {service}. Reply STOP to opt out.',
        createdAt: '',
        updatedAt: '',
      },
    ]);
  };

  const removeStep = (idx: number) => {
    if (steps.length <= 1) return;
    setSteps(steps.filter((_, i) => i !== idx).map((s, i) => ({ ...s, stepNumber: i + 1 })));
  };

  const handleDeleteBusiness = async () => {
    await api.deleteBusiness(business.id);
    onNotify?.(`Deleted "${business.name}".`);
    await onDeleted?.();
  };

  return (
    <form onSubmit={handleSave} className="reveal-panel space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Business Settings</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Customize schedule, follow-up days, opt-out wording, and message templates. Supports {'{name}'}, {'{business}'}, {'{service}'}, {'{value}'}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={`/api/businesses/${business.id}/backup`}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 text-sm font-medium hover:border-[var(--brand)]"
          >
            <Download className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
            Backup JSON
          </a>
          <button
            type="submit"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-white hover:bg-[var(--brand-hover)]"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save Settings
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <SpotlightCard className="space-y-4 p-6">
          <h2 className="text-base font-semibold">Profile & Schedule</h2>
          <Field label="Business Name" id="biz-name">
            <input id="biz-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
          </Field>
          <Field label="Services Offered" id="biz-services">
            <input id="biz-services" value={form.services} onChange={(e) => setForm({ ...form, services: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Tone" id="biz-tone">
              <input id="biz-tone" value={form.tone} onChange={(e) => setForm({ ...form, tone: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Owner Email" id="biz-email">
              <input id="biz-email" type="email" value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Time Zone" id="biz-tz">
              <select id="biz-tz" value={form.timeZone} onChange={(e) => setForm({ ...form, timeZone: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm">
                {APP_CONTENT.timeZones.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </Field>
            <Field label="Send From" id="biz-start">
              <input id="biz-start" type="time" value={form.sendingHoursStart} onChange={(e) => setForm({ ...form, sendingHoursStart: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Send Until" id="biz-end">
              <input id="biz-end" type="time" value={form.sendingHoursEnd} onChange={(e) => setForm({ ...form, sendingHoursEnd: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Daily Cap" id="biz-cap">
              <input id="biz-cap" type="number" min={1} value={form.dailyCap} onChange={(e) => setForm({ ...form, dailyCap: Number(e.target.value) })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Follow-Up Days" id="biz-days">
              <input id="biz-days" value={form.followUpDaysText} onChange={(e) => setForm({ ...form, followUpDaysText: e.target.value })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Min Gap (days)" id="biz-gap">
              <input id="biz-gap" type="number" min={1} value={form.minGapDays} onChange={(e) => setForm({ ...form, minGapDays: Number(e.target.value) })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 border-t border-[var(--border)] pt-4 sm:grid-cols-2">
            <Field label="Max Retries" id="biz-retries">
              <input id="biz-retries" type="number" min={1} max={5} value={form.maxRetries} onChange={(e) => setForm({ ...form, maxRetries: Number(e.target.value) })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Retry Delay (mins)" id="biz-retry-delay">
              <input id="biz-retry-delay" type="number" min={1} value={form.retryDelayMinutes} onChange={(e) => setForm({ ...form, retryDelayMinutes: Number(e.target.value) })} className="min-h-[42px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
          </div>
        </SpotlightCard>

        <div className="space-y-5">
          <SpotlightCard className="space-y-3 p-6">
            <h2 className="text-base font-semibold">Default Templates & Opt-Out</h2>
            <Field label="Email Subject" id="tpl-subject">
              <input id="tpl-subject" value={form.emailSubject} onChange={(e) => setForm({ ...form, emailSubject: e.target.value })} className="min-h-[40px] w-full rounded-lg border border-[var(--field-border)] px-3 text-sm" />
            </Field>
            <Field label="Email Body" id="tpl-email">
              <textarea id="tpl-email" rows={3} value={form.emailBody} onChange={(e) => setForm({ ...form, emailBody: e.target.value })} className="w-full rounded-lg border border-[var(--field-border)] p-3 text-sm" />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Email Opt-Out Line" id="tpl-eo">
                <input id="tpl-eo" value={form.emailOptOut} onChange={(e) => setForm({ ...form, emailOptOut: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-[var(--field-border)] px-3 text-xs" />
              </Field>
            </div>
          </SpotlightCard>

          <SpotlightCard className="space-y-3 p-6">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Eye className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
              Live Preview
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="Sample customer name" value={previewName} onChange={(e) => setPreviewName(e.target.value)} className="min-h-[36px] rounded-lg border border-[var(--field-border)] px-2.5 text-xs" />
              <input aria-label="Sample service" value={previewService} onChange={(e) => setPreviewService(e.target.value)} className="min-h-[36px] rounded-lg border border-[var(--field-border)] px-2.5 text-xs" />
            </div>
            {emailPreview && (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--card-elevated)] p-3 text-xs">
                <div className="flex justify-between font-medium">
                  <span>Email</span>
                  <span className={emailPreview.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}>{emailPreview.ok ? 'Ready' : 'Blocked'}</span>
                </div>
                {emailPreview.subject && <p className="mt-1 font-semibold">{emailPreview.subject}</p>}
                <p className="mt-1 whitespace-pre-wrap text-[var(--muted)]">{emailPreview.body}</p>
              </div>
            )}
          </SpotlightCard>
        </div>
      </div>

      {/* Follow-Up Sequence Editor */}
      <SpotlightCard className="space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-base font-semibold">
            <Layers className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
            Follow-Up Sequence ({steps.length} step{steps.length === 1 ? '' : 's'})
          </div>
          <button
            type="button"
            onClick={addStep}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[var(--border)] px-3 text-xs font-medium hover:border-[var(--brand)]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
            Add Step
          </button>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {steps.map((s, idx) => (
            <div key={idx} className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--card-elevated)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--brand)]">Step {idx + 1}</span>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-xs text-[var(--muted)]">
                    Day
                    <input
                      type="number"
                      min={0}
                      value={s.delayDays}
                      onChange={(e) => setSteps(steps.map((item, i) => (i === idx ? { ...item, delayDays: Number(e.target.value) } : item)))}
                      className="w-14 rounded-md border border-[var(--field-border)] bg-[var(--card)] px-2 py-1 text-xs text-[var(--foreground)]"
                    />
                  </label>
                  {steps.length > 1 && (
                    <button type="button" onClick={() => removeStep(idx)} aria-label={`Remove step ${idx + 1}`} className="text-[var(--muted)] hover:text-[var(--danger)]">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <input value={s.emailSubject} onChange={(e) => setSteps(steps.map((item, i) => (i === idx ? { ...item, emailSubject: e.target.value } : item)))} placeholder="Email subject" className="min-h-[36px] w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] px-2.5 text-xs" />
              <textarea rows={3} value={s.emailBody} onChange={(e) => setSteps(steps.map((item, i) => (i === idx ? { ...item, emailBody: e.target.value } : item)))} placeholder="Email body" className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--card)] p-2.5 text-xs" />
            </div>
          ))}
        </div>
      </SpotlightCard>

      {/* Danger Zone */}
      <SpotlightCard className="flex flex-wrap items-center justify-between gap-4 border-[var(--danger)]/25 p-5">
        <div>
          <h3 className="text-sm font-semibold text-[var(--danger)]">Delete this business</h3>
          <p className="text-xs text-[var(--muted)]">Removes all quotes, rules, history, and settings for &quot;{business.name}&quot;. Download a Backup JSON first if needed.</p>
        </div>
        {confirmDelete ? (
          <div className="flex gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-[38px] rounded-lg border border-[var(--border)] px-3 text-xs">Cancel</button>
            <button type="button" onClick={handleDeleteBusiness} className="min-h-[38px] rounded-lg bg-[var(--danger)] px-4 text-xs font-medium text-white">Yes, Delete Permanently</button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[var(--danger)]/40 px-3.5 text-xs font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)]">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Delete Business
          </button>
        )}
      </SpotlightCard>
    </form>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-[var(--muted)]">{label}</label>
      {children}
    </div>
  );
}
