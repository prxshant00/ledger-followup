import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/server/db.js';
import { initPilot } from '../src/server/pilot-core.js';
import { createLead, getLeads } from '../src/server/pilot-leads.js';
import {
  exportOnboardingPack,
  listBlueprints,
  provisionClient,
} from '../src/server/pilot-onboarding.js';
import { listVisualWorkflows } from '../src/server/pilot-workflows.js';

function fixture() {
  const db = openDatabase(':memory:');
  initPilot(db);
  return db;
}

test('listBlueprints returns 4 repeatable industry packs', () => {
  const bps = listBlueprints();
  assert.equal(bps.length, 4);
  assert.ok(bps.some((b) => b.id === 'plumbing_heating'));
  assert.ok(bps.some((b) => b.id === 'roofing_exterior'));
});

test('provisionClient creates isolated client with templates, 3 workflows, API key, and optional demo lead', () => {
  const db = fixture();
  try {
    const res = provisionClient(db, {
      name: 'Oakridge Heating Ltd',
      ownerEmail: 'owner@oakridge.test',
      timeZone: 'Europe/London',
      blueprintId: 'plumbing_heating',
      highValueThreshold: 750,
      includeSampleData: true,
    });
    assert.equal(res.status, 201);
    const body = res.body as any;
    assert.ok(body.apiKey.startsWith('ldg_'));
    assert.equal(body.workflowCount, 3);
    assert.equal(body.live, false);

    // 3 workflows seeded & sample lead triggered live workflow run
    const wfState = listVisualWorkflows(db, body.businessId);
    assert.equal(wfState.workflows.length, 3);
    assert.ok(wfState.runs.length >= 1);
    assert.equal(getLeads(db, body.businessId).length, 1);

    // Exported onboarding pack contains zero secrets and zero customer PII
    const pack = exportOnboardingPack(db, body.businessId);
    assert.equal(pack.status, 200);
    const json = JSON.stringify(pack.body);
    assert.ok(!json.includes(body.apiKey));
    assert.ok(!json.includes('owner@oakridge.test'));
    assert.ok(!json.includes('07700900111'));
    assert.equal((pack.body as any).workflows.length, 3);
  } finally {
    db.close();
  }
});

test('clone client copies workflows and settings with zero customer records or keys copied', () => {
  const db = fixture();
  try {
    const first = provisionClient(db, {
      name: 'Client One',
      blueprintId: 'electrical_solar',
      includeSampleData: false,
    });
    const firstId = (first.body as any).businessId;
    const firstKey = (first.body as any).apiKey;

    // Add a real customer lead to Client One
    createLead(db, firstId, {
      name: 'Private Customer',
      phone: '07700900999',
      service: 'Rewiring',
      source: 'Referral',
      consent: false,
    });

    const cloned = provisionClient(db, {
      name: 'Client Two',
      cloneFromId: firstId,
    });
    assert.equal(cloned.status, 201);
    const secondId = (cloned.body as any).businessId;
    const secondKey = (cloned.body as any).apiKey;

    assert.notEqual(firstId, secondId);
    assert.notEqual(firstKey, secondKey);
    assert.equal(listVisualWorkflows(db, secondId).workflows.length, 3);
    assert.equal(getLeads(db, secondId).length, 0);
  } finally {
    db.close();
  }
});

test('provisionClient rejects invalid names and emails', () => {
  const db = fixture();
  try {
    assert.equal(provisionClient(db, { name: '' }).status, 400);
    assert.equal(provisionClient(db, { name: 'Valid', ownerEmail: 'not-an-email' }).status, 400);
  } finally {
    db.close();
  }
});
