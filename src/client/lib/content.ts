export const APP_CONTENT = {
  brandName: 'Ledger',
  brandTag: 'Revenue Recovery Workspace',
  skipLink: 'Skip to main content',
  footerNote: 'App-managed delivery · Secure API integrations',
  navItems: [
    { id: 'home', label: 'Home' },
    { id: 'leads', label: 'Enquiries' },
    { id: 'quotes', label: 'Quotes & Inbox' },
    { id: 'autoreply', label: 'Approvals' },
    { id: 'integrations', label: 'Automations' },
    { id: 'settings', label: 'Reports & Settings' },
  ] as const,
  emptyState: {
    title: 'Welcome to Ledger',
    description:
      'Start with one business. Capture enquiries and open quotes, find missed opportunities in the Recovery Desk, and measure the outcomes over a 14-day pilot.',
    createButton: 'Add Your First Business',
    seedButton: 'Try with Sample Data',
  },
  timeZones: [
    'Asia/Kolkata',
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Australia/Sydney',
  ],
  matchTypeLabels: {
    keywords_any: 'Contains any keyword (comma-separated)',
    keywords_all: 'Contains all keywords (comma-separated)',
    contains: 'Contains exact phrase',
    exact: 'Matches full message exactly',
    regex: 'Advanced pattern (regex)',
  } as const,
  actionLabels: {
    auto_reply_and_stop: 'Reply automatically & stop reminders',
    auto_reply_keep_open: 'Reply automatically & keep open',
    mark_won: 'Reply & mark quote Won',
    mark_lost: 'Reply & mark quote Lost',
    stop_opt_out: 'Opt out (STOP — block this business)',
    escalate_alert: 'Send holding reply & alert me urgently',
  } as const,
  eventLabels: {
    followup_sent: 'Follow-up sent',
    auto_reply_sent: 'Auto-reply sent',
    inbound_reply: 'Customer replied',
    quote_created: 'Quote added',
    quote_won: 'Quote won',
    send_failed: 'Send failed',
    opt_out: 'STOP opt-out',
  } as const,
};

export type NavTab = (typeof APP_CONTENT.navItems)[number]['id'];
