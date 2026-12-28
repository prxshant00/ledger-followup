import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { initPilot } from '../src/server/pilot-core.js';
import {
  createVisualWorkflow,
  deleteVisualWorkflow,
  executeVisualWorkflow,
  initVisualWorkflows,
  listVisualWorkflows,
  updateVisualWorkflow,
  validateWorkflowGraph,
} from '../src/server/pilot-workflows.js';

function fixture() {
  const db = openDatabase(':memory:');
  initPilot(db);
  initVisualWorkflows(db);
  const now = new Date().toISOString();
  const ins = db.prepare(
    "INSERT INTO businesses(name,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,'UTC','00:00','23:59','[0]',0,'s','b','s',?,?)"
  );
  const bizA = Number(ins.run('Biz A', now, now).lastInsertRowid);
  const bizB = Number(ins.run('Biz B', now, now).lastInsertRowid);
  return { db, bizA, bizB };
}

test('validateWorkflowGraph enforces trigger, unique IDs, and no self-loops', () => {
  assert.ok(validateWorkflowGraph([], []));
  assert.ok(
    validateWorkflowGraph(
      [{ id: 'a', type: 'set_hot', label: 'Hot', x: 0, y: 0, config: {} }],
      []
    )
  );
  assert.ok(
    validateWorkflowGraph(
      [{ id: 't1', type: 'lead_created', label: 'Start', x: 0, y: 0, config: {} }],
      [{ id: 'e1', from: 't1', to: 't1' }]
    )
  );
  assert.equal(
    validateWorkflowGraph(
      [
        { id: 't1', type: 'lead_created', label: 'Start', x: 0, y: 0, config: {} },
        { id: 'a1', type: 'set_hot', label: 'Hot', x: 200, y: 0, config: {} },
      ],
      [{ id: 'e1', from: 't1', to: 'a1' }]
    ),
    null
  );
});

test('visual workflows isolate businesses and support branching dry-run with consent gate', () => {
  const { db, bizA, bizB } = fixture();
  try {
    const created = createVisualWorkflow(db, bizA, {
      name: 'Consent Branch',
      description: 'Test branching',
      enabled: true,
      nodes: [
        { id: 't1', type: 'follow_up_due', label: 'Due', x: 0, y: 0, config: {} },
        { id: 'c1', type: 'condition', label: 'Value >= 500', x: 200, y: 0, config: { field: 'value', operator: 'gte', value: '500' } },
        { id: 'a1', type: 'queue_approval', label: 'Queue Email', x: 400, y: 0, config: { subject: 'Follow up' } },
        { id: 'a2', type: 'add_note', label: 'Low Value Note', x: 400, y: 120, config: { note: 'Manual callback' } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'c1' },
        { id: 'e2', from: 'c1', to: 'a1', branch: 'true' },
        { id: 'e3', from: 'c1', to: 'a2', branch: 'false' },
      ],
    });
    assert.equal(created.status, 201);
    const wfId = (created.body as { id: number }).id;

    // Business B cannot see, update, delete, or run Business A's workflow
    assert.equal(listVisualWorkflows(db, bizB).workflows.length, 0);
    assert.equal(updateVisualWorkflow(db, bizB, wfId, { name: 'Hack' }).status, 404);
    assert.equal(deleteVisualWorkflow(db, bizB, wfId).status, 404);
    assert.equal(executeVisualWorkflow(db, bizB, wfId, {}, 'dry_run').status, 404);

    // High value WITHOUT consent -> queue_approval must be blocked
    const runBlocked = executeVisualWorkflow(db, bizA, wfId, { name: 'Sam', value: 700, consent: false }, 'dry_run');
    assert.equal(runBlocked.status, 200);
    const blockedSteps = (runBlocked.body as any).steps;
    assert.equal(blockedSteps.some((s: any) => s.nodeId === 'a1' && s.status === 'blocked'), true);
    assert.equal(blockedSteps.some((s: any) => s.nodeId === 'a2'), false);

    // Low value -> takes false branch to add_note
    const runLow = executeVisualWorkflow(db, bizA, wfId, { name: 'Alex', value: 120, consent: true }, 'dry_run');
    assert.equal(runLow.status, 200);
    const lowSteps = (runLow.body as any).steps;
    assert.equal(lowSteps.some((s: any) => s.nodeId === 'a2' && s.status === 'executed'), true);
    assert.equal(lowSteps.some((s: any) => s.nodeId === 'a1'), false);

    // Runs are persisted durably
    assert.equal(listVisualWorkflows(db, bizA).runs.length, 2);
  } finally {
    db.close();
  }
});

test('visual workflow dry-run handles cycles without looping', () => {
  const { db, bizA } = fixture();
  try {
    const created = createVisualWorkflow(db, bizA, {
      name: 'Cycle Safe',
      nodes: [
        { id: 't1', type: 'lead_created', label: 'Start', x: 0, y: 0, config: {} },
        { id: 'a1', type: 'set_hot', label: 'Hot', x: 200, y: 0, config: {} },
        { id: 'a2', type: 'add_note', label: 'Note', x: 400, y: 0, config: { note: 'hi' } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'a1' },
        { id: 'e2', from: 'a1', to: 'a2' },
        { id: 'e3', from: 'a2', to: 'a1' },
      ],
    });
    const wfId = (created.body as { id: number }).id;
    const run = executeVisualWorkflow(db, bizA, wfId, {}, 'dry_run');
    assert.equal(run.status, 200);
    assert.equal((run.body as any).status, 'completed');
    assert.equal((run.body as any).steps.length, 3);
  } finally {
    db.close();
  }
});

test('appointment and invoice reminder nodes respect consent gate', () => {
  const { db, bizA } = fixture();
  try {
    const created = createVisualWorkflow(db, bizA, {
      name: 'Post-Job Essentials',
      nodes: [
        { id: 't1', type: 'quote_won', label: 'Won', x: 0, y: 0, config: {} },
        { id: 'a1', type: 'appointment_reminder', label: 'Visit Reminder', x: 200, y: 0, config: { hoursBefore: 24 } },
        { id: 'a2', type: 'invoice_reminder', label: 'Invoice Reminder', x: 400, y: 0, config: { daysAfterWon: 7 } },
      ],
      edges: [
        { id: 'e1', from: 't1', to: 'a1' },
        { id: 'e2', from: 'a1', to: 'a2' },
      ],
    });
    const wfId = (created.body as { id: number }).id;

    const blocked = executeVisualWorkflow(db, bizA, wfId, { consent: false }, 'dry_run');
    assert.equal((blocked.body as any).steps.find((s: any) => s.nodeId === 'a1')?.status, 'blocked');

    const ok = executeVisualWorkflow(db, bizA, wfId, { consent: true }, 'dry_run');
    assert.equal((ok.body as any).steps.find((s: any) => s.nodeId === 'a1')?.status, 'executed');
    assert.equal((ok.body as any).steps.find((s: any) => s.nodeId === 'a2')?.status, 'executed');
  } finally {
    db.close();
  }
});

test('visual workflow stores valid Zapier link and rejects invalid URLs', () => {
  const { db, bizA } = fixture();
  try {
    const created = createVisualWorkflow(db, bizA, {
      name: 'Zapier Linked Flow',
      zapierUrl: 'https://zapier.com/editor/123456/draft',
      nodes: [{ id: 't1', type: 'lead_created', label: 'Lead', x: 0, y: 0, config: {} }],
      edges: [],
    });
    assert.equal(created.status, 201);
    assert.equal((created.body as any).zapierUrl, 'https://zapier.com/editor/123456/draft');

    const wfId = (created.body as { id: number }).id;
    assert.equal(updateVisualWorkflow(db, bizA, wfId, { zapierUrl: 'javascript:alert(1)' }).status, 400);
    assert.equal(updateVisualWorkflow(db, bizA, wfId, { zapierUrl: 'https://evil.example/zap' }).status, 400);

    const updated = updateVisualWorkflow(db, bizA, wfId, { zapierUrl: 'https://zapier.com/app/zaps/999' });
    assert.equal(updated.status, 200);
    assert.equal((updated.body as any).zapierUrl, 'https://zapier.com/app/zaps/999');
  } finally {
    db.close();
  }
});
