import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, CalendarClock, Check, Inbox, Phone, Plus, Search, X } from 'lucide-react';
import './lead-inbox.css';
import { currencyForTimeZone } from '../lib/format';
import { LeadReportPanel } from './LeadReportPanel';
import { qualifyEnquiry } from '../../shared/enquiry-qualification';

type Stage = 'new'|'contacted'|'quoted'|'follow_up_required'|'won'|'lost';
type Lead = {id:number;name:string;email:string;phone:string;service:string;source:string;details:string;location:string;stage:Stage;owner:string;dueAt:string|null;callbackDueAt:string|null;callbackRevision:number;consent:boolean;hot:boolean;converted:boolean;suppressed:boolean;quoteValue:number;createdAt:string;updatedAt:string};
const stages:Record<Stage,string>={new:'New',contacted:'Contacted',quoted:'Quoted',follow_up_required:'Follow-up required',won:'Won',lost:'Lost'};
const sources=['Missed call','Website form','Referral','Google Business','Email','Manual entry','Other'];
const field='lead-field';
const qualificationFields=['email','phone','service','details','location','stage','hot','consent'] as const;
const qualificationActionLabels={
  add_contact:'Contact needed',email_review:'Email draft available',manual_callback:'Manual callback',
  permission_review:'Permission review',review_reply:'Manual review',quoted:'Quote raised',closed:'Closed enquiry',
};
function needsOwnership(lead:Lead) {
  return !lead.converted && !['quoted','won','lost'].includes(lead.stage) && !lead.owner.trim();
}
function needsNextAction(lead:Lead) {
  return !lead.converted && !['quoted','won','lost'].includes(lead.stage) && !lead.dueAt && !lead.callbackDueAt;
}
function sameQualificationSnapshot(a:Lead,b:Lead) {
  return a.updatedAt===b.updatedAt && a.converted===b.converted && a.suppressed===b.suppressed &&
    qualificationFields.every(key=>a[key]===b[key]);
}

function localInput(iso:string|null) {
  if(!iso) return '';
  const d=new Date(iso);
  if(!Number.isFinite(d.getTime())) return '';
  const pad=(n:number)=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
const dateLabel=(s:string)=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short'}).format(new Date(s));
async function call(url:string,method='GET',body?:unknown) {
  const r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}
function LeadEditor({lead,businessId,clientMode,timeZone,onClose,onSaved,onReload}:{lead:Lead|null;businessId:number;clientMode:boolean;timeZone:string;onClose:()=>void;onSaved:()=>void;onReload:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [form,setForm]=useState({name:lead?.name||'',email:lead?.email||'',phone:lead?.phone||'',service:lead?.service||'',source:lead?.source||'Missed call',location:lead?.location||'',details:lead?.details||'',stage:lead?.stage||'new' as Stage,owner:lead?.owner||'',dueAt:localInput(lead?.dueAt||null),consent:lead?.consent||false,hot:lead?.hot||false,quoteValue:''});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [reply,setReply]=useState('');
  const [showReply,setShowReply]=useState(false);
  const [note,setNote]=useState('');
  const [callbackOutcome,setCallbackOutcome]=useState('planned');
  const [callbackNote,setCallbackNote]=useState('');
  const [callbackDue,setCallbackDue]=useState(localInput(lead?.callbackDueAt && Date.parse(lead.callbackDueAt)>Date.now()?lead.callbackDueAt:null));
  const [callbackError,setCallbackError]=useState('');
  const callbackActive=Boolean(lead?.phone && !lead.converted && !['quoted','won','lost'].includes(lead.stage));
  const [aiAvailable,setAiAvailable]=useState(false);
  const [aiModel,setAiModel]=useState('');
  useEffect(()=>{if(clientMode)return;let active=true;call('/api/pilot/businesses/'+businessId).then(s=>{if(active){setAiAvailable(!!s.aiConfigured);setAiModel(String(s.aiModel||''));}}).catch(()=>{});return ()=>{active=false;};},[businessId,clientMode]);
  const [ai,setAi]=useState<{category:string;urgency?:string;summary:string;followUpQuestions?:string[];draft:string}|null>(null);
  const [aiNotice,setAiNotice]=useState('');
  const [draftQueued,setDraftQueued]=useState(false);
  const [templateQueued,setTemplateQueued]=useState(false);
  const [templateNotice,setTemplateNotice]=useState('');
  const [templateError,setTemplateError]=useState('');
  const qualification=qualifyEnquiry({...form,suppressed:lead?.suppressed,converted:lead?.converted});
  const savedForDraft=Boolean(lead && qualificationFields.every(key=>form[key]===lead[key]) &&
    form.name===lead.name && form.source===lead.source && form.owner===lead.owner &&
    form.dueAt===localInput(lead.dueAt));
  const [timeline,setTimeline]=useState<Array<{id:number;summary:string;reply:string|null;createdAt:string}>|null>(null);
  useEffect(()=>{
    if(!lead) return;
    let active=true;
    call('/api/pilot/businesses/'+businessId+'/leads/'+lead.id+'/timeline').then(v=>{if(active)setTimeline(v);}).catch(()=>{if(active)setTimeline([]);});
    return ()=>{active=false;};
  },[businessId,lead]);
  useEffect(()=>{const el=dialog.current;el?.showModal();return ()=>el?.close();},[]);
  function change<K extends keyof typeof form>(key:K,value:(typeof form)[K]) {setForm(f=>({...f,[key]:value}));}
  function changeContact(key:'email'|'phone',value:string) {setForm(f=>({...f,[key]:value,consent:false}));}
  const base='/api/pilot/businesses/'+businessId+'/leads';
  async function save(e:React.FormEvent) {
    e.preventDefault();setBusy(true);setError('');
    try {
      if(!form.email.trim()&&!form.phone.trim()) throw new Error('Enter an email or phone number.');
      const dueAt=form.dueAt?new Date(form.dueAt).toISOString():null;
      const payload:Record<string,unknown>={name:form.name,email:form.email,phone:form.phone,service:form.service,source:form.source,location:form.location,details:form.details,owner:form.owner,consent:form.consent,hot:form.hot,dueAt,stage:form.stage};
      if(lead) {
        const initial:Record<string,unknown>={name:lead.name,email:lead.email,phone:lead.phone,service:lead.service,source:lead.source,location:lead.location,details:lead.details,owner:lead.owner,consent:lead.consent,hot:lead.hot,dueAt:lead.dueAt,stage:lead.stage};
        for(const k of Object.keys(payload)) if(payload[k]===initial[k] || (k==='dueAt' && form.dueAt===localInput(lead.dueAt))) delete payload[k];
        // Contact changes invalidate old permission. Preserve an explicit fresh re-check
        // even when the final checkbox value equals the previous contact's value.
        if(form.email!==lead.email || form.phone!==lead.phone) payload.consent=form.consent;
        if(form.stage==='quoted' && !lead.converted) {payload.stage='quoted';payload.quoteValue=Number(form.quoteValue);}
      }
      await call(base+(lead?'/'+lead.id:''),lead?'PATCH':'POST',payload);
      onSaved();
    } catch(e) {setError(e instanceof Error?e.message:'Unable to save.');} finally {setBusy(false);}
  }
  async function suggest() {
    if(clientMode || !lead || !savedForDraft || busy) return;
    const promptText = aiModel === 'local-free'
      ? 'Generate a free local triage summary and reply draft? No data leaves your server and there are no API charges.'
      : `Send the PII-redacted service and enquiry notes to ${aiModel || 'the configured AI model'} for a suggested summary and draft? API usage may incur charges.`;
    if(!window.confirm(promptText)) return;
    setBusy(true);setError('');setAiNotice('');setDraftQueued(false);
    try {setAi(await call(base+'/'+lead.id+'/suggest','POST',{shareDetails:true}));}
    catch(e){setError(e instanceof Error?e.message:'AI assistance unavailable.');}finally{setBusy(false);}
  }
  async function queueDraft() {
    if(clientMode || !lead || !ai || draftQueued || busy || !savedForDraft || lead.suppressed || !lead.email || !lead.consent) return;
    setBusy(true);setError('');setAiNotice('');
    try {
      const latest=(await call(base) as Lead[]).find(item=>item.id===lead.id);
      if(!latest || !sameQualificationSnapshot(lead,latest)) {
        onReload();
        throw new Error('The enquiry changed. Close and reopen it to review the latest details and permissions.');
      }
      const subject = `Re: Your ${lead.service} enquiry`;
      const res = await call(base+'/'+lead.id+'/queue-draft','POST',{subject,body:ai.draft});
      setDraftQueued(true);
      setAiNotice(res.state==='simulated'
        ?'Queued in Approvals as a test preview (no real email will send in Test mode).'
        :'Queued in Approvals — open the Approvals tab to review and send.');
      const t = await call(base+'/'+lead.id+'/timeline').catch(()=>[]);
      setTimeline(t);
    } catch(e){
      const msg = e instanceof Error?e.message:'Could not queue draft.';
      if(/already queued/i.test(msg)) setDraftQueued(true);
      setError(msg);
    }finally{setBusy(false);}
  }
  async function queueTemplate() {
    if(clientMode || !lead || !savedForDraft || !qualification.draft || templateQueued || busy) return;
    setBusy(true);setTemplateNotice('');setTemplateError('');
    try {
      // Verify the recorded inputs still match this editor before queuing a local
      // template. The queue endpoint rechecks consent, contact and suppression itself.
      const latest=(await call(base) as Lead[]).find(item=>item.id===lead.id);
      if(!latest || !sameQualificationSnapshot(lead,latest) || !qualifyEnquiry(latest).draft) {
        throw new Error('The enquiry changed. Close and reopen it to review the latest details and permissions.');
      }
      const queued=await call(base+'/'+lead.id+'/queue-draft','POST',qualification.draft);
      setTemplateQueued(true);
      setTemplateNotice(queued.state==='simulated'
        ?'Template queued in Approvals as a test preview. No email was sent.'
        :'Template queued in Approvals for administrator review. No email was sent.');
      const events=await call(base+'/'+lead.id+'/timeline').catch(()=>null);
      if(events) setTimeline(events);
    } catch(e) {
      const msg=e instanceof Error?e.message:'Could not queue the template.';
      if(/already queued/i.test(msg)) setTemplateQueued(true);
      else onReload();
      setTemplateError(msg);
    } finally {setBusy(false);}
  }
  function templateToNote() {
    if(!lead || !savedForDraft || !qualification.draft) return;
    const draftText='Suggested template (not sent): '+qualification.draft.body;
    const existing=note.trim();
    if(existing.includes(draftText)) {
      setTemplateNotice('The template is already in the internal note box. Save the note to record it.');
      return;
    }
    const next=existing?existing+'\n\n'+draftText:draftText;
    if(next.length>1000) {
      setTemplateError('The template would exceed the 1,000-character internal note limit. Save or shorten the existing note first.');
      return;
    }
    setNote(next);setTemplateError('');
    setTemplateNotice('Template added to the internal note box below. Save the note to record it; nothing is sent.');
  }
  async function saveCallback() {
    if(!lead || !savedForDraft || !callbackActive || busy) return;
    setBusy(true);setCallbackError('');
    try {
      const nextReviewAt=callbackDue?new Date(callbackDue).toISOString():null;
      await call(base+'/'+lead.id+'/manual-callback','POST',{outcome:callbackOutcome,note:callbackNote,nextReviewAt,
        expectedUpdatedAt:lead.updatedAt,expectedCallbackRevision:lead.callbackRevision});
      onSaved();
    } catch(e) {setCallbackError(e instanceof Error?e.message:'Unable to record callback.');}
    finally {setBusy(false);}
  }
  async function action(kind:'reply'|'opt-out'|'note') {
    if(!lead) return;
    if(kind==='opt-out'&&!window.confirm('Stop all email follow-ups to this address for this business?')) return;
    setBusy(true);setError('');
    try {await call(base+'/'+lead.id+'/'+kind,'POST',kind==='reply'?{body:reply}:kind==='note'?{body:note}:{});onSaved();}
    catch(e){setError(e instanceof Error?e.message:'Unable to record action.');}finally{setBusy(false);}
  }
  return <dialog ref={dialog} aria-labelledby="lead-editor-title" className="lead-dialog" onCancel={onClose} onClick={e=>{if(e.target===dialog.current) onClose();}}>
    <div className="lead-dialog-inner">
      <header className="lead-dialog-head"><div><div className="lead-kicker">Enquiry workspace</div><h2 id="lead-editor-title">{lead?'Enquiry details':'Add an enquiry'}</h2></div><button type="button" className="lead-icon" aria-label="Close" onClick={onClose}><X size={20}/></button></header>
      <form onSubmit={save} className="lead-form">
        <div className="lead-form-grid">
          <label>Customer name<input className={field} required maxLength={200} value={form.name} onChange={e=>change('name',e.target.value)}/></label>
          <label>Service required<input className={field} required maxLength={200} placeholder="e.g. Boiler repair" value={form.service} onChange={e=>change('service',e.target.value)}/></label>
          <label>Email address<input className={field} type="email" maxLength={254} value={form.email} onChange={e=>changeContact('email',e.target.value)}/></label>
          <label>Phone number<input className={field} type="tel" maxLength={254} value={form.phone} onChange={e=>changeContact('phone',e.target.value)}/></label>
          <label>Source<select className={field} value={form.source} onChange={e=>change('source',e.target.value)}>{Array.from(new Set([...sources,form.source])).map(s=><option key={s}>{s}</option>)}</select></label>
          <label>Location / postcode<input className={field} maxLength={254} value={form.location} onChange={e=>change('location',e.target.value)}/></label>
          {lead&&<label>Pipeline stage<select className={field} value={form.stage} onChange={e=>change('stage',e.target.value as Stage)}>{Object.entries(stages).filter(([k])=>!lead.converted||['quoted','won','lost'].includes(k)).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
          <label>Assigned to<input className={field} maxLength={254} placeholder="Team member" value={form.owner} onChange={e=>change('owner',e.target.value)}/></label>
          {lead && form.stage==='quoted' && !lead.converted && <label>Quote value ({currencyForTimeZone(timeZone)})<input className={field} type="number" min="0" max="100000000" step="0.01" required value={form.quoteValue} onChange={e=>change('quoteValue',e.target.value)}/></label>}
          {lead?.converted && <p className="lead-span lead-help">Quote value · {new Intl.NumberFormat('en-GB',{style:'currency',currency:currencyForTimeZone(timeZone)}).format(lead.quoteValue)}</p>}
          {!['quoted','won','lost'].includes(form.stage) && <label className="lead-span">Follow-up due<input className={field} type="datetime-local" value={form.dueAt} onChange={e=>change('dueAt',e.target.value)}/><small>Times use your device’s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Email requires consent and administrator approval. Phone callbacks are manual.</small></label>}
          <label className="lead-span">Enquiry notes<textarea className={field} rows={3} maxLength={10000} value={form.details} onChange={e=>change('details',e.target.value)}/></label>
        </div>
        {lead?.suppressed && form.email===lead.email && <div className="lead-error">Email follow-ups are blocked for this address.</div>}
        <div className="lead-checks"><label><input type="checkbox" disabled={busy || !form.email.trim() || (lead?.suppressed && form.email===lead.email)} checked={form.consent && Boolean(form.email.trim()) && !(lead?.suppressed && form.email===lead.email)} onChange={e=>change('consent',e.target.checked)}/> Email follow-up permitted</label><label><input type="checkbox" checked={form.hot} onChange={e=>change('hot',e.target.checked)}/> Priority enquiry</label></div>
        {error&&<div role="alert" className="lead-error"><AlertCircle size={16}/>{error}</div>}
        <div className="lead-dialog-actions"><button type="button" className="lead-secondary" onClick={onClose}>Cancel</button><button className="lead-primary" disabled={busy}><Check size={16}/>{busy?'Saving…':'Save enquiry'}</button></div>
      </form>
      <section className="lead-record-actions lead-qualification" aria-labelledby="lead-qualification-title">
        <div className="lead-qualification-head">
          <div><div className="lead-kicker">Local rules · no API usage</div><h3 id="lead-qualification-title">Qualification checklist</h3></div>
          <span className={'lead-badge '+(qualification.missing.length?'lead-badge-follow_up_required':'')}>{qualification.label}</span>
        </div>
        <p className="lead-help">Checks recorded information only. Priority is set by your team, never inferred or used to bypass contact permission.</p>
        <ul className="lead-qualification-items" aria-label="Recorded enquiry information">
          {qualification.items.map(item=><li key={item.key}>
            <span>{item.label}</span>
            <span className={item.complete?'lead-qualification-complete':'lead-qualification-missing'}>{item.complete?<Check size={15} aria-hidden="true"/>:<AlertCircle size={15} aria-hidden="true"/>}{item.complete?'Recorded':'Missing'}</span>
          </li>)}
        </ul>
        <div className="lead-qualification-priority"><strong>{qualification.priority?'Priority flagged by team':'No priority flag'}</strong><span>{qualification.items.length-qualification.missing.length}/{qualification.items.length} information checks recorded</span></div>
        <div className="lead-qualification-next">
          <h4>Recommended next action</h4><p>{qualification.nextAction}</p>
          {qualification.questions.length>0 && !['closed','quoted'].includes(qualification.action) && <><h4>Questions to resolve</h4><ul>{qualification.questions.map(question=><li key={question}>{question}</li>)}</ul></>}
        </div>
        {qualification.draft && <div className="lead-draft-wrap">
          <span className="lead-draft-label">Suggested reply template · not sent</span>
          <p className="lead-help">Subject: {qualification.draft.subject}</p>
          <p className="lead-draft">{qualification.draft.body}</p>
          <div className="lead-action-row">
            {lead && !clientMode && <button type="button" className="lead-primary" disabled={busy||templateQueued||!savedForDraft} onClick={queueTemplate}>
              <Check size={15} aria-hidden="true"/>{templateQueued?'Template in Approvals':'Queue template for approval'}
            </button>}
            {lead&&<button type="button" className="lead-secondary" disabled={busy||!savedForDraft} onClick={templateToNote}>Add template to internal note</button>}
          </div>
          {!savedForDraft&&<p className="lead-help">Save the enquiry and reopen it to review the recorded information and permissions before using this template.</p>}
          {clientMode&&<p className="lead-help">Only an administrator can queue an email for approval. You can record the template as an internal note for their review.</p>}
        </div>}
        {templateNotice&&<p role="status" className="lead-ai-status">{templateNotice}</p>}
        {templateError&&<p role="alert" className="lead-error">{templateError}</p>}
      </section>
      {lead&&!clientMode&&<section className="lead-record-actions"><h3>Optional enquiry assistance</h3>
        <p className="lead-help">{aiAvailable?`Generate a suggested category, summary, follow-up questions and reply draft (${aiModel||'AI'}). Nothing sends automatically.`:'AI assistance is disabled. Configure an AI provider on the server to enable it.'}</p>
        <div><button type="button" className="lead-secondary" disabled={busy||!aiAvailable||!savedForDraft} onClick={suggest}>{busy&&!ai?'Generating…':'Generate suggestion'}</button></div>
        {!savedForDraft&&<p className="lead-help">Save and reopen the enquiry before requesting or queuing optional AI assistance.</p>}
        {aiNotice&&<div role="status" className="lead-ai-status">{aiNotice}</div>}
        {ai&&<div className="lead-ai-result">
          <div className="lead-ai-head">
            <strong>{ai.category}</strong>
            {ai.urgency&&<span className={`lead-urgency lead-urgency-${ai.urgency}`}>{ai.urgency}</span>}
          </div>
          <p className="lead-ai-summary">{ai.summary}</p>
          {ai.followUpQuestions&&ai.followUpQuestions.length>0&&<ul className="lead-ai-questions">{ai.followUpQuestions.map((q,i)=><li key={i}>{q}</li>)}</ul>}
          <div className="lead-draft-wrap">
            <span className="lead-draft-label">Suggested reply draft</span>
            <p className="lead-draft">{ai.draft}</p>
          </div>
          <div className="lead-action-row">
            <button
              type="button"
              className="lead-primary"
              disabled={busy||draftQueued||!savedForDraft||lead.suppressed||!lead.email||!lead.consent}
              title={!lead.email||!lead.consent?'Save a valid email and tick Email follow-up permitted first':undefined}
              onClick={queueDraft}
            >
              <Check size={15}/>{draftQueued?'Queued in Approvals':'Send draft to Approvals'}
            </button>
            <button
              type="button"
              className="lead-secondary"
              onClick={()=>{setNote('Suggested draft: '+ai.draft.slice(0,980));setAiNotice('Draft copied to the internal note box below — click Save note to record it.');}}
            >
              Copy to internal note
            </button>
          </div>
          {(!lead.email||!lead.consent)&&<small className="lead-help">Save a valid email address and check &ldquo;Email follow-up permitted&rdquo; above to queue this draft in Approvals.</small>}
        </div>}
      </section>}
      {callbackActive&&<section className="lead-record-actions" aria-labelledby="callback-title">
        <h3 id="callback-title">Manual callback &amp; next action</h3>
        <p className="lead-help">Record a call made outside Ledger or plan a manual reminder. Only contact through a permitted channel. This does not place a call, send an email or grant consent.</p>
        {lead?.callbackDueAt&&<p className="lead-help">Current callback reminder: {dateLabel(lead.callbackDueAt)}</p>}
        <div className="lead-form-grid">
          <label>Callback outcome<select className={field} value={callbackOutcome} onChange={e=>setCallbackOutcome(e.target.value)}>
            <option value="planned">Plan callback (no call yet)</option><option value="reached">Customer reached</option>
            <option value="voicemail">Voicemail left</option><option value="no_answer">No answer</option>
          </select></label>
          <label>Next callback review<input className={field} type="datetime-local" value={callbackDue} onChange={e=>setCallbackDue(e.target.value)}/><small>Optional for recorded outcomes; required for a plan. Uses your device time zone.</small></label>
          <label className="lead-span">Callback note (internal)<textarea className={field} maxLength={1000} rows={2} value={callbackNote} onChange={e=>setCallbackNote(e.target.value)}/></label>
        </div>
        {callbackOutcome==='reached'&&<p className="lead-help">Recording that you reached the customer clears the previous email follow-up schedule and blocks outstanding drafts that have not started sending. It does not undo messages already sent.</p>}
        {!savedForDraft&&<p className="lead-help">Save your edits and reopen the enquiry before recording a callback.</p>}
        {callbackError&&<p role="alert" className="lead-error">{callbackError}</p>}
        <button type="button" className="lead-primary" disabled={busy||!savedForDraft||(callbackOutcome==='planned'&&!callbackDue)} onClick={saveCallback}>Save callback record</button>
      </section>}
      {lead&&<section className="lead-record-actions"><h3>Activity timeline</h3>
        <div className="lead-timeline">{timeline===null?<p>Loading activity…</p>:timeline.length?timeline.map(t=><div key={t.id}><span className="lead-timeline-dot"/><div><strong>{t.summary}</strong>{t.reply && <p className="whitespace-pre-wrap">{t.reply}</p>}<small>{dateLabel(t.createdAt)}</small></div></div>):<p>No activity available.</p>}</div>
        <label className="lead-note-label">Add an internal note<textarea className={field} rows={2} maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></label>
        <button type="button" className="lead-secondary" disabled={busy||!note.trim()} onClick={()=>action('note')}>Save note</button>
      </section>}
      {lead&&<section className="lead-record-actions"><h3>Customer updates</h3><div className="lead-action-row"><button type="button" className="lead-secondary" onClick={()=>setShowReply(!showReply)}>Record reply</button><button type="button" className="lead-secondary" disabled={busy||!lead.email||lead.suppressed} onClick={()=>action('opt-out')}>Record opt-out</button></div>
      {showReply&&<div className="lead-reply"><label>Customer reply<textarea className={field} rows={3} value={reply} maxLength={10000} onChange={e=>setReply(e.target.value)}/></label><button type="button" className="lead-primary" disabled={busy||!reply.trim()} onClick={()=>action('reply')}>Save reply and stop follow-ups</button></div>}</section>}
    </div>
  </dialog>;
}
export function LeadInboxView({businessId,onRefresh,clientMode=false,timeZone,initialLeadId,onFocusHandled,initialCreate=false,onCreateHandled}:{businessId:number;clientMode?:boolean;timeZone:string;onRefresh?:()=>Promise<void>;initialLeadId?:number|null;onFocusHandled?:()=>void;initialCreate?:boolean;onCreateHandled?:()=>void}) {
  const [leads,setLeads]=useState<Lead[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState('all');
  const [editor,setEditor]=useState<Lead|null|undefined>(initialCreate?null:undefined);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{if(initialCreate)onCreateHandled?.();},[initialCreate,onCreateHandled]);
  useEffect(()=>{
    let active=true;
    let loadingNow=false;
    async function refresh() {
      if (loadingNow) return;
      loadingNow=true;
      try {
        const data=await call('/api/pilot/businesses/'+businessId+'/leads');
        if(active){setLeads(data);setError('');}
      } catch (e) {if(active)setError(e instanceof Error?e.message:'Unable to load enquiries.');}
      finally {loadingNow=false;if(active)setLoading(false);}
    }
    void refresh();
    const timer=window.setInterval(()=>{if(!document.hidden)void refresh();},30000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[businessId,revision]);
  useEffect(()=>{
    if(initialLeadId==null||loading||error)return;
    const record=leads.find(l=>l.id===initialLeadId);
    if(record)setEditor(record);
    onFocusHandled?.();
  },[initialLeadId,loading,error,leads,onFocusHandled]);
  const now=Date.now();
  const due=leads.filter(l=>l.dueAt && Date.parse(l.dueAt)<=now && !['quoted','won','lost'].includes(l.stage)).length;
  const needsTriage=leads.filter(l=>needsOwnership(l)||needsNextAction(l)).length;
  const callbackDue=leads.filter(l=>l.callbackDueAt && Date.parse(l.callbackDueAt)<=now && !l.converted && !['quoted','won','lost'].includes(l.stage)).length;
  const rows=useMemo(()=>leads.filter(l=>(filter==='all'||(filter==='due'?!!l.dueAt&&Date.parse(l.dueAt)<=Date.now()&&!['quoted','won','lost'].includes(l.stage):filter==='callback_due'?!!l.callbackDueAt&&Date.parse(l.callbackDueAt)<=Date.now()&&!l.converted&&!['quoted','won','lost'].includes(l.stage):filter==='triage'?needsOwnership(l)||needsNextAction(l):filter==='priority'?l.hot&&!['won','lost'].includes(l.stage):filter==='needs_info'?qualifyEnquiry(l).missing.length>0&&!l.converted&&!['quoted','won','lost'].includes(l.stage):l.stage===filter)) && [l.name,l.email,l.phone,l.service,l.source,l.location,l.owner].join(' ').toLowerCase().includes(search.toLowerCase().trim())).sort((a,b)=>{
    if(filter==='callback_due') return Date.parse(a.callbackDueAt!)-Date.parse(b.callbackDueAt!) || Number(b.hot)-Number(a.hot);
    if(filter==='triage') return Number(b.hot)-Number(a.hot) || Date.parse(a.createdAt)-Date.parse(b.createdAt);
    if(filter==='due') return Date.parse(a.dueAt!)-Date.parse(b.dueAt!) || Number(b.hot)-Number(a.hot);
    return 0;
  }),[leads,filter,search]);
  function reloadLeads(){setLoading(true);setRevision(v=>v+1);}
  function saved(){reloadLeads();setEditor(undefined);void onRefresh?.().catch(()=>{});}
  return <div className="lead-workspace">
    <div className="lead-heading"><div><div className="lead-kicker">Pipeline workspace</div><h1>Enquiry inbox</h1><p>Capture missed calls, track opportunities and schedule reviewed follow-ups.</p></div><button className="lead-primary" onClick={()=>setEditor(null)}><Plus size={17}/>Add enquiry</button></div>
    <div className="lead-stats">
      {[['All enquiries',leads.length,'all'],['New',leads.filter(l=>l.stage==='new').length,'new'],['Follow-ups due',due,'due'],['Callbacks due',callbackDue,'callback_due'],['Needs routing',needsTriage,'triage'],['Priority',leads.filter(l=>l.hot&&!['won','lost'].includes(l.stage)).length,'priority']].map(([label,value,key])=>
        <button type="button" aria-pressed={filter===key} onClick={()=>setFilter(String(key))} key={String(key)} className="lead-stat"><span>{label}</span><strong>{loading?'—':value}</strong></button>)}
    </div>
    <section className="lead-list">
      <div className="lead-list-head"><div><h2>Enquiry register</h2><p>Customer enquiries for this business</p></div><span className="lead-count">{rows.length} {rows.length===1?'result':'results'}</span></div>
      <div className="lead-tools"><label className="lead-search"><Search size={17}/><input aria-label="Search enquiries" placeholder="Search name, service or postcode" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <select aria-label="Filter enquiries" className={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All stages</option><option value="due">Follow-ups due</option><option value="callback_due">Manual callbacks due</option><option value="triage">Needs owner or next action</option><option value="priority">Priority</option><option value="needs_info">Needs information</option>{Object.entries(stages).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
      {error?<div className="lead-empty" role="alert"><AlertCircle/><h3>Unable to load enquiries</h3><p>{error}</p><button className="lead-secondary" onClick={()=>setRevision(v=>v+1)}>Try again</button></div>:
      loading?<div className="lead-empty" role="status">Loading enquiries…</div>:
      rows.length===0?<div className="lead-empty"><Inbox size={30}/><h3>{leads.length?'No matching enquiries':'Your inbox is ready'}</h3><p>{leads.length?'Try another search or stage filter.':'Add a missed call or record your first customer enquiry.'}</p>{!leads.length&&<button className="lead-primary" onClick={()=>setEditor(null)}><Plus size={16}/>Add first enquiry</button>}</div>:
      <div className="lead-rows">{rows.map(l=>{const qualification=qualifyEnquiry(l);return <button key={l.id} className="lead-row" onClick={()=>setEditor(l)}>
        <span className="lead-avatar">{l.name.split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()}</span>
        <span className="lead-person">
          <strong>{l.name}</strong>
          <small>
            {l.service} · {l.location || l.source}
            {l.stage === 'new' && (() => {
              const mins = Math.max(0, Math.floor((now - Date.parse(l.createdAt)) / 60000));
              const label = mins < 5 ? mins < 1 ? 'Just now' : `${mins}m ago` : mins < 15 ? `${mins}m · Reply soon` : mins < 60 ? `${mins}m · Overdue` : `${Math.floor(mins / 60)}h · Overdue`;
              const cls = mins < 5 ? 'text-[var(--success)]' : mins < 15 ? 'text-[var(--warning)]' : 'text-[var(--danger)]';
              return <> · <span className={`font-semibold ${cls}`}>{label}</span></>;
            })()}
          </small>
          <small className="lead-qualification-row">{qualification.label}{qualificationActionLabels[qualification.action]!==qualification.label?' · '+qualificationActionLabels[qualification.action]:''}{qualification.priority?' · Priority flagged':''}{needsOwnership(l)?' · No owner':''}{needsNextAction(l)?' · No scheduled next action':''}</small>
        </span>
        <span className={'lead-badge lead-badge-'+l.stage}>{stages[l.stage]}</span>
        <span className="lead-due lead-due-stack">{l.callbackDueAt&&<span><Phone size={15}/>Callback {dateLabel(l.callbackDueAt)}</span>}{l.dueAt&&<span><CalendarClock size={15}/>Follow-up {dateLabel(l.dueAt)}</span>}{!l.callbackDueAt&&!l.dueAt&&(l.phone&&!l.email?<span><Phone size={15}/>Manual callback</span>:'—')}</span>
        <ArrowUpRight className="lead-arrow" size={16}/>
      </button>})}</div>}
    </section>
    <LeadReportPanel businessId={businessId} revision={revision}/>
    {editor!==undefined&&<LeadEditor timeZone={timeZone} clientMode={clientMode} key={editor?.id||'new'} lead={editor} businessId={businessId} onClose={()=>setEditor(undefined)} onSaved={saved} onReload={reloadLeads}/>}
  </div>;
}

