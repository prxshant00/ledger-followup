import type { Business, FollowUpStepConfig, MessageChannel, Quote } from '../shared/types.js';

export interface RenderedTemplate {
  ok: boolean;
  subject: string | null;
  body: string;
  errors: string[];
  missingFields: string[];
}

const ALLOWED_VARIABLES = ['name', 'business', 'service', 'value'] as const;

export function hasOptOutWording(text: string): boolean {
  return /\b(stop|unsubscribe|opt[- ]?out)\b/i.test(text);
}

function interpolate(
  template: string,
  values: Record<(typeof ALLOWED_VARIABLES)[number], string>
): { output: string; missingFields: string[]; unknownTokens: string[] } {
  const missingFields = new Set<string>();
  const unknownTokens = new Set<string>();

  const output = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, rawKey: string) => {
    const key = rawKey.toLowerCase();
    if ((ALLOWED_VARIABLES as readonly string[]).includes(key)) {
      const val = (values[key as (typeof ALLOWED_VARIABLES)[number]] ?? '').trim();
      if (!val) {
        missingFields.add(key);
        return '';
      }
      return val;
    }
    unknownTokens.add(full);
    return full;
  });

  return {
    output: output.replace(/[ \t]{2,}/g, ' ').trim(),
    missingFields: Array.from(missingFields),
    unknownTokens: Array.from(unknownTokens),
  };
}

export function renderFollowUpTemplate(
  business: Pick<Business, 'name' | 'templates'>,
  quote: Pick<Quote, 'name' | 'service'> & { value?: number },
  channel: MessageChannel,
  stepOverride?: Pick<FollowUpStepConfig, 'emailSubject' | 'emailBody' | 'smsBody'> | null
): RenderedTemplate {
  const values = {
    name: quote.name ?? '',
    business: business.name ?? '',
    service: quote.service ?? '',
    value:
      quote.value !== undefined && Number.isFinite(quote.value)
        ? quote.value.toLocaleString(undefined, { maximumFractionDigits: 2 })
        : '',
  };

  const errors: string[] = [];
  const missingFields = new Set<string>();

  if (channel === 'email') {
    const rawSubject = (stepOverride?.emailSubject?.trim() || business.templates.emailSubject) ?? '';
    const rawBody = (stepOverride?.emailBody?.trim() || business.templates.emailBody) ?? '';

    const subjectRes = interpolate(rawSubject, values);
    const bodyRes = interpolate(rawBody, values);

    subjectRes.missingFields.forEach((f) => missingFields.add(f));
    bodyRes.missingFields.forEach((f) => missingFields.add(f));

    if (!subjectRes.output) errors.push('Email subject is empty.');
    if (!bodyRes.output) errors.push('Email body is empty.');
    if (subjectRes.unknownTokens.length > 0 || bodyRes.unknownTokens.length > 0) {
      const allUnknown = Array.from(new Set([...subjectRes.unknownTokens, ...bodyRes.unknownTokens]));
      errors.push(`Unknown template placeholder(s): ${allUnknown.join(', ')}`);
    }

    let finalBody = bodyRes.output;
    const optOut = (business.templates.emailOptOut ?? '').trim() || 'Reply STOP to unsubscribe from future follow-ups.';
    if (!hasOptOutWording(finalBody)) {
      finalBody = `${finalBody}\n\n${optOut}`;
    }
    if (!hasOptOutWording(finalBody)) {
      errors.push('Email template must include opt-out wording.');
    }

    if (missingFields.size > 0) {
      errors.push(`Blocked because required field(s) are empty: ${Array.from(missingFields).join(', ')}`);
    }

    return {
      ok: errors.length === 0,
      subject: subjectRes.output,
      body: finalBody,
      errors,
      missingFields: Array.from(missingFields),
    };
  }

  const rawSms = (stepOverride?.smsBody?.trim() || business.templates.smsBody) ?? '';
  const bodyRes = interpolate(rawSms, values);
  bodyRes.missingFields.forEach((f) => missingFields.add(f));

  if (!bodyRes.output) errors.push('SMS body is empty.');
  if (bodyRes.unknownTokens.length > 0) {
    errors.push(`Unknown template placeholder(s): ${bodyRes.unknownTokens.join(', ')}`);
  }

  let finalBody = bodyRes.output;
  const optOut = (business.templates.smsOptOut ?? '').trim() || 'Reply STOP to opt out.';
  if (!hasOptOutWording(finalBody)) {
    finalBody = `${finalBody} ${optOut}`;
  }
  if (!hasOptOutWording(finalBody)) {
    errors.push('SMS template must include opt-out wording.');
  }

  if (missingFields.size > 0) {
    errors.push(`Blocked because required field(s) are empty: ${Array.from(missingFields).join(', ')}`);
  }

  return {
    ok: errors.length === 0,
    subject: null,
    body: finalBody,
    errors,
    missingFields: Array.from(missingFields),
  };
}

export function renderCustomReplyTemplate(
  business: Pick<Business, 'name' | 'templates'>,
  quote: Pick<Quote, 'name' | 'service' | 'value'>,
  channel: MessageChannel,
  subjectTemplate: string,
  bodyTemplate: string
): RenderedTemplate {
  const values = {
    name: quote.name ?? '',
    business: business.name ?? '',
    service: quote.service ?? '',
    value: Number.isFinite(quote.value)
      ? quote.value.toLocaleString(undefined, { maximumFractionDigits: 2 })
      : '',
  };

  const errors: string[] = [];
  const missingFields = new Set<string>();
  const bodyRes = interpolate(bodyTemplate, values);
  bodyRes.missingFields.forEach((f) => missingFields.add(f));

  let renderedSubject: string | null = null;
  if (channel === 'email') {
    const subjRes = interpolate(subjectTemplate || 'Re: Your {service} quote — {business}', values);
    subjRes.missingFields.forEach((f) => missingFields.add(f));
    renderedSubject = subjRes.output;
    if (subjRes.unknownTokens.length > 0) {
      errors.push(`Unknown placeholder(s) in subject: ${subjRes.unknownTokens.join(', ')}`);
    }
  }

  if (!bodyRes.output) errors.push('Auto-reply body is empty.');
  if (bodyRes.unknownTokens.length > 0) {
    errors.push(`Unknown placeholder(s) in reply: ${bodyRes.unknownTokens.join(', ')}`);
  }

  let finalBody = bodyRes.output;
  if (finalBody && !hasOptOutWording(finalBody)) {
    const optOut =
      channel === 'sms'
        ? business.templates.smsOptOut || 'Reply STOP to opt out.'
        : business.templates.emailOptOut || 'Reply STOP to unsubscribe.';
    finalBody = channel === 'sms' ? `${finalBody} ${optOut}` : `${finalBody}\n\n${optOut}`;
  }

  if (missingFields.size > 0) {
    errors.push(`Blocked because required field(s) are empty: ${Array.from(missingFields).join(', ')}`);
  }

  return {
    ok: errors.length === 0,
    subject: renderedSubject,
    body: finalBody,
    errors,
    missingFields: Array.from(missingFields),
  };
}
