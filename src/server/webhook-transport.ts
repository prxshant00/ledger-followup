import https from 'node:https';
import { resolve4 } from 'node:dns/promises';

export function allowedWebhookUrl(value:string) {
  try {
    const u=new URL(value);
    const hosts=(process.env.LEDGER_WEBHOOK_HOSTS || '').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      /^[a-z0-9.-]+$/i.test(u.hostname) && !/^\d+(?:\.\d+)*$/.test(u.hostname) &&
      hosts.includes(u.hostname.toLowerCase());
  } catch { return false; }
}
export function publicIPv4(ip:string) {
  const n=ip.split('.').map(Number);
  if (n.length!==4 || n.some(x=>!Number.isInteger(x)||x<0||x>255)) return false;
  const [a,b,c]=n;
  return !(a===0 || a===10 || a===127 || a>=224 || (a===100 && b>=64 && b<=127) ||
    (a===169 && b===254) || (a===172 && b>=16 && b<=31) || (a===192 && b===168) ||
    (a===192 && b===0 && (c===0 || c===2)) || (a===192 && b===88 && c===99) ||
    (a===198 && (b===18 || b===19 || (b===51 && c===100))) || (a===203 && b===0 && c===113));
}
export async function postSignedWebhook(url:string,headers:Record<string,string>,body:string):Promise<Response> {
  if (!allowedWebhookUrl(url)) throw new Error('Webhook host is not allowed');
  const u=new URL(url);
  const ips=await resolve4(u.hostname);
  if (!ips.length || ips.some(ip=>!publicIPv4(ip))) throw new Error('Webhook resolved to a restricted address');
  return new Promise((resolve,reject)=>{
    const req=https.request({
      hostname:ips[0],servername:u.hostname,port:443,path:u.pathname+u.search,method:'POST',
      headers:{...headers,Host:u.hostname,'Content-Length':Buffer.byteLength(body)},timeout:10000
    },res=>{
      const status=res.statusCode || 502;
      res.resume();
      res.on('end',()=>resolve(new Response(null,{status:status>=200 && status<=599 ? status : 502})));
    });
    req.on('timeout',()=>req.destroy(new Error('Webhook timeout')));
    req.on('error',reject); req.end(body);
  });
}

