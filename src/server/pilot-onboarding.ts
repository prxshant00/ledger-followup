import type { AppDatabase } from './db.js';
import { digest, iso, randomToken } from './pilot-core.js';
import { createLead } from './pilot-leads.js';
import { logQuoteEvent } from './db.js';
import { addDaysToDateString,getLocalDateAndTime,isValidTimeZone } from './time.js';
import {
  createVisualWorkflow,
  initVisualWorkflows,
  listVisualWorkflows,
} from './pilot-workflows.js';

export interface IndustryBlueprint {
  id: string;
  name: string;
  services: string;
  tone: string;
  sendingHoursStart: string;
  sendingHoursEnd: string;
  dailyCap: number;
  followUpDays: number[];
  minGapDays: number;
  highValueThreshold: number;
  emailSubject: string;
  emailBody: string;
  smsBody: string;
  sampleLead: {
    name: string;
    phone: string;
    service: string;
    details: string;
    location: string;
  };
}

export const INDUSTRY_BLUEPRINTS: IndustryBlueprint[] = [
  {
    id: 'plumbing_heating',
    name: 'Plumbing & Heating',
    services: 'Boiler repair, annual servicing, emergency leaks',
    tone: 'friendly',
    sendingHoursStart: '09:00',
    sendingHoursEnd: '18:00',
    dailyCap: 25,
    followUpDays: [2, 5, 14],
    minGapDays: 2,
    highValueThreshold: 500,
    emailSubject: 'Quick check-in on your {service} quote',
    emailBody:
      'Hi {name}, just checking if you had any questions about your {service} quote from {businessName}. Reply anytime if you would like to book a slot.',
    smsBody: 'Hi {name}, quick check-in on your {service} quote from {businessName}.',
    sampleLead: {
      name: 'Demo Caller',
      phone: '07700900111',
      service: 'Boiler repair',
      details: 'Sample missed call — boiler pressure dropping.',
      location: 'SW15',
    },
  },
  {
    id: 'roofing_exterior',
    name: 'Roofing & Exterior',
    services: 'Roof repairs, flat roofing, guttering',
    tone: 'professional',
    sendingHoursStart: '08:30',
    sendingHoursEnd: '17:30',
    dailyCap: 20,
    followUpDays: [2, 6, 14],
    minGapDays: 2,
    highValueThreshold: 1200,
    emailSubject: 'Checking in on your {service} estimate',
    emailBody:
      'Hi {name}, following up on the {service} estimate sent by {businessName}. Let us know if you would like to review the scope or schedule the work.',
    smsBody: 'Hi {name}, checking in on your {service} estimate from {businessName}.',
    sampleLead: {
      name: 'Demo Homeowner',
      phone: '07700900222',
      service: 'Roof repair',
      details: 'Sample enquiry — loose tiles after heavy wind.',
      location: 'B15',
    },
  },
  {
    id: 'electrical_solar',
    name: 'Electrical & Solar',
    services: 'EV charger install, rewiring, fuse boards',
    tone: 'professional',
    sendingHoursStart: '09:00',
    sendingHoursEnd: '18:00',
    dailyCap: 25,
    followUpDays: [2, 5, 12],
    minGapDays: 2,
    highValueThreshold: 800,
    emailSubject: 'Any questions on your {service} quote?',
    emailBody:
      'Hi {name}, wanted to check if you had any questions about your {service} quote from {businessName}. Reply to confirm availability or tweak the spec.',
    smsBody: 'Hi {name}, quick follow-up on your {service} quote from {businessName}.',
    sampleLead: {
      name: 'Demo Client',
      phone: '07700900333',
      service: 'EV charger install',
      details: 'Sample enquiry — driveway home charger quote.',
      location: 'M20',
    },
  },
  {
    id: 'hvac_cooling',
    name: 'HVAC & Heat Pumps',
    services: 'AC installation, heat pumps, maintenance',
    tone: 'friendly',
    sendingHoursStart: '09:00',
    sendingHoursEnd: '17:30',
    dailyCap: 20,
    followUpDays: [3, 7, 14],
    minGapDays: 2,
    highValueThreshold: 1000,
    emailSubject: 'Following up on your {service} quote',
    emailBody:
      'Hi {name}, just following up on the {service} quote from {businessName}. Happy to walk through options or book a site visit when convenient.',
    smsBody: 'Hi {name}, following up on your {service} quote from {businessName}.',
    sampleLead: {
      name: 'Demo Enquiry',
      phone: '07700900444',
      service: 'AC installation',
      details: 'Sample enquiry — two-room split AC quote.',
      location: 'E14',
    },
  },
];

export function listBlueprints() {
  return INDUSTRY_BLUEPRINTS.map((bp) => ({
    id: bp.id,
    name: bp.name,
    services: bp.services,
    sendingHoursStart: bp.sendingHoursStart,
    sendingHoursEnd: bp.sendingHoursEnd,
    dailyCap: bp.dailyCap,
    followUpDays: bp.followUpDays,
    highValueThreshold: bp.highValueThreshold,
  }));
}

function seedStandardWorkflows(
  db: AppDatabase,
  businessId: number,
  businessName: string,
  highValueThreshold: number
) {
  const created: number[] = [];
  const defs = [
    {
      name: 'Missed Call Triage → Zapier',
      description: `Flags missed calls for ${businessName}, drafts a PII-redacted AI reply, and emits hot_lead.`,
      enabled: true,
      nodes: [
        { id: 't1', type: 'lead_created', label: 'New Enquiry', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: 'Source is Missed call', x: 320, y: 170, config: { field: 'source', operator: 'contains', value: 'missed call' } },
        { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 50, config: { hot: true } },
        { id: 'a2', type: 'ai_draft', label: 'AI Draft (Review Only)', x: 610, y: 190, config: { mode: 'note_only' } },
        { id: 'a3', type: 'emit_event', label: 'Emit to Zapier / n8n', x: 610, y: 330, config: { eventType: 'hot_lead' } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'a1', to: 'a2' },
        { id: 'e4', from: 'a2', to: 'a3' },
      ],
    },
    {
      name: 'High-Value Quote → Zapier/n8n',
      description: `Flags quotes >= £${highValueThreshold} and emits a signed hot_lead event.`,
      enabled: true,
      nodes: [
        { id: 't1', type: 'quote_created', label: 'New Quote', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: `Value ≥ £${highValueThreshold}`, x: 320, y: 170, config: { field: 'value', operator: 'gte', value: String(highValueThreshold) } },
        { id: 'a1', type: 'set_hot', label: 'Mark Priority', x: 610, y: 80, config: { hot: true } },
        { id: 'a2', type: 'emit_event', label: 'Send to Zapier / n8n', x: 610, y: 240, config: { eventType: 'hot_lead' } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'a1', to: 'a2' },
      ],
    },
    {
      name: 'Consent-Gated Follow-Up',
      description: 'Queues approval drafts only when email consent is recorded; phone-only gets a manual note.',
      enabled: true,
      nodes: [
        { id: 't1', type: 'follow_up_due', label: 'Follow-Up Due', x: 40, y: 170, config: {} },
        { id: 'c1', type: 'condition', label: 'Consent Recorded', x: 320, y: 170, config: { field: 'consent', operator: 'is_true', value: 'true' } },
        { id: 'a1', type: 'queue_approval', label: 'Queue for Approval', x: 610, y: 80, config: { subject: `Quick check-in from ${businessName}` } },
        { id: 'a2', type: 'add_note', label: 'Manual Callback Note', x: 610, y: 250, config: { note: 'No email consent — follow up by phone manually.' } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'c1', to: 'a2', branch: 'false' },
      ],
    },
  ];
  for (const def of defs) {
    const r = createVisualWorkflow(db, businessId, def);
    if (r.status === 201) created.push((r.body as { id: number }).id);
  }
  return created;
}

export function provisionClient(db: AppDatabase, body: any) {
  initVisualWorkflows(db);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 160) {
    return { status: 400, body: { error: 'Client business name is required (max 160 chars).' } };
  }

  const ownerEmail = typeof body?.ownerEmail === 'string' ? body.ownerEmail.trim().slice(0, 254) : '';
  if (ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    return { status: 400, body: { error: 'Owner email format is invalid.' } };
  }

  const timeZone = typeof body?.timeZone === 'string' && body.timeZone.trim() ? body.timeZone.trim() : 'Europe/London';
  if(!isValidTimeZone(timeZone))return {status:400,body:{error:'Invalid time zone.'}};
  const cloneFromId = body?.cloneFromId ? Number(body.cloneFromId) : null;
  if(body?.includeSampleData!==undefined&&typeof body.includeSampleData!=='boolean')return {status:400,body:{error:'Sample workspace option must be boolean.'}};
  const includeSampleData = body?.includeSampleData===true&&!cloneFromId;
  const customServices = typeof body?.services === 'string' ? body.services.trim().slice(0, 300) : '';
  const thresholdOverride =
    body?.highValueThreshold !== undefined && Number.isFinite(Number(body.highValueThreshold))
      ? Math.max(0, Math.min(1_000_000, Number(body.highValueThreshold)))
      : null;

  const now = iso();
  let newBizId: number;
  let workflowCount = 0;
  let sourceLabel = '';

  if (cloneFromId) {
    if (!Number.isSafeInteger(cloneFromId) || cloneFromId <= 0) {
      return { status: 400, body: { error: 'Invalid source business ID.' } };
    }
    const sourceBiz = db.prepare('SELECT * FROM businesses WHERE id=?').get(cloneFromId) as any;
    if (!sourceBiz) return { status: 404, body: { error: 'Source business to clone was not found.' } };

    const inserted = db
      .prepare(
        'INSERT INTO businesses(name,services,tone,owner_email,time_zone,sending_hours_start,sending_hours_end,daily_cap,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      )
      .run(
        name,
        customServices || sourceBiz.services,
        sourceBiz.tone,
        ownerEmail,
        timeZone || sourceBiz.time_zone,
        sourceBiz.sending_hours_start,
        sourceBiz.sending_hours_end,
        sourceBiz.daily_cap,
        sourceBiz.follow_up_days_json,
        sourceBiz.min_gap_days,
        sourceBiz.email_subject_template,
        sourceBiz.email_body_template,
        sourceBiz.sms_body_template,
        now,
        now
      );
    newBizId = Number(inserted.lastInsertRowid);

    // Clone ONLY workflow definitions — zero customer PII, leads, quotes, suppressions, or secrets
    const sourceWfs = listVisualWorkflows(db, cloneFromId).workflows;
    for (const wf of sourceWfs) {
      const r = createVisualWorkflow(db, newBizId, {
        name: wf.name,
        description: wf.description,
        enabled: wf.enabled,
        nodes: wf.nodes,
        edges: wf.edges,
      });
      if (r.status === 201) workflowCount++;
    }
    sourceLabel = `Cloned from "${sourceBiz.name}"`;
  } else {
    const bpId = typeof body?.blueprintId === 'string' ? body.blueprintId : 'plumbing_heating';
    const bp = INDUSTRY_BLUEPRINTS.find((x) => x.id === bpId) ?? INDUSTRY_BLUEPRINTS[0];
    const threshold = thresholdOverride ?? bp.highValueThreshold;

    const inserted = db
      .prepare(
        'INSERT INTO businesses(name,services,tone,owner_email,time_zone,sending_hours_start,sending_hours_end,daily_cap,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      )
      .run(
        name,
        customServices || bp.services,
        bp.tone,
        includeSampleData?'':ownerEmail,
        timeZone,
        bp.sendingHoursStart,
        bp.sendingHoursEnd,
        bp.dailyCap,
        JSON.stringify(bp.followUpDays),
        bp.minGapDays,
        bp.emailSubject,
        bp.emailBody,
        bp.smsBody,
        now,
        now
      );
    newBizId = Number(inserted.lastInsertRowid);
    if(includeSampleData)db.prepare('UPDATE businesses SET is_sample=1 WHERE id=?').run(newBizId);
    workflowCount = seedStandardWorkflows(db, newBizId, name, threshold).length;
    sourceLabel = `Blueprint: ${bp.name}`;

    if (includeSampleData) {
      const sample = createLead(db, newBizId, {
        name: bp.sampleLead.name,
        phone: bp.sampleLead.phone,
        service: bp.sampleLead.service,
        source: 'Missed call',
        details: bp.sampleLead.details,
        location: bp.sampleLead.location,
        externalId: `sample-${newBizId}-${Date.now()}`,
        consent: false,
        hot: true,
        dueAt:new Date(Date.parse(now)-30*60000).toISOString(),
      });
      if (sample.status === 201) {
        const demoId=(sample.body as {id:number}).id;
        // Fictional, isolated history: deliberately show a waiting missed call.
        db.prepare('UPDATE pilot_leads SET created_at=?,callback_due_at=? WHERE business_id=? AND quote_id=?')
          .run(new Date(Date.parse(now)-45*60000).toISOString(),new Date(Date.parse(now)-15*60000).toISOString(),newBizId,demoId);
      }
      // Two realistic quote review cases without real contact details or consent.
      // Direct fixture insertion does not execute customer workflows or produce a
      // real-send record. Demo reports identify this workspace as fictional.
      const date=addDaysToDateString(getLocalDateAndTime(new Date(now),timeZone).dateStr,-Math.max(...bp.followUpDays,2)-1);
      const addQuote=db.prepare(`INSERT INTO quotes(business_id,name,email,service,quote_date,value,status,consent,preferred_channel,dedup_key,source,notes,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,0,'email',?,'Demo fixture','Fictional demonstration record — do not contact.',?,?)`);
      const open=Number(addQuote.run(newBizId,'Demo outstanding estimate','estimate@example.test',bp.sampleLead.service,date,1250,'open','demo:'+randomToken(),now,now).lastInsertRowid);
      const replied=Number(addQuote.run(newBizId,'Demo customer reply','reply@example.test',bp.sampleLead.service,date,750,'replied','demo:'+randomToken(),now,now).lastInsertRowid);
      logQuoteEvent(db,newBizId,open,'sample_seeded','Fictional outstanding estimate',now);
      logQuoteEvent(db,newBizId,replied,'sample_seeded','Fictional customer reply status',now);
    }
  }

  // Always start new clients safely in Test Mode with notifications enabled
  db.prepare(
    'INSERT INTO pilot_settings(business_id,live,notify_new,notify_due) VALUES (?,0,1,1) ON CONFLICT(business_id) DO NOTHING'
  ).run(newBizId);

  // Issue one fresh client-scoped API key (returned once, hashed at rest)
  const apiKey = 'ldg_' + randomToken();
  db.prepare('INSERT INTO pilot_keys(business_id,hash,created_at) VALUES (?,?,?)').run(
    newBizId,
    digest(apiKey),
    now
  );

  return {
    status: 201,
    body: {
      businessId: newBizId,
      name,
      sourceLabel,
      apiKey,
      workflowCount,
      live: false,
      sample:includeSampleData,
      endpoints: {
        leads: '/api/v1/leads',
        quotes: '/api/v1/quotes',
      },
    },
  };
}

/**
 * Exports a sanitized client configuration pack (zero secrets, zero customer PII)
 * suitable for handoffs, backups, or documenting a repeatable client build.
 */
export function exportOnboardingPack(db: AppDatabase, businessId: number) {
  initVisualWorkflows(db);
  const biz = db
    .prepare(
      'SELECT id,name,services,tone,time_zone,sending_hours_start,sending_hours_end,daily_cap,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template FROM businesses WHERE id=?'
    )
    .get(businessId) as any;
  if (!biz) return { status: 404, body: { error: 'Business not found.' } };

  const workflows = listVisualWorkflows(db, businessId).workflows.map((w) => ({
    name: w.name,
    description: w.description,
    enabled: w.enabled,
    nodes: w.nodes,
    edges: w.edges,
  }));

  return {
    status: 200,
    body: {
      schemaVersion: 1,
      exportedAt: iso(),
      client: {
        name: biz.name,
        services: biz.services,
        tone: biz.tone,
        timeZone: biz.time_zone,
        sendingHoursStart: biz.sending_hours_start,
        sendingHoursEnd: biz.sending_hours_end,
        dailyCap: biz.daily_cap,
        followUpDays: JSON.parse(biz.follow_up_days_json || '[2,5,14]'),
        minGapDays: biz.min_gap_days,
        templates: {
          emailSubject: biz.email_subject_template,
          emailBody: biz.email_body_template,
          smsBody: biz.sms_body_template,
        },
      },
      workflows,
      integration: {
        leadsEndpoint: '/api/v1/leads',
        quotesEndpoint: '/api/v1/quotes',
        authHeader: 'Authorization: Bearer ldg_REPLACE_WITH_CLIENT_KEY',
        idempotencyHeader: 'Idempotency-Key: source:<record_id>',
        webhookEvents: ['hot_lead', 'reply', 'failed_send', 'won', 'follow_up_scheduled', 'follow_up_due'],
      },
    },
  };
}
