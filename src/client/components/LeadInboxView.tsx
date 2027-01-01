import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, CalendarClock, Check, Inbox, Phone, Plus, Search, X } from 'lucide-react';
import './lead-inbox.css';
import { currencyForTimeZone } from '../lib/format';
import { LeadReportPanel } from './LeadReportPanel';

type Stage = 'new'|'contacted'|'quoted'|'follow_up_required'|'won'|'lost';
type Lead = {id:number;name:string;email:string;phone:string;service:string;source:string;details:string;location:string;stage:Stage;owner:string;dueAt:string|null;consent:boolean;hot:boolean;converted:boolean;suppressed:boolean;quoteValue:number;createdAt:string;updatedAt:string};
const stages:Record<Stage,string>={new:'New',contacted:'Contacted',quoted:'Quoted',follow_up_required:'Follow-up required',won:'Won',lost:'Lost'};
const sources=['Missed call','Website form','Referral','Google Business','Email','Manual entry','Other'];
const field='lead-field';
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
function LeadEditor({lead,businessId,clientMode,timeZone,onClose,onSaved}:{lead:Lead|null;businessId:number;clientMode:boolean;timeZone:string;onClose:()=>void;onSaved:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [form,setForm]=useState({name:lead?.name||'',email:lead?.email||'',phone:lead?.phone||'',service:lead?.service||'',source:lead?.source||'Missed call',location:lead?.location||'',details:lead?.details||'',stage:lead?.stage||'new' as Stage,owner:lead?.owner||'',dueAt:localInput(lead?.dueAt||null),consent:lead?.consent||false,hot:lead?.hot||false,quoteValue:''});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [reply,setReply]=useState('');
  const [showReply,setShowReply]=useState(false);
  const [note,setNote]=useState('');
  const [aiAvailable,setAiAvailable]=useState(false);
  const [aiModel,setAiModel]=useState('');
  useEffect(()=>{if(clientMode)return;let active=true;call('/api/pilot/businesses/'+businessId).then(s=>{if(active){setAiAvailable(!!s.aiConfigured);setAiModel(String(s.aiModel||''));}}).catch(()=>{});return ()=>{active=false;};},[businessId,clientMode]);
  const [ai,setAi]=useState<{category:string;urgency?:string;summary:string;followUpQuestions?:string[];draft:string}|null>(null);
  const [aiNotice,setAiNotice]=useState('');
  const [draftQueued,setDraftQueued]=useState(false);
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
    if(!lead) return;
    const promptText = aiModel === 'local-free'
      ? 'Generate a free local triage summary and reply draft? No data leaves your server and there are no API charges.'
      : `Send the PII-redacted service and enquiry notes to ${aiModel || 'the configured AI model'} for a suggested summary and draft? API usage may incur charges.`;
    if(!window.confirm(promptText)) return;
    setBusy(true);setError('');setAiNotice('');setDraftQueued(false);
    try {setAi(await call(base+'/'+lead.id+'/suggest','POST',{shareDetails:true}));}
    catch(e){setError(e instanceof Error?e.message:'AI assistance unavailable.');}finally{setBusy(false);}
  }
  async function queueDraft() {
    if(!lead || !ai || draftQueued || busy) return;
    setBusy(true);setError('');setAiNotice('');
    try {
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
      {lead&&!clientMode&&<section className="lead-record-actions"><h3>Optional enquiry assistance</h3>
        <p className="lead-help">{aiAvailable?`Generate a suggested category, summary, follow-up questions and reply draft (${aiModel||'AI'}). Nothing sends automatically.`:'AI assistance is disabled. Configure an AI provider on the server to enable it.'}</p>
        <div><button type="button" className="lead-secondary" disabled={busy||!aiAvailable} onClick={suggest}>{busy&&!ai?'Generating…':'Generate suggestion'}</button></div>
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
              disabled={busy||draftQueued||lead.suppressed||!lead.email||!lead.consent}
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
export function LeadInboxView({businessId,onRefresh,clientMode=false,timeZone}:{businessId:number;clientMode?:boolean;timeZone:string;onRefresh?:()=>Promise<void>}) {
  const [leads,setLeads]=useState<Lead[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState('all');
  const [editor,setEditor]=useState<Lead|null|undefined>(undefined);
  const [revision,setRevision]=useState(0);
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
  const now=Date.now();
  const due=leads.filter(l=>l.dueAt && Date.parse(l.dueAt)<=now && !['quoted','won','lost'].includes(l.stage)).length;
  const rows=useMemo(()=>leads.filter(l=>(filter==='all'||(filter==='due'?!!l.dueAt&&Date.parse(l.dueAt)<=Date.now()&&!['quoted','won','lost'].includes(l.stage):filter==='priority'?l.hot&&!['won','lost'].includes(l.stage):l.stage===filter)) && [l.name,l.email,l.phone,l.service,l.source,l.location,l.owner].join(' ').toLowerCase().includes(search.toLowerCase().trim())),[leads,filter,search]);
  function saved(){setLoading(true);setEditor(undefined);setRevision(v=>v+1);void onRefresh?.().catch(()=>{});}
  return <div className="lead-workspace">
    <div className="lead-heading"><div><div className="lead-kicker">Pipeline workspace</div><h1>Enquiry inbox</h1><p>Capture missed calls, track opportunities and schedule reviewed follow-ups.</p></div><button className="lead-primary" onClick={()=>setEditor(null)}><Plus size={17}/>Add enquiry</button></div>
    <div className="lead-stats">
      {[['All enquiries',leads.length,'all'],['New',leads.filter(l=>l.stage==='new').length,'new'],['Follow-ups due',due,'due'],['Priority',leads.filter(l=>l.hot&&!['won','lost'].includes(l.stage)).length,'priority']].map(([label,value,key])=>
        <button type="button" aria-pressed={filter===key} onClick={()=>setFilter(String(key))} key={String(key)} className="lead-stat"><span>{label}</span><strong>{loading?'—':value}</strong></button>)}
    </div>
    <section className="lead-list">
      <div className="lead-list-head"><div><h2>Enquiry register</h2><p>Customer enquiries for this business</p></div><span className="lead-count">{rows.length} {rows.length===1?'result':'results'}</span></div>
      <div className="lead-tools"><label className="lead-search"><Search size={17}/><input aria-label="Search enquiries" placeholder="Search name, service or postcode" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <select aria-label="Filter enquiries" className={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All stages</option><option value="due">Follow-ups due</option><option value="priority">Priority</option>{Object.entries(stages).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
      {error?<div className="lead-empty" role="alert"><AlertCircle/><h3>Unable to load enquiries</h3><p>{error}</p><button className="lead-secondary" onClick={()=>setRevision(v=>v+1)}>Try again</button></div>:
      loading?<div className="lead-empty" role="status">Loading enquiries…</div>:
      rows.length===0?<div className="lead-empty"><Inbox size={30}/><h3>{leads.length?'No matching enquiries':'Your inbox is ready'}</h3><p>{leads.length?'Try another search or stage filter.':'Add a missed call or record your first customer enquiry.'}</p>{!leads.length&&<button className="lead-primary" onClick={()=>setEditor(null)}><Plus size={16}/>Add first enquiry</button>}</div>:
      <div className="lead-rows">{rows.map(l=><button key={l.id} className="lead-row" onClick={()=>setEditor(l)}>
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
        </span>
        <span className={'lead-badge lead-badge-'+l.stage}>{stages[l.stage]}</span>
        <span className="lead-due">{l.dueAt?<><CalendarClock size={15}/>{dateLabel(l.dueAt)}</>:l.phone&&!l.email?<><Phone size={15}/>Callback</>:'—'}</span>
        <ArrowUpRight className="lead-arrow" size={16}/>
      </button>)}</div>}
    </section>
    <LeadReportPanel businessId={businessId} revision={revision}/>
    {editor!==undefined&&<LeadEditor timeZone={timeZone} clientMode={clientMode} key={editor?.id||'new'} lead={editor} businessId={businessId} onClose={()=>setEditor(undefined)} onSaved={saved}/>}
  </div>;
}

