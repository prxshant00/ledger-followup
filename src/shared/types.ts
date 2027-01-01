export type QuoteStatus = 'open' | 'replied' | 'won' | 'lost';
export type ChannelPreference = 'email' | 'sms' | 'auto';
export type MessageChannel = 'email' | 'sms';
export type OutboxStatus = 'sent' | 'failed' | 'retrying' | 'blocked';
export type OutboxMessageType = 'followup' | 'auto_reply' | 'manual';
export type DeliveryMode = 'mock' | 'n8n';
export type AlertType = 'new_enquiry' | 'follow_up_due' | 'reply_received' | 'send_failed' | 'opt_out' | 'escalation';

export type AutoReplyMatchType = 'contains' | 'keywords_any' | 'keywords_all' | 'exact' | 'regex';
export type AutoReplyAction =
  | 'auto_reply_and_stop'
  | 'auto_reply_keep_open'
  | 'mark_won'
  | 'mark_lost'
  | 'stop_opt_out'
  | 'escalate_alert';
export type AutoReplyChannelMode = 'same' | 'preferred' | 'email' | 'sms';

export type ConversationDirection =
  | 'outbound_followup'
  | 'inbound_reply'
  | 'outbound_auto_reply'
  | 'outbound_manual';

export interface BusinessTemplates {
  emailSubject: string;
  emailBody: string;
  smsBody: string;
  emailOptOut: string;
  smsOptOut: string;
}

export interface FollowUpStepConfig {
  id: number;
  businessId: number;
  stepNumber: number;
  delayDays: number;
  emailSubject: string;
  emailBody: string;
  smsBody: string;
  createdAt: string;
  updatedAt: string;
}

export interface Business {
  id: number;
  name: string;
  services: string;
  tone: string;
  ownerEmail: string;
  timeZone: string;
  sendingHoursStart: string; // HH:MM
  sendingHoursEnd: string;   // HH:MM
  dailyCap: number;
  followUpDays: number[];
  minGapDays: number;
  templates: BusinessTemplates;
  isPaused: boolean;
  mockFailNextCount: number;
  mockFailMode: boolean;
  maxRetries: number;
  retryDelayMinutes: number;
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Quote {
  id: number;
  businessId: number;
  name: string;
  phone: string | null;
  email: string | null;
  service: string;
  quoteDate: string; // YYYY-MM-DD
  value: number;
  status: QuoteStatus;
  consent: boolean;
  preferredChannel: ChannelPreference;
  dedupKey: string;
  notes: string;
  externalId: string | null;
  source: string;
  lastSentAt: string | null;
  lastSentStep: number | null;
  lastReplyAt: string | null;
  autoRepliesSent: number;
  lastAutoReplyAt: string | null;
  isSuppressed?: boolean;
  sentCount?: number;
  messageCount?: number;
  nextStepDue?: number | null;
  nextStepDate?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutboxMessage {
  id: number;
  businessId: number;
  quoteId: number;
  quoteName?: string;
  stepNumber: number | null;
  messageType: OutboxMessageType;
  deliveryMode: DeliveryMode | 'resend' | 'smtp';
  channel: MessageChannel;
  recipient: string;
  subject: string | null;
  body: string;
  status: OutboxStatus;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  errorReason: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: number;
  businessId: number;
  quoteId: number;
  direction: ConversationDirection;
  channel: MessageChannel;
  sender: string;
  recipient: string;
  subject: string | null;
  body: string;
  matchedRuleId: number | null;
  matchedRuleName?: string | null;
  deliveryMode: string;
  status: 'sent' | 'received' | 'failed' | 'blocked';
  createdAt: string;
}

export interface ConversationThreadSummary {
  quoteId: number;
  quoteName: string;
  service: string;
  status: QuoteStatus;
  email: string | null;
  phone: string | null;
  preferredChannel: ChannelPreference;
  value: number;
  consent: boolean;
  isSuppressed: boolean;
  autoRepliesSent: number;
  messageCount: number;
  lastMessageAt: string;
  lastMessageDirection: ConversationDirection;
  lastMessagePreview: string;
}

export interface AutoReplyRule {
  id: number;
  businessId: number;
  name: string;
  priority: number;
  matchType: AutoReplyMatchType;
  pattern: string;
  action: AutoReplyAction;
  replyTemplate: string;
  replySubject: string;
  channelMode: AutoReplyChannelMode;
  isActive: boolean;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AutoReplyTestResult {
  matched: boolean;
  isStopOverride: boolean;
  rule: AutoReplyRule | null;
  action: AutoReplyAction | 'stop_opt_out' | 'none';
  channel: MessageChannel;
  renderedSubject: string | null;
  renderedBody: string;
  validationErrors: string[];
  reason: string;
}

export interface BusinessAutomationConfig {
  businessId: number;
  n8nEnabled: boolean;
  deliveryMode: DeliveryMode;
  n8nOutboundUrl: string;
  n8nAlertUrl: string;
  n8nAutoReplyUrl: string;
  n8nInboundSecret: string;
  n8nTimeoutMs: number;
  autoReplyEnabled: boolean;
  autoReplyCooldownMinutes: number;
  autoReplyMaxPerQuote: number;
  updatedAt: string;
}

export interface AutomationLogItem {
  id: number;
  businessId: number;
  quoteId: number | null;
  quoteName?: string | null;
  direction: 'outbound' | 'inbound';
  eventType: string;
  targetUrl: string | null;
  requestPayloadJson: string;
  responseStatus: number | null;
  responseBody: string | null;
  latencyMs: number | null;
  status: 'delivered' | 'failed' | 'simulated' | 'rejected';
  errorMessage: string | null;
  createdAt: string;
}

export interface N8nWorkflowMeta {
  id: string;
  filename: string;
  name: string;
  description: string;
  triggerType: string;
  direction: 'Ledger -> n8n' | 'n8n -> Ledger' | 'Bidirectional';
}

export interface QuoteEvent {
  id: number;
  businessId: number;
  quoteId: number;
  eventType: string;
  summary: string;
  details: string | null;
  createdAt: string;
}

export interface AlertItem {
  id: number;
  businessId: number;
  quoteId: number | null;
  quoteName?: string | null;
  type: AlertType;
  title: string;
  message: string;
  isResolved: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SuppressionItem {
  id: number;
  businessId: number;
  contactType: 'email' | 'phone';
  contactValue: string;
  reason: string;
  createdAt: string;
}

export interface CsvImportRowError {
  row: number;
  name: string;
  reasons: string[];
}

export interface CsvImportResult {
  totalRows: number;
  inserted: number;
  updated: number;
  rejected: number;
  errors: CsvImportRowError[];
  warnings?:CsvImportRowError[];
}

export interface DashboardMetrics {
  businessId: number;
  currentTime: string;
  currentLocalDate: string;
  currentLocalTime: string;
  inSendingHours: boolean;
  sentToday: number;
  dailyCap: number;
  dueToday: number;
  sentTotal: number;
  autoRepliesTotal: number;
  failedTotal: number;
  retryingTotal: number;
  repliesNeedingAction: number;
  openAlertsCount: number;
  wonValue: number;
  wonCount: number;
  openQuotesCount: number;
  suppressedCount: number;
  isPaused: boolean;
  n8nEnabled: boolean;
  deliveryMode: DeliveryMode;
  autoReplyEnabled: boolean;
  activeAutoReplyRules: number;
  alerts: AlertItem[];
}

export interface MonthlyReport {
  businessId: number;
  month: string; // YYYY-MM
  quotesChased: number;
  messagesSent: number;
  autoRepliesSent: number;
  replies: number;
  jobsWon: number;
  valueWon: number;
  jobsLost: number;
  optOuts: number;
}

export interface SchedulerRunResult {
  runAt: string;
  businessesChecked: number;
  sent: number;
  retried: number;
  failed: number;
  blocked: number;
  skipped: number;
  details: Array<{
    businessId: number;
    quoteId: number;
    quoteName: string;
    stepNumber: number;
    action: 'sent' | 'retried' | 'failed' | 'blocked' | 'skipped';
    channel?: MessageChannel;
    reason: string;
  }>;
}

export interface AppState {
  testMode: boolean;
  virtualOffsetMs: number;
  currentTime: string;
  realTime: string;
  lastSchedulerRunAt: string | null;
}

export type WorkflowTrigger =
  | 'schedule_tick'
  | 'followup_sent'
  | 'inbound_reply'
  | 'quote_ingested'
  | 'quote_won'
  | 'send_failed'
  | 'opt_out'
  | 'alert_created';

export type WorkflowActionType =
  | 'builtin_pipeline'
  | 'create_alert'
  | 'log_event'
  | 'mark_status'
  | 'forward_n8n';

export interface WorkflowNodeDef {
  id: string;
  label: string;
  kind: 'trigger' | 'condition' | 'action' | 'notify';
  detail: string;
}

export interface AutomationWorkflow {
  id: number;
  businessId: number;
  code: string;
  name: string;
  description: string;
  trigger: WorkflowTrigger;
  conditionField: string | null;
  conditionOp: 'any' | 'contains' | 'gte' | 'lte' | 'equals';
  conditionValue: string | null;
  actionType: WorkflowActionType;
  actionConfigJson: string;
  nodes: WorkflowNodeDef[];
  isActive: boolean;
  isSystem: boolean;
  runCount: number;
  lastRunAt: string | null;
  lastStatus: 'success' | 'skipped' | 'failed' | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowNodeTrace {
  nodeId: string;
  label: string;
  kind: WorkflowNodeDef['kind'];
  status: 'passed' | 'skipped' | 'failed';
  durationMs: number;
  output: string;
}

export interface WorkflowRun {
  id: number;
  businessId: number;
  workflowId: number;
  workflowName?: string;
  workflowCode?: string;
  quoteId: number | null;
  trigger: WorkflowTrigger;
  status: 'success' | 'skipped' | 'failed';
  summary: string;
  nodeTrace: WorkflowNodeTrace[];
  durationMs: number;
  createdAt: string;
}

export type IntegrationProvider = 'zapier' | 'make' | 'n8n' | 'ifttt' | 'pipedream' | 'webhook';

export interface BusinessIntegration {
  id: number;
  businessId: number;
  provider: IntegrationProvider;
  label: string;
  webhookUrl: string;
  isEnabled: boolean;
  events: string[];
  lastTriggeredAt: string | null;
  lastStatus: 'delivered' | 'failed' | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessInboundReplyResult {
  optOut: boolean;
  quote: Quote;
  inboundMessage: ConversationMessage;
  autoReplySent: boolean;
  autoReplyMessage: ConversationMessage | null;
  matchedRule: AutoReplyRule | null;
  autoReplyReason: string;
}
