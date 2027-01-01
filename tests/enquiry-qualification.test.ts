import test from 'node:test';
import assert from 'node:assert/strict';
import { qualifyEnquiry, type EnquiryQualificationInput } from '../src/shared/enquiry-qualification.js';

const ready: EnquiryQualificationInput = {
  email:'customer@example.test', phone:'', service:'Boiler repair',
  details:'Pressure drops overnight', location:'SW1', stage:'new',
  consent:true, hot:false,
};

test('qualification is deterministic and requests only missing recorded information',()=>{
  const input={...ready, details:' ', location:'', hot:true};
  const result=qualifyEnquiry(input);
  assert.deepEqual(result,qualifyEnquiry(input));
  assert.equal(result.priority,true);
  assert.equal(result.label,'Needs information');
  assert.deepEqual(result.missing.map(item=>item.key),['details','location']);
  assert.deepEqual(result.questions,[
    'Could you describe the job and any relevant details?',
    'What area or postcode is the job in?',
  ]);
  assert.equal(result.action,'email_review');
  assert.match(result.draft!.body,/What area or postcode/);
  assert.doesNotMatch(result.draft!.body,/What service|customer@example.test|Boiler repair/);
});

test('complete records receive a neutral review draft, not an inferred score or promise',()=>{
  const result=qualifyEnquiry(ready);
  assert.equal(result.label,'Ready for review');
  assert.equal(result.priority,false);
  assert.equal(result.missing.length,0);
  assert.equal(result.items.filter(item=>item.complete).length,4);
  assert.deepEqual(result.questions,[]);
  assert.equal(result.draft?.subject,'Your enquiry');
  assert.match(result.draft!.body,/review the job details/);
  assert.doesNotMatch(result.draft!.body,/Pressure drops|SW1|Boiler repair/);
});

test('permission and suppression always gate drafting, even for flagged priorities',()=>{
  for(const input of [
    {...ready, consent:false, hot:true},
    {...ready, suppressed:true, hot:true},
    {...ready, email:'bad@example', phone:'', consent:true},
    {...ready, email:'customer@example.test,other@example.test', consent:true},
    {...ready, email:'',phone:'call 07700 900123', consent:true},
  ]) assert.equal(qualifyEnquiry(input).draft,null);
  assert.equal(qualifyEnquiry({...ready, suppressed:true}).action,'permission_review');
  assert.match(qualifyEnquiry({...ready, suppressed:true}).nextAction,/blocked/);
  assert.equal(qualifyEnquiry({...ready, consent:false}).action,'permission_review');
});

test('phone-only guidance is a manual callback, never email or an automatic call',()=>{
  const result=qualifyEnquiry({...ready,email:'',phone:'+44 (7700) 900123',consent:false,location:''});
  assert.equal(result.action,'manual_callback');
  assert.equal(result.draft,null);
  assert.match(result.nextAction,/Manual callback only, if permitted/);
  assert.deepEqual(result.missing.map(item=>item.key),['location']);
  assert.equal(qualifyEnquiry({...ready,email:'',phone:'123'}).action,'add_contact');
});

test('quoted, closed and follow-up-required enquiries do not produce fresh drafts',()=>{
  for(const stage of ['quoted','won','lost','follow_up_required'] as const) {
    assert.equal(qualifyEnquiry({...ready,stage}).draft,null);
  }
  assert.equal(qualifyEnquiry({...ready,converted:true}).action,'quoted');
  assert.equal(qualifyEnquiry({...ready,stage:'follow_up_required'}).action,'review_reply');
});
