import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { initPilot } from '../src/server/pilot-core.js';
import { initPilotAgent, listAgentMessages, runAutomationAgent } from '../src/server/pilot-agent.js';
import { listVisualWorkflows } from '../src/server/pilot-workflows.js';

function fixture() {
  const db = openDatabase(':memory:');
  initPilot(db);
  initPilotAgent(db);
  const now = new Date().toISOString();
  const ins = db.prepare(
    "INSERT INTO businesses(name,services,time_zone,sending_hours_start,sending_hours_end,follow_up_days_json,min_gap_days,email_subject_template,email_body_template,sms_body_template,created_at,updated_at) VALUES (?,?,'UTC','00:00','23:59','[0]',0,'s','b','s',?,?)"
  );
  const bizA = Number(ins.run('North Heat Ltd', 'Boiler repair', now, now).lastInsertRowid);
  const bizB = Number(ins.run('South Spark Ltd', 'Electrical', now, now).lastInsertRowid);
  return { db, bizA, bizB };
}

test('automation agent builds client-scoped workflow, runs dry-run, and emits simulated event', () => {
  const { db, bizA, bizB } = fixture();
  try {
    // 1. Build quote workflow for Business A from natural chat
    const built = runAutomationAgent(db, bizA, 'Create a quote workflow over £750 for Zapier');
    assert.equal(built.status, 200);
    assert.ok((built.body as any).createdWorkflowId);
    assert.equal(listVisualWorkflows(db, bizA).workflows.length, 1);
    assert.equal(listVisualWorkflows(db, bizB).workflows.length, 0);

    // 2. Dry-run it via chat
    const dry = runAutomationAgent(db, bizA, 'Run a dry-run test on a £900 quote');
    assert.equal(dry.status, 200);
    assert.ok((dry.body as any).tools.some((t: any) => t.tool === 'run_workflow_dry_run' && t.status === 'ok'));

    // 3. Emit test event to Zapier/n8n (simulated in test mode)
    const evt = runAutomationAgent(db, bizA, 'Send a test hot_lead event to Zapier');
    assert.equal(evt.status, 200);
    assert.ok((evt.body as any).tools.some((t: any) => t.tool === 'emit_event' && t.status === 'ok'));
    const events = db.prepare('SELECT type,state FROM pilot_events WHERE business_id=?').all(bizA) as any[];
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'hot_lead');
    assert.equal(events[0].state, 'simulated');

    // 4. Chat history is isolated per business
    assert.equal(listAgentMessages(db, bizA).length, 6);
    assert.equal(listAgentMessages(db, bizB).length, 0);
  } finally {
    db.close();
  }
});

test('negated workflow commands stay read-only and chat shows the latest 80 entries', () => {
  const {db,bizA}=fixture();
  try {
    const result=runAutomationAgent(db,bizA,"Do not create a workflow and never run a dry run.");
    assert.equal(result.status,200);
    assert.equal(listVisualWorkflows(db,bizA).workflows.length,0);
    assert.ok(!(result.body as any).tools.some((t:any)=>['create_workflow','run_workflow_dry_run','emit_event'].includes(t.tool)));
    for(let i=0;i<42;i++) runAutomationAgent(db,bizA,'Show status '+i);
    const messages=listAgentMessages(db,bizA);
    assert.equal(messages.length,80);
    assert.equal(messages.at(-2)?.content,'Show status 41');
    assert.ok(messages[0].id<messages.at(-1)!.id);
  } finally {db.close();}
});
