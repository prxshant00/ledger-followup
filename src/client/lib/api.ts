import type {
  AppState,
  AutomationWorkflow,
  AutoReplyRule,
  AutoReplyTestResult,
  AutomationLogItem,
  Business,
  BusinessAutomationConfig,
  BusinessIntegration,
  ConversationMessage,
  ConversationThreadSummary,
  CsvImportResult,
  DashboardMetrics,
  FollowUpStepConfig,
  IntegrationProvider,
  MessageChannel,
  MonthlyReport,
  N8nWorkflowMeta,
  OutboxMessage,
  ProcessInboundReplyResult,
  Quote,
  QuoteEvent,
  QuoteStatus,
  SchedulerRunResult,
  SuppressionItem,
  WorkflowRun,
} from '../../shared/types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getOverview: () =>
    request<{
      totals: {
        businesses: number;
        sampleBusinesses:number;
        dueToday: number;
        openQuotes: number;
        openAlerts: number;
        sentTotal: number;
        wonCount: number;
        wonValue: number|null;
        wonByCurrency:Array<{currency:string;value:number}>;
      };
      businesses: Array<{
        id: number;
        name: string;
        timeZone: string;
        isSample:boolean;
        isPaused: boolean;
        dueToday: number;
        openQuotes: number;
        openAlerts: number;
        sentTotal: number;
        wonCount: number;
        wonValue: number;
      }>;
    }>('/api/overview'),
  deleteBusiness: (id: number) =>
    request<{ ok: boolean }>(`/api/businesses/${id}`, { method: 'DELETE' }),
  bulkQuotesAction: (
    businessId: number,
    ids: number[],
    action: 'mark_won' | 'mark_lost' | 'mark_open' | 'enable_consent' | 'disable_consent' | 'delete'
  ) =>
    request<{ ok: boolean; action: string; affected: number }>(`/api/businesses/${businessId}/quotes/bulk`, {
      method: 'POST',
      body: JSON.stringify({ ids, action }),
    }),
  removeSuppression: (businessId: number, suppId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/suppressions/${suppId}`, {
      method: 'DELETE',
    }),
  resolveAllAlerts: (businessId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/alerts/resolve-all`, {
      method: 'POST',
    }),

  getState: () => request<AppState>('/api/state'),
  setTestMode: (enabled: boolean) =>
    request<AppState>('/api/test-mode', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  seedSampleData: () =>
    request<{ businessesCreated: number; quotesCreated: number; state: AppState }>('/api/test-mode/seed', {
      method: 'POST',
    }),
  advanceTime: (payload: { hours?: number; days?: number; targetIso?: string }) =>
    request<{ state: AppState; schedulerResult: SchedulerRunResult | null }>('/api/test-mode/advance', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resetClock: () =>
    request<AppState>('/api/test-mode/reset-clock', {
      method: 'POST',
    }),
  runScheduler: (businessId?: number) =>
    request<{ result: SchedulerRunResult; state: AppState }>('/api/scheduler/run', {
      method: 'POST',
      body: JSON.stringify(businessId ? { businessId } : {}),
    }),

  getBusinesses: () => request<Business[]>('/api/businesses'),
  createBusiness: (payload: Partial<Business>) =>
    request<Business>('/api/businesses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusiness: (id: number, payload: Partial<Business>) =>
    request<Business>(`/api/businesses/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  togglePause: (id: number, isPaused: boolean) =>
    request<Business>(`/api/businesses/${id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ isPaused }),
    }),
  setMockFailNext: (id: number, count: number) =>
    request<Business>(`/api/businesses/${id}/mock-fail-next`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    }),
  previewTemplate: (
    id: number,
    payload: {
      channel: 'email' | 'sms';
      name: string;
      service: string;
      businessName?: string;
      templates?: Business['templates'];
    }
  ) =>
    request<{ ok: boolean; subject: string | null; body: string; errors: string[] }>(
      `/api/businesses/${id}/preview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Follow-up sequence steps
  getSteps: (businessId: number) => request<FollowUpStepConfig[]>(`/api/businesses/${businessId}/steps`),
  saveSteps: (businessId: number, steps: Array<Partial<FollowUpStepConfig>>) =>
    request<FollowUpStepConfig[]>(`/api/businesses/${businessId}/steps`, {
      method: 'PUT',
      body: JSON.stringify({ steps }),
    }),

  // Dashboard
  getDashboard: (businessId: number) => request<DashboardMetrics>(`/api/businesses/${businessId}/dashboard`),

  // Quotes CRUD + Import/Export
  getQuotes: (businessId: number, status?: string, search?: string) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    const qs = params.toString();
    return request<Quote[]>(`/api/businesses/${businessId}/quotes${qs ? `?${qs}` : ''}`);
  },
  createQuote: (businessId: number, payload: Partial<Quote>) =>
    request<Quote>(`/api/businesses/${businessId}/quotes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateQuote: (businessId: number, quoteId: number, payload: Partial<Quote> & { expectedVersion?: string }) =>
    request<Quote>(`/api/businesses/${businessId}/quotes/${quoteId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteQuote: (businessId: number, quoteId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/quotes/${quoteId}`, {
      method: 'DELETE',
    }),
  importCsv: (businessId: number, csvText: string, preview=false) =>
    request<CsvImportResult>(`/api/businesses/${businessId}/quotes/import`, {
      method: 'POST',
      body: JSON.stringify({ csvText,preview }),
    }),
  getQuoteHistory: (businessId: number, quoteId: number) =>
    request<QuoteEvent[]>(`/api/businesses/${businessId}/quotes/${quoteId}/history`),
  updateQuoteStatus: (businessId: number, quoteId: number, status: QuoteStatus) =>
    request<Quote>(`/api/businesses/${businessId}/quotes/${quoteId}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),
  simulateReply: (businessId: number, quoteId: number, message: string, channel?: MessageChannel) =>
    request<ProcessInboundReplyResult>(`/api/businesses/${businessId}/quotes/${quoteId}/simulate-reply`, {
      method: 'POST',
      body: JSON.stringify({ message, channel }),
    }),
  simulateStop: (businessId: number, quoteId: number, message = 'STOP') =>
    request<{ optOut: boolean; quote: Quote }>(`/api/businesses/${businessId}/quotes/${quoteId}/simulate-stop`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  // Inbox & Two-Way Conversations
  getConversations: (businessId: number) =>
    request<ConversationThreadSummary[]>(`/api/businesses/${businessId}/conversations`),
  getQuoteMessages: (businessId: number, quoteId: number) =>
    request<ConversationMessage[]>(`/api/businesses/${businessId}/quotes/${quoteId}/messages`),
  sendManualReply: (
    businessId: number,
    quoteId: number,
    payload: { body: string; channel?: MessageChannel; subject?: string }
  ) =>
    request<ConversationMessage>(`/api/businesses/${businessId}/quotes/${quoteId}/send-reply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Auto-Reply Rules
  getAutoReplyRules: (businessId: number) =>
    request<AutoReplyRule[]>(`/api/businesses/${businessId}/auto-reply/rules`),
  createAutoReplyRule: (businessId: number, payload: Partial<AutoReplyRule>) =>
    request<AutoReplyRule>(`/api/businesses/${businessId}/auto-reply/rules`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAutoReplyRule: (businessId: number, ruleId: number, payload: Partial<AutoReplyRule>) =>
    request<AutoReplyRule>(`/api/businesses/${businessId}/auto-reply/rules/${ruleId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteAutoReplyRule: (businessId: number, ruleId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/auto-reply/rules/${ruleId}`, {
      method: 'DELETE',
    }),
  testAutoReply: (businessId: number, payload: { message: string; channel?: MessageChannel }) =>
    request<AutoReplyTestResult>(`/api/businesses/${businessId}/auto-reply/test`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Free Automation Integrations (Zapier, Make, n8n, IFTTT, Pipedream, Google Sheets)
  getIntegrationCatalog: () =>
    request<
      Array<{
        provider: IntegrationProvider;
        name: string;
        freeTier: string;
        placeholderUrl: string;
        shortHint: string;
      }>
    >('/api/integrations/catalog'),
  getIntegrations: (businessId: number) =>
    request<BusinessIntegration[]>(`/api/businesses/${businessId}/integrations`),
  saveIntegration: (
    businessId: number,
    provider: IntegrationProvider,
    payload: { webhookUrl?: string; isEnabled?: boolean; events?: string[] }
  ) =>
    request<BusinessIntegration>(`/api/businesses/${businessId}/integrations/${provider}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testIntegration: (businessId: number, provider: IntegrationProvider, webhookUrl?: string) =>
    request<{ ok: boolean; status: number | null; latencyMs: number; error: string | null }>(
      `/api/businesses/${businessId}/integrations/${provider}/test`,
      { method: 'POST', body: JSON.stringify({ webhookUrl }) }
    ),
  getGoogleSheetsScript: (businessId: number) =>
    request<{ script: string }>(`/api/businesses/${businessId}/integrations/google-sheets-script`),

  // Built-in Free Automation Workflows
  getWorkflows: (businessId: number) =>
    request<AutomationWorkflow[]>(`/api/businesses/${businessId}/workflows`),
  createWorkflow: (businessId: number, payload: Record<string, unknown>) =>
    request<AutomationWorkflow>(`/api/businesses/${businessId}/workflows`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleWorkflow: (businessId: number, wfId: number, isActive: boolean) =>
    request<AutomationWorkflow>(`/api/businesses/${businessId}/workflows/${wfId}`, {
      method: 'PUT',
      body: JSON.stringify({ isActive }),
    }),
  deleteWorkflow: (businessId: number, wfId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/workflows/${wfId}`, {
      method: 'DELETE',
    }),
  runWorkflowTest: (businessId: number, wfId: number) =>
    request<WorkflowRun>(`/api/businesses/${businessId}/workflows/${wfId}/run`, {
      method: 'POST',
    }),
  getWorkflowRuns: (businessId: number) =>
    request<WorkflowRun[]>(`/api/businesses/${businessId}/workflow-runs`),

  // n8n Automations
  getAutomationConfig: (businessId: number) =>
    request<BusinessAutomationConfig>(`/api/businesses/${businessId}/automation`),
  updateAutomationConfig: (businessId: number, payload: Partial<BusinessAutomationConfig>) =>
    request<BusinessAutomationConfig>(`/api/businesses/${businessId}/automation`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  rotateWebhookSecret: (businessId: number) =>
    request<BusinessAutomationConfig>(`/api/businesses/${businessId}/automation/rotate-secret`, {
      method: 'POST',
    }),
  testWebhookPing: (businessId: number, targetUrl?: string) =>
    request<{
      ok: boolean;
      status: string;
      httpStatus: number | null;
      responseBody: string | null;
      latencyMs: number;
      errorMessage: string | null;
    }>(`/api/businesses/${businessId}/automation/test-ping`, {
      method: 'POST',
      body: JSON.stringify({ targetUrl }),
    }),
  getAutomationLogs: (businessId: number) =>
    request<AutomationLogItem[]>(`/api/businesses/${businessId}/automation/logs`),
  getN8nWorkflows: () => request<N8nWorkflowMeta[]>('/api/n8n/workflows'),

  // Outbox, Suppressions, Alerts, Reports
  getOutbox: (businessId: number, type?: string) =>
    request<OutboxMessage[]>(`/api/businesses/${businessId}/outbox${type && type !== 'all' ? `?type=${type}` : ''}`),
  getSuppressions: (businessId: number) => request<SuppressionItem[]>(`/api/businesses/${businessId}/suppressions`),
  resolveAlert: (businessId: number, alertId: number) =>
    request<{ ok: boolean }>(`/api/businesses/${businessId}/alerts/${alertId}/resolve`, {
      method: 'POST',
    }),
  getReport: (businessId: number, month?: string) =>
    request<MonthlyReport>(`/api/businesses/${businessId}/report${month ? `?month=${month}` : ''}`),
};
