import { useState } from 'react';

export function PilotRecordReply({businessId,quoteId,onRefresh}:{businessId:number;quoteId:number;onRefresh:()=>Promise<void>}) {
  const [body,setBody]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  async function save(action:'reply'|'opt-out') {
    if (action==='opt-out' && !window.confirm('Stop all follow-ups to this email address?')) return;
    setBusy(true); setMessage('');
    try {
      const r=await fetch('/api/pilot/businesses/'+businessId+'/quotes/'+quoteId+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})});
      const data=await r.json();
      if (!r.ok) throw new Error(data.error || 'Unable to save.');
      setBody(''); setMessage(action==='reply'?'Reply recorded. Follow-ups stopped.':'Contact opted out.');
      await onRefresh();
    } catch(e) { setMessage(e instanceof Error?e.message:'Unable to save.'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 border-t border-[var(--border)] p-5">
    <h3 className="font-semibold">Record a customer response</h3>
    <p className="text-sm text-[var(--muted)]">Recording a reply stops future follow-ups for this quote.</p>
    <textarea aria-label="Customer reply" rows={3} value={body} onChange={e=>setBody(e.target.value)} className="w-full rounded-lg border border-[var(--border-strong)] p-3 text-sm" placeholder="Paste the customer's reply" />
    <div className="flex flex-wrap gap-2">
      <button disabled={busy || !body.trim()} onClick={()=>void save('reply')} className="rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Record reply</button>
      <button disabled={busy} onClick={()=>void save('opt-out')} className="rounded-lg border border-[var(--border-strong)] px-4 py-2 text-sm">Record opt-out</button>
    </div>
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}

