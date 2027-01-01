// Local, deterministic guidance only. This is a completeness checklist, not a
// prediction of sales likelihood, urgency, pricing, or permission to contact.
export interface EnquiryQualificationInput {
  email?: string | null;
  phone?: string | null;
  service?: string | null;
  details?: string | null;
  location?: string | null;
  hot?: boolean;
  consent?: boolean;
  suppressed?: boolean;
  converted?: boolean;
  stage: 'new' | 'contacted' | 'quoted' | 'follow_up_required' | 'won' | 'lost';
}

type QualificationKey = 'contact' | 'service' | 'details' | 'location';
type QualificationAction = 'add_contact' | 'email_review' | 'manual_callback' | 'permission_review' | 'review_reply' | 'quoted' | 'closed';
export interface QualificationItem {
  key: QualificationKey;
  label: string;
  complete: boolean;
}
export interface EnquiryQualification {
  items: QualificationItem[];
  missing: QualificationItem[];
  priority: boolean;
  label: string;
  action: QualificationAction;
  nextAction: string;
  questions: string[];
  draft: { subject: string; body: string } | null;
}

function validEmail(value: string) {
  // Match the conventional single mailbox shape accepted by Ledger's server.
  if (value.length > 254) return false;
  const [local, domain, ...extra] = value.split('@');
  return extra.length === 0 && !!local && local.length <= 64 && !!domain &&
    /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(local) &&
    !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(domain);
}

function validPhone(value: string) {
  const digits = value.replace(/\D/g, '');
  return /^[+\d\s().-]+$/.test(value) && digits.length >= 7 && digits.length <= 15;
}

export function qualifyEnquiry(input: EnquiryQualificationInput): EnquiryQualification {
  const email = validEmail(input.email?.trim() ?? '');
  const phone = validPhone(input.phone?.trim() ?? '');
  const items: QualificationItem[] = [
    { key: 'contact', label: 'Valid email or phone', complete: email || phone },
    { key: 'service', label: 'Service required', complete: Boolean(input.service?.trim()) },
    { key: 'details', label: 'Job details', complete: Boolean(input.details?.trim()) },
    { key: 'location', label: 'Job location or postcode', complete: Boolean(input.location?.trim()) },
  ];
  const missing = items.filter(item => !item.complete);
  const priority = input.hot === true;
  const questions: string[] = [];
  if (!items[1].complete) questions.push('What service or type of work do you need?');
  if (!items[2].complete) questions.push('Could you describe the job and any relevant details?');
  if (!items[3].complete) questions.push('What area or postcode is the job in?');
  const base = {items, missing, priority, questions, draft:null};
  if (input.stage === 'won' || input.stage === 'lost') {
    return {...base, label:'Closed enquiry', action:'closed', nextAction:'No new follow-up suggested. Review the recorded outcome if needed.'};
  }
  if (input.converted || input.stage === 'quoted') {
    return {...base, label:'Quote raised', action:'quoted', nextAction:'Manage the existing quote in Quotes & Inbox; avoid starting another enquiry follow-up.'};
  }
  const label = missing.length ? 'Needs information' : 'Ready for review';
  if (input.suppressed) {
    return {...base, label, action:'permission_review', nextAction:'Email follow-ups are blocked. Review the recorded preferences internally; do not assume another channel is permitted.'};
  }
  if (input.stage === 'follow_up_required') {
    return {...base, label, action:'review_reply', nextAction:'Review the activity timeline and any recorded reply. Decide the next manual step before requesting another follow-up.'};
  }
  if (!email && !phone) {
    return {...base, label, action:'add_contact', nextAction:'Add a valid contact method before planning outreach.'};
  }
  if (!email && phone) {
    return {...base, label, action:'manual_callback', nextAction:questions.length
      ? 'Manual callback only, if permitted. Ask the missing questions below and record the outcome.'
      : 'Manual callback only, if permitted. Confirm the job scope, timing and next step; record the outcome.'};
  }
  if (!input.consent) {
    return {...base, label, action:'permission_review', nextAction:'Confirm the permitted contact channel and record explicit email follow-up permission before preparing an email.'};
  }
  // Static wording deliberately avoids repeating customer-provided names, details,
  // addresses, links or instructions in the message, and never makes price promises.
  const body = questions.length
    ? 'Thank you for your enquiry. To help us review the job, could you please confirm:\n\n' +
      questions.map(question => '- '+question).join('\n') +
      '\n\nThank you.'
    : 'Thank you for your enquiry and the information you have provided. We can review the job details and discuss the next steps. Please let us know if there are any timing or access constraints we should consider.\n\nThank you.';
  return {...base, label, action:'email_review', nextAction:questions.length
    ? 'Review the template asking for the missing details. Any email must go through administrator approval.'
    : 'Review the information and prepare a response or quote. Any email must go through administrator approval.',
    draft:{subject:'Your enquiry',body}};
}
