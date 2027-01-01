import type { ChannelPreference, CsvImportResult, CsvImportRowError, QuoteStatus } from '../shared/types.js';
import type { AppDatabase } from './db.js';
import { logQuoteEvent } from './db.js';
import { triggerWorkflowsForEvent } from './workflowEngine.js';
import { getNowIso } from './time.js';
import { isPilot } from './pilot-mode.js';
import { fireQuoteWorkflow } from './pilot-workflows.js';
import {currencyForTimeZone} from '../shared/currency.js';

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed || null;
}

export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^'(?=\+\d)/,'');
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;
  return hasPlus ? `+${digits}` : digits;
}

export function isValidEmail(email: string): boolean {
  // Accept conventional single-mailbox addresses only, never address lists or
  // display-name/header syntax that an SMTP parser could reinterpret.
  if (typeof email!=='string' || email.length>254) return false;
  const [local,domain,...extra]=email.split('@');
  return extra.length===0 && !!local && local.length<=64 && !!domain &&
    /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(local) &&
    !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(domain);
}

export function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function isValidDateYYYYMMDD(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function buildDedupKey(
  email: string | null,
  phone: string | null,
  quoteDate: string,
  service: string
): string {
  const contactKey = email ? `e:${email}` : `p:${phone ?? ''}`;
  const serviceKey = service.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${contactKey}|${quoteDate}|${serviceKey}`;
}

// Spreadsheet programs treat leading formula characters (including whitespace) as executable.
export function escapeSpreadsheetCell(value: unknown): string {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

// A converted enquiry keeps its original intake key. Check actual quote fields too so
// a conversion, older stale key or phone formatting cannot bypass duplicate detection.
export function findDuplicateQuote(
  db: AppDatabase, businessId: number, email: string | null, phone: string | null,
  quoteDate: string, service: string, excludeId = 0
): { id: number } | undefined {
  const key = buildDedupKey(normalizeEmail(email), normalizePhone(phone), quoteDate, service);
  const rows = db.prepare(
    'SELECT id,email,phone,quote_date,service FROM pilot_visible_quotes WHERE business_id=? AND quote_date=? AND id<>?'
  ).all(businessId, quoteDate, excludeId) as Array<{id:number;email:string|null;phone:string|null;quote_date:string;service:string}>;
  return rows.find(row => buildDedupKey(normalizeEmail(row.email), normalizePhone(row.phone), row.quote_date, row.service) === key);
}

export function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell !== ''));
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[\s_-]+/g, '').trim();
}

function parseConsent(raw: string): boolean | null {
  const val = raw.trim().toLowerCase();
  if (['yes', 'true', '1', 'y', 'optedin', 'optin', 'agree'].includes(val)) return true;
  if (['no', 'false', '0', 'n', 'optedout', 'optout', 'deny'].includes(val)) return false;
  return null;
}

function parseStatus(raw: string): QuoteStatus | null {
  const val = raw.trim().toLowerCase();
  if (val === 'open' || val === 'replied' || val === 'won' || val === 'lost') return val;
  return null;
}

function parsePreferredChannel(raw: string): ChannelPreference | null {
  const val = raw.trim().toLowerCase();
  if (!val || val === 'auto' || val === 'either' || val === 'any') return 'auto';
  if (val === 'email' || val === 'sms') return val;
  return null;
}

const REQUIRED_HEADERS = ['name', 'service', 'quotedate', 'value', 'status', 'consent'];

const HEADER_ALIASES: Record<string, string> = {
  name: 'name',
  customername: 'name',
  contactname: 'name',
  phone: 'phone',
  mobile: 'phone',
  phonenumber: 'phone',
  email: 'email',
  emailaddress: 'email',
  service: 'service',
  job: 'service',
  quotedate: 'quotedate',
  date: 'quotedate',
  value: 'value',
  amount: 'value',
  quotevalue: 'value',
  status: 'status',
  consent: 'consent',
  optin: 'consent',
  preferredchannel: 'preferredchannel',
  channel: 'preferredchannel',
};

export const quoteCsvHeader='name,phone,email,service,quote date,value,status,consent,preferred channel';
/** Accept numeric values in the workspace currency and English decimal
 * notation. Reject mismatched symbols and ambiguous locale separators. */
function parseWorkspaceAmount(raw:string,currency:string):number{
  let input=raw.trim();
  const prefixes:Record<string,string[]>={GBP:['GBP','£'],EUR:['EUR','€'],INR:['INR','₹'],USD:['USD','$'],AUD:['AUD','A$','$']};
  for(const prefix of prefixes[currency]??[]){
    if(input.startsWith(prefix)){input=input.slice(prefix.length).trim();break;}
  }
  const western=/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;
  const indian=/^\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d{1,2})?$/;
  if(!western.test(input)&&!(currency==='INR'&&indian.test(input)))return NaN;
  return Number(input.replaceAll(',',''));
}
export function importQuotesFromCsv(
  db: AppDatabase,
  businessId: number,
  csvText: string,
  options:{preview?:boolean}={}
): CsvImportResult {
  const matrix = parseCsvMatrix(csvText);
  if(isPilot(db)&&matrix.length>5001)return {totalRows:matrix.length-1,inserted:0,updated:0,rejected:matrix.length-1,errors:[{row:1,name:'(file)',reasons:['Import at most 5,000 quotes at a time.']}]};
  if (matrix.length < 2) {
    return {
      totalRows: 0,
      inserted: 0,
      updated: 0,
      rejected: 1,
      errors: [
        {
          row: 1,
          name: '(file)',
          reasons: ['CSV must include a header row and at least one quote row.'],
        },
      ],
    };
  }

  const rawHeaders = matrix[0];
  const colMap = new Map<string, number>();
  rawHeaders.forEach((h, idx) => {
    const canonical = HEADER_ALIASES[normalizeHeader(h)];
    if (canonical && !colMap.has(canonical)) {
      colMap.set(canonical, idx);
    }
  });

  const missingHeaders = REQUIRED_HEADERS.filter((h) => !colMap.has(h));
  if (missingHeaders.length > 0) {
    return {
      totalRows: 0,
      inserted: 0,
      updated: 0,
      rejected: 1,
      errors: [
        {
          row: 1,
          name: '(header)',
          reasons: [`Missing required column(s): ${missingHeaders.join(', ')}`],
        },
      ],
    };
  }

  const getCell = (row: string[], key: string): string => {
    const idx = colMap.get(key);
    if (idx === undefined) return '';
    return (row[idx] ?? '').trim();
  };

  const nowIso = getNowIso(db);
  const pilot=isPilot(db);
  const currency=currencyForTimeZone(String(db.prepare('SELECT time_zone FROM businesses WHERE id=?').get(businessId)?.time_zone??'UTC'));
  const errors: CsvImportRowError[] = [];
  const warnings: CsvImportRowError[]=[];
  let inserted = 0;
  let updated = 0;
  const dataRows = matrix.slice(1);

  const findExistingStmt = db.prepare(
    'SELECT id, status, value, consent, preferred_channel, phone, email, name FROM quotes WHERE business_id = ? AND dedup_key = ?'
  );
  const insertStmt = db.prepare(`
    INSERT INTO quotes (
      business_id, name, phone, email, service, quote_date, value, status, consent,
      preferred_channel, dedup_key, last_sent_at, last_sent_step, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
  `);
  const updateStmt = db.prepare(`
    UPDATE quotes
    SET name = ?, phone = ?, email = ?, service = ?, value = ?, status = ?, consent = ?,
        preferred_channel = ?, updated_at = ?
    WHERE id = ? AND business_id = ?
  `);

  for (let i = 0; i < dataRows.length; i++) {
    const rowNum = i + 2;
    const row = dataRows[i];
    const reasons: string[] = [];

    const name = getCell(row, 'name');
    const rawPhone = getCell(row, 'phone');
    const rawEmail = getCell(row, 'email');
    const service = getCell(row, 'service');
    const quoteDate = getCell(row, 'quotedate');
    const rawValue = getCell(row, 'value').replace(/[$,₹\s,]/g, '');
    const rawStatus = getCell(row, 'status');
    const rawConsent = getCell(row, 'consent');
    const rawChannel = getCell(row, 'preferredchannel');

    if (!name) reasons.push('Name is required.');
    if (!service) reasons.push('Service is required.');

    const email = normalizeEmail(rawEmail);
    const phone = normalizePhone(rawPhone);

    if (!email && !phone) {
      reasons.push('At least one contact method (email or phone) is required.');
    }
    if (email && !isValidEmail(email)) {
      reasons.push(`Invalid email address: "${rawEmail}".`);
    }
    if (rawPhone && (!phone || !isValidPhone(phone))) {
      reasons.push(`Invalid phone number: "${rawPhone}".`);
    }
    if (!isValidDateYYYYMMDD(quoteDate)) {
      reasons.push(`Invalid quote date "${quoteDate}" (expected YYYY-MM-DD).`);
    }

    const value=pilot?parseWorkspaceAmount(getCell(row,'value'),currency):Number(rawValue);
    if(rawValue===''||!Number.isFinite(value)||value<0||(pilot&&value>100000000)){
      reasons.push(pilot?`Invalid quote value "${getCell(row,'value')}" (use ${currency} with a decimal point, maximum 100,000,000; no currency conversion).`:`Invalid quote value "${getCell(row,'value')}" (must be a non-negative number).`);
    }

    const status = parseStatus(rawStatus);
    if (!status) {
      reasons.push(`Invalid status "${rawStatus}" (allowed: open, replied, won, lost).`);
    }

    const consent = parseConsent(rawConsent);
    if (consent === null) {
      reasons.push(`Invalid consent "${rawConsent}" (expected yes/no or true/false).`);
    }

    if(pilot&&consent===true&&!email)reasons.push('Email follow-up permission requires a valid email address.');
    const preferredChannel = parsePreferredChannel(rawChannel);
    if (!preferredChannel) {
      reasons.push(`Invalid preferred channel "${rawChannel}" (allowed: email, sms, auto).`);
    }

    if (reasons.length > 0 || !status || consent === null || !preferredChannel) {
      errors.push({ row: rowNum, name: name || '(unnamed)', reasons });
      continue;
    }

    const dedupKey = buildDedupKey(email, phone, quoteDate, service);
    const duplicate=isPilot(db) ? findDuplicateQuote(db,businessId,email,phone,quoteDate,service) : undefined;
    const existing=(duplicate ? db.prepare('SELECT * FROM quotes WHERE id=? AND business_id=?').get(duplicate.id,businessId) : findExistingStmt.get(businessId, dedupKey)) as any;
    if (isPilot(db) && existing && !duplicate) {
      errors.push({row:rowNum,name,reasons:['A historic duplicate key conflicts with this contact. Review the existing quote before importing.']});
      continue;
    }

    if (existing) {
      const nextStatus: QuoteStatus =
        existing.status !== 'open' && status === 'open' ? existing.status : status;

      // A stale spreadsheet must never grant permission that is not present
      // on the current record, or carry permission over a changed contact.
      const emailNext=email??existing.email,phoneNext=phone??existing.phone;
      const nextConsent=consent&&(!pilot||(existing.consent===1&&emailNext===existing.email&&phoneNext===existing.phone));
      if(pilot&&consent&&!nextConsent)warnings.push({row:rowNum,name,reasons:['Email permission kept off. Review and document fresh permission on the individual quote before enabling it.']});
      updateStmt.run(
        name,
        phoneNext,
        emailNext,
        service,
        value,
        nextStatus,
        nextConsent ? 1 : 0,
        preferredChannel,
        nowIso,
        existing.id,
        businessId
      );

      logQuoteEvent(
        db,
        businessId,
        existing.id,
        'csv_updated',
        'Updated via CSV re-import (follow-up progress preserved)',
        nowIso,
        existing.status !== status && nextStatus === existing.status
          ? `Kept existing status "${existing.status}" instead of reverting to "${status}".`
          : null
      );
      updated++;
    } else {
      const info = insertStmt.run(
        businessId,
        name,
        phone,
        email,
        service,
        quoteDate,
        value,
        status,
        consent ? 1 : 0,
        preferredChannel,
        dedupKey,
        nowIso,
        nowIso
      );
      const quoteId = Number(info.lastInsertRowid);
      logQuoteEvent(
        db,
        businessId,
        quoteId,
        'csv_imported',
        `Imported from CSV (${status}, consent: ${consent ? 'yes' : 'no'}, preferred: ${preferredChannel})`,
        nowIso
      );
      if(!options.preview)triggerWorkflowsForEvent(db, {
        businessId,
        trigger: 'quote_ingested',
        quoteId,
        summary: `CSV quote "${name}" (${service}, value ${value}) validated and queued.`,
        context: { name, service, value, status, consent },
      });
      if (!options.preview&&isPilot(db)) fireQuoteWorkflow(db,businessId,quoteId,'quote_created');
      inserted++;
    }
  }

  return {
    totalRows: dataRows.length,
    inserted,
    updated,
    rejected: errors.length,
    errors,
    ...(warnings.length?{warnings}:{}),
  };
}
