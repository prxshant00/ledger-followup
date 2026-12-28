import type {
  AutoReplyAction,
  AutoReplyRule,
  AutoReplyTestResult,
  Business,
  ConversationMessage,
  MessageChannel,
  ProcessInboundReplyResult,
  Quote,
} from '../shared/types.js';
import type { AppDatabase } from './db.js';
import {
  createAlert,
  ensureBusinessAutomationConfig,
  logConversationMessage,
  logQuoteEvent,
} from './db.js';
import { dispatchN8nWebhook } from './n8n.js';
import { broadcastIntegrationEvent } from './integrations.js';
import { triggerWorkflowsForEvent } from './workflowEngine.js';
import { applyStopOptOut, isPersonSuppressed, mapBusinessRow, mapQuoteRow } from './scheduler.js';
import { renderCustomReplyTemplate } from './templates.js';
import { getNow, getNowIso } from './time.js';

export function mapAutoReplyRuleRow(row: any): AutoReplyRule {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    priority: row.priority,
    matchType: row.match_type,
    pattern: row.pattern,
    action: row.action,
    replySubject: row.reply_subject ?? '',
    replyTemplate: row.reply_template ?? '',
    channelMode: row.channel_mode ?? 'same',
    isActive: row.is_active === 1,
    hitCount: row.hit_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapConversationMessageRow(row: any): ConversationMessage {
  return {
    id: row.id,
    businessId: row.business_id,
    quoteId: row.quote_id,
    direction: row.direction,
    channel: row.channel,
    sender: row.sender,
    recipient: row.recipient,
    subject: row.subject ?? null,
    body: row.body,
    matchedRuleId: row.matched_rule_id ?? null,
    matchedRuleName: row.matched_rule_name ?? null,
    deliveryMode: row.delivery_mode ?? 'mock',
    status: row.status,
    createdAt: row.created_at,
  };
}

export function isStopKeywordMessage(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  if (/^(stop|stopall|unsubscribe|cancel\s+messages|opt\s*-?\s*out)\b[.!?\s]*$/i.test(cleaned)) {
    return true;
  }
  return /\bstop\b/i.test(cleaned) && cleaned.length <= 20;
}

export function matchesAutoReplyRule(rule: Pick<AutoReplyRule, 'matchType' | 'pattern'>, text: string): boolean {
  const normalizedText = text.trim().toLowerCase();
  const pattern = rule.pattern.trim();
  if (!pattern || !normalizedText) return false;

  switch (rule.matchType) {
    case 'exact':
      return normalizedText === pattern.toLowerCase();
    case 'contains':
      return normalizedText.includes(pattern.toLowerCase());
    case 'keywords_any': {
      const terms = pattern
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      return terms.some((t) => normalizedText.includes(t));
    }
    case 'keywords_all': {
      const terms = pattern
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      return terms.length > 0 && terms.every((t) => normalizedText.includes(t));
    }
    case 'regex': {
      try {
        const re = new RegExp(pattern, 'i');
        return re.test(text);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

export function pickReplyChannel(
  quote: Pick<Quote, 'email' | 'phone' | 'preferredChannel'>,
  inboundChannel: MessageChannel,
  channelMode: AutoReplyRule['channelMode']
): { channel: MessageChannel; recipient: string } {
  const fallback = (ch: MessageChannel) => {
    if (ch === 'email' && quote.email) return { channel: 'email' as const, recipient: quote.email };
    if (ch === 'sms' && quote.phone) return { channel: 'sms' as const, recipient: quote.phone };
    if (quote.email) return { channel: 'email' as const, recipient: quote.email };
    if (quote.phone) return { channel: 'sms' as const, recipient: quote.phone };
    return { channel: inboundChannel, recipient: quote.email ?? quote.phone ?? 'unknown' };
  };

  if (channelMode === 'email') return fallback('email');
  if (channelMode === 'sms') return fallback('sms');
  if (channelMode === 'preferred') {
    const pref = quote.preferredChannel === 'sms' ? 'sms' : 'email';
    return fallback(pref);
  }
  return fallback(inboundChannel);
}

export function listAutoReplyRules(db: AppDatabase, businessId: number): AutoReplyRule[] {
  const rows = db
    .prepare('SELECT * FROM auto_reply_rules WHERE business_id = ? ORDER BY priority ASC, id ASC')
    .all(businessId) as any[];
  return rows.map(mapAutoReplyRuleRow);
}

export function testAutoReplyMatch(
  db: AppDatabase,
  businessId: number,
  params: {
    message: string;
    channel?: MessageChannel;
    sampleQuote?: { name?: string; service?: string; value?: number; email?: string | null; phone?: string | null };
  }
): AutoReplyTestResult {
  const bizRow = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId) as any;
  if (!bizRow) throw new Error('Business not found.');
  const business: Business = mapBusinessRow(bizRow);
  const channel: MessageChannel = params.channel === 'sms' ? 'sms' : 'email';
  const sampleQuote = {
    name: params.sampleQuote?.name ?? 'Aarav Mehta',
    service: params.sampleQuote?.service ?? 'Full Home Repainting',
    value: params.sampleQuote?.value ?? 48000,
    email: params.sampleQuote?.email ?? 'aarav@example.com',
    phone: params.sampleQuote?.phone ?? '+919820112233',
    preferredChannel: 'auto' as const,
  };

  if (isStopKeywordMessage(params.message)) {
    return {
      matched: true,
      isStopOverride: true,
      rule: null,
      action: 'stop_opt_out',
      channel,
      renderedSubject: null,
      renderedBody: '',
      validationErrors: [],
      reason: 'STOP opt-out keyword always takes top priority and blocks all future messages from this business.',
    };
  }

  const rules = listAutoReplyRules(db, businessId).filter((r) => r.isActive);
  const matched = rules.find((r) => matchesAutoReplyRule(r, params.message)) ?? null;

  if (!matched) {
    return {
      matched: false,
      isStopOverride: false,
      rule: null,
      action: 'none',
      channel,
      renderedSubject: null,
      renderedBody: '',
      validationErrors: [],
      reason: 'No active auto-reply rule matched. Quote will be marked replied and an alert will be raised for manual follow-up.',
    };
  }

  const picked = pickReplyChannel(sampleQuote, channel, matched.channelMode);
  if (!matched.replyTemplate.trim()) {
    return {
      matched: true,
      isStopOverride: false,
      rule: matched,
      action: matched.action,
      channel: picked.channel,
      renderedSubject: null,
      renderedBody: '',
      validationErrors: [],
      reason: `Matched "${matched.name}" (action: ${matched.action}; no reply text configured).`,
    };
  }

  const rendered = renderCustomReplyTemplate(
    business,
    sampleQuote,
    picked.channel,
    matched.replySubject,
    matched.replyTemplate
  );

  return {
    matched: true,
    isStopOverride: false,
    rule: matched,
    action: matched.action,
    channel: picked.channel,
    renderedSubject: rendered.subject,
    renderedBody: rendered.body,
    validationErrors: rendered.errors,
    reason: rendered.ok
      ? `Matched "${matched.name}" (priority ${matched.priority}) -> action: ${matched.action}`
      : `Matched "${matched.name}", but reply is blocked by template validation.`,
  };
}

function getAlertTypeForAction(action: AutoReplyAction): 'reply_received' | 'escalation' {
  return action === 'escalate_alert' ? 'escalation' : 'reply_received';
}

export async function processInboundReply(
  db: AppDatabase,
  params: {
    businessId: number;
    quoteId: number;
    message: string;
    channel?: MessageChannel;
    source?: 'ui_simulator' | 'n8n_webhook';
    dispatchAsync?: boolean;
  }
): Promise<ProcessInboundReplyResult> {
  const bizRow = db.prepare('SELECT * FROM businesses WHERE id = ?').get(params.businessId) as any;
  if (!bizRow) throw new Error('Business not found.');
  const quoteRow = db
    .prepare('SELECT * FROM quotes WHERE id = ? AND business_id = ?')
    .get(params.quoteId, params.businessId) as any;
  if (!quoteRow) throw new Error('Quote not found.');

  const business = mapBusinessRow(bizRow);
  const quote = mapQuoteRow(quoteRow);
  const automation = ensureBusinessAutomationConfig(db, params.businessId);
  const now = getNow(db);
  const nowIso = now.toISOString();
  const cleanMessage = params.message.trim() || 'Thanks, please call me back.';
  const inboundChannel: MessageChannel =
    params.channel ?? (quote.preferredChannel === 'sms' && quote.phone ? 'sms' : quote.email ? 'email' : 'sms');
  const senderContact = inboundChannel === 'sms' ? quote.phone ?? quote.name : quote.email ?? quote.name;
  const recipientContact = inboundChannel === 'sms' ? business.name : business.ownerEmail || business.name;

  // 1. Always record the inbound customer message in the thread
  const inboundMsgId = logConversationMessage(db, {
    businessId: params.businessId,
    quoteId: params.quoteId,
    direction: 'inbound_reply',
    channel: inboundChannel,
    sender: senderContact,
    recipient: recipientContact,
    subject: inboundChannel === 'email' ? `Re: ${quote.service}` : null,
    body: cleanMessage,
    deliveryMode: params.source === 'n8n_webhook' ? 'n8n_callback' : 'mock',
    status: 'received',
    createdAt: nowIso,
  });

  db.prepare('UPDATE quotes SET last_reply_at = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
    nowIso,
    nowIso,
    quote.id,
    business.id
  );

  const getInbound = () =>
    mapConversationMessageRow(db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(inboundMsgId));
  const getFreshQuote = () =>
    mapQuoteRow(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quote.id));

  // 2. STOP always overrides everything (highest safety rule)
  if (isStopKeywordMessage(cleanMessage)) {
    applyStopOptOut(db, business.id, quote.id, cleanMessage, nowIso);
    if (automation.n8nEnabled && automation.n8nAlertUrl) {
      await dispatchN8nWebhook(db, {
        businessId: business.id,
        quoteId: quote.id,
        eventType: 'alert_dispatch',
        targetUrl: automation.n8nAlertUrl,
        payload: {
          event: 'opt_out',
          business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
          quote: { id: quote.id, name: quote.name, email: quote.email, phone: quote.phone, service: quote.service },
          message: cleanMessage,
          at: nowIso,
        },
        forceSend: true,
      });
    }
    return {
      optOut: true,
      quote: getFreshQuote(),
      inboundMessage: getInbound(),
      autoReplySent: false,
      autoReplyMessage: null,
      matchedRule: null,
      autoReplyReason: 'STOP opt-out received — blocked all future messages from this business to this contact.',
    };
  }

  // 3. Check if already suppressed
  if (isPersonSuppressed(db, business.id, quote.email, quote.phone)) {
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'reply_received',
      'Reply received from opted-out contact (auto-reply suppressed)',
      nowIso,
      cleanMessage
    );
    createAlert(
      db,
      business.id,
      quote.id,
      'reply_received',
      `Reply from ${quote.name} (opted out)`,
      `"${cleanMessage}" — No auto-reply sent because contact is on the STOP list.`,
      nowIso
    );
    return {
      optOut: true,
      quote: getFreshQuote(),
      inboundMessage: getInbound(),
      autoReplySent: false,
      autoReplyMessage: null,
      matchedRule: null,
      autoReplyReason: 'Contact is on the STOP suppression list; no auto-reply sent.',
    };
  }

  // 4. Evaluate auto-reply rules if enabled
  let matchedRule: AutoReplyRule | null = null;
  let autoReplyReason = 'Auto-reply engine is disabled for this business.';

  if (automation.autoReplyEnabled) {
    const activeRules = listAutoReplyRules(db, business.id).filter((r) => r.isActive);
    matchedRule = activeRules.find((r) => matchesAutoReplyRule(r, cleanMessage)) ?? null;
    if (!matchedRule) {
      autoReplyReason = 'No active auto-reply rule matched this message.';
    }
  }

  // No rule matched -> standard reply behavior (stop follow-ups & raise alert)
  if (!matchedRule) {
    db.prepare(`UPDATE quotes SET status = 'replied', updated_at = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      quote.id,
      business.id
    );
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'reply_received',
      'Reply received — follow-ups stopped',
      nowIso,
      cleanMessage
    );
    createAlert(
      db,
      business.id,
      quote.id,
      'reply_received',
      `Reply from ${quote.name}`,
      `"${cleanMessage}" — Follow-ups stopped automatically. ${autoReplyReason}`,
      nowIso
    );
    if (automation.n8nEnabled && automation.n8nAlertUrl) {
      await dispatchN8nWebhook(db, {
        businessId: business.id,
        quoteId: quote.id,
        eventType: 'alert_dispatch',
        targetUrl: automation.n8nAlertUrl,
        payload: {
          event: 'reply_received',
          business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
          quote: { id: quote.id, name: quote.name, service: quote.service, value: quote.value },
          message: cleanMessage,
          at: nowIso,
        },
        forceSend: true,
      });
    }
    return {
      optOut: false,
      quote: getFreshQuote(),
      inboundMessage: getInbound(),
      autoReplySent: false,
      autoReplyMessage: null,
      matchedRule: null,
      autoReplyReason,
    };
  }

  // Increment hit count on matched rule
  db.prepare('UPDATE auto_reply_rules SET hit_count = hit_count + 1, updated_at = ? WHERE id = ?').run(
    nowIso,
    matchedRule.id
  );

  // Rule action: STOP opt-out
  if (matchedRule.action === 'stop_opt_out') {
    applyStopOptOut(db, business.id, quote.id, cleanMessage, nowIso);
    return {
      optOut: true,
      quote: getFreshQuote(),
      inboundMessage: getInbound(),
      autoReplySent: false,
      autoReplyMessage: null,
      matchedRule,
      autoReplyReason: `Matched rule "${matchedRule.name}" -> applied STOP opt-out.`,
    };
  }

  // Update quote status based on matched rule action
  if (matchedRule.action === 'mark_won') {
    db.prepare(`UPDATE quotes SET status = 'won', updated_at = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      quote.id,
      business.id
    );
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'status_won',
      `Auto-marked WON by rule "${matchedRule.name}"`,
      nowIso,
      cleanMessage
    );
  } else if (matchedRule.action === 'mark_lost') {
    db.prepare(`UPDATE quotes SET status = 'lost', updated_at = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      quote.id,
      business.id
    );
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'status_lost',
      `Auto-marked LOST by rule "${matchedRule.name}"`,
      nowIso,
      cleanMessage
    );
  } else if (matchedRule.action === 'auto_reply_keep_open') {
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'reply_received',
      `Reply matched "${matchedRule.name}" (quote kept open)`,
      nowIso,
      cleanMessage
    );
  } else {
    // auto_reply_and_stop | escalate_alert
    db.prepare(`UPDATE quotes SET status = 'replied', updated_at = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      quote.id,
      business.id
    );
    logQuoteEvent(
      db,
      business.id,
      quote.id,
      'reply_received',
      `Reply matched "${matchedRule.name}" — follow-ups stopped`,
      nowIso,
      cleanMessage
    );
  }

  // Check anti-loop safeguards before sending outbound auto-reply
  let autoReplySent = false;
  let autoReplyMessage: ConversationMessage | null = null;
  const freshBeforeSend = getFreshQuote();
  const maxPerQuote = Math.max(1, automation.autoReplyMaxPerQuote || 3);
  const cooldownMs = Math.max(0, automation.autoReplyCooldownMinutes || 0) * 60_000;
  const inCooldown =
    freshBeforeSend.lastAutoReplyAt &&
    cooldownMs > 0 &&
    now.getTime() - new Date(freshBeforeSend.lastAutoReplyAt).getTime() < cooldownMs;

  if (!matchedRule.replyTemplate.trim()) {
    autoReplyReason = `Matched "${matchedRule.name}" (${matchedRule.action}), with no reply template to send.`;
  } else if (freshBeforeSend.autoRepliesSent >= maxPerQuote) {
    autoReplyReason = `Matched "${matchedRule.name}", but auto-reply cap reached (${freshBeforeSend.autoRepliesSent}/${maxPerQuote}).`;
    logQuoteEvent(db, business.id, quote.id, 'auto_reply_blocked', autoReplyReason, nowIso);
  } else if (inCooldown) {
    autoReplyReason = `Matched "${matchedRule.name}", but skipped auto-reply due to ${automation.autoReplyCooldownMinutes}-min cooldown.`;
    logQuoteEvent(db, business.id, quote.id, 'auto_reply_blocked', autoReplyReason, nowIso);
  } else {
    const picked = pickReplyChannel(quote, inboundChannel, matchedRule.channelMode);
    const rendered = renderCustomReplyTemplate(
      business,
      quote,
      picked.channel,
      matchedRule.replySubject,
      matchedRule.replyTemplate
    );

    if (!rendered.ok) {
      autoReplyReason = `Matched "${matchedRule.name}", but auto-reply blocked: ${rendered.errors.join(' ')}`;
      logQuoteEvent(db, business.id, quote.id, 'auto_reply_blocked', autoReplyReason, nowIso);
    } else {
      const targetUrl = automation.n8nAutoReplyUrl || automation.n8nOutboundUrl;
      const dispatchRes = await dispatchN8nWebhook(db, {
        businessId: business.id,
        quoteId: quote.id,
        eventType: 'auto_reply_dispatch',
        targetUrl,
        payload: {
          event: 'auto_reply',
          business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
          quote: { id: quote.id, name: quote.name, service: quote.service, value: quote.value },
          rule: { id: matchedRule.id, name: matchedRule.name, action: matchedRule.action },
          channel: picked.channel,
          recipient: picked.recipient,
          subject: rendered.subject,
          body: rendered.body,
          at: nowIso,
        },
      });

      const sendStatus = dispatchRes.ok ? 'sent' : 'failed';
      const deliveryMode = automation.n8nEnabled && automation.deliveryMode === 'n8n' ? 'n8n' : 'mock';
      const outMsgId = logConversationMessage(db, {
        businessId: business.id,
        quoteId: quote.id,
        direction: 'outbound_auto_reply',
        channel: picked.channel,
        sender: picked.channel === 'email' ? business.ownerEmail || business.name : business.name,
        recipient: picked.recipient,
        subject: rendered.subject,
        body: rendered.body,
        matchedRuleId: matchedRule.id,
        deliveryMode,
        status: sendStatus,
        createdAt: nowIso,
      });

      if (dispatchRes.ok) {
        autoReplySent = true;
        db.prepare(`
          UPDATE quotes
          SET auto_replies_sent = auto_replies_sent + 1, last_auto_reply_at = ?, updated_at = ?
          WHERE id = ? AND business_id = ?
        `).run(nowIso, nowIso, quote.id, business.id);
        logQuoteEvent(
          db,
          business.id,
          quote.id,
          'auto_reply_sent',
          `Auto-reply sent via ${picked.channel} (rule: "${matchedRule.name}")`,
          nowIso,
          rendered.body
        );
        autoReplyReason = `Matched "${matchedRule.name}" -> auto-reply sent via ${picked.channel} (${deliveryMode}).`;
      } else {
        autoReplyReason = `Matched "${matchedRule.name}", but n8n dispatch failed: ${dispatchRes.errorMessage}`;
        createAlert(
          db,
          business.id,
          quote.id,
          'send_failed',
          `Auto-reply webhook failed for ${quote.name}`,
          autoReplyReason,
          nowIso
        );
      }

      const row = db
        .prepare(`
          SELECT cm.*, r.name AS matched_rule_name
          FROM conversation_messages cm
          LEFT JOIN auto_reply_rules r ON r.id = cm.matched_rule_id
          WHERE cm.id = ?
        `)
        .get(outMsgId);
      autoReplyMessage = mapConversationMessageRow(row);
    }
  }

  // Raise owner alert for replies/escalations/wins
  const alertTitle =
    matchedRule.action === 'escalate_alert'
      ? `URGENT escalation: ${quote.name}`
      : matchedRule.action === 'mark_won'
      ? `Quote WON via reply: ${quote.name}`
      : `Reply from ${quote.name} (Rule: ${matchedRule.name})`;

  createAlert(
    db,
    business.id,
    quote.id,
    getAlertTypeForAction(matchedRule.action),
    alertTitle,
    `"${cleanMessage}" — ${autoReplyReason}`,
    nowIso
  );

  triggerWorkflowsForEvent(db, {
    businessId: business.id,
    trigger: 'inbound_reply',
    quoteId: quote.id,
    summary: `${quote.name} replied -> ${autoReplyReason}`,
    context: { service: quote.service, value: quote.value, message: cleanMessage, status: getFreshQuote().status },
  });
  triggerWorkflowsForEvent(db, {
    businessId: business.id,
    trigger: 'alert_created',
    quoteId: quote.id,
    summary: alertTitle,
    context: { service: quote.service, value: quote.value, type: getAlertTypeForAction(matchedRule.action) },
  });
  if (matchedRule.action === 'mark_won') {
    triggerWorkflowsForEvent(db, {
      businessId: business.id,
      trigger: 'quote_won',
      quoteId: quote.id,
      summary: `${quote.name} marked WON via auto-reply rule (${quote.value}).`,
      context: { service: quote.service, value: quote.value, status: 'won' },
    });
    void broadcastIntegrationEvent(
      db,
      business.id,
      'quote_won',
      {
        business_id: business.id,
        business_name: business.name,
        quote_id: quote.id,
        customer_name: quote.name,
        customer_email: quote.email,
        customer_phone: quote.phone,
        service: quote.service,
        value: quote.value,
        status: 'won',
        reply_text: cleanMessage,
      },
      quote.id
    );
  }

  void broadcastIntegrationEvent(
    db,
    business.id,
    'inbound_reply',
    {
      business_id: business.id,
      business_name: business.name,
      quote_id: quote.id,
      customer_name: quote.name,
      customer_email: quote.email,
      customer_phone: quote.phone,
      service: quote.service,
      value: quote.value,
      status: getFreshQuote().status,
      channel: inboundChannel,
      reply_text: cleanMessage,
      matched_rule: matchedRule.name,
      auto_reply_sent: autoReplySent,
    },
    quote.id
  );
  if (autoReplySent && autoReplyMessage) {
    void broadcastIntegrationEvent(
      db,
      business.id,
      'auto_reply_sent',
      {
        business_id: business.id,
        business_name: business.name,
        quote_id: quote.id,
        customer_name: quote.name,
        service: quote.service,
        channel: autoReplyMessage.channel,
        recipient: autoReplyMessage.recipient,
        subject: autoReplyMessage.subject,
        message_body: autoReplyMessage.body,
        matched_rule: matchedRule.name,
      },
      quote.id
    );
  }

  if (automation.n8nEnabled && automation.n8nAlertUrl) {
    await dispatchN8nWebhook(db, {
      businessId: business.id,
      quoteId: quote.id,
      eventType: 'alert_dispatch',
      targetUrl: automation.n8nAlertUrl,
      payload: {
        event: getAlertTypeForAction(matchedRule.action),
        business: { id: business.id, name: business.name, ownerEmail: business.ownerEmail },
        quote: { id: quote.id, name: quote.name, service: quote.service, value: quote.value },
        rule: { id: matchedRule.id, name: matchedRule.name, action: matchedRule.action },
        message: cleanMessage,
        autoReplySent,
        autoReplyReason,
        at: nowIso,
      },
      forceSend: true,
    });
  }

  return {
    optOut: false,
    quote: getFreshQuote(),
    inboundMessage: getInbound(),
    autoReplySent,
    autoReplyMessage,
    matchedRule,
    autoReplyReason,
  };
}
