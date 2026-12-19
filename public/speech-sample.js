import { diagnosticRecord } from './speech-diagnostics.js';

// Audio and retries live only in this WebView. Persist only the explicit
// paired-key consent and the latest deletion receipt, never audio or text.
const maxBytes = 300 * 32000;
const armMs = 5 * 60 * 1000;

export function testPacket(chunks,bytes,truncated,parts,timing) {
  if (!bytes || bytes > maxBytes || bytes % 2 || chunks.reduce((n,c)=>n+c.byteLength,0) !== bytes) return;
  const segments = [];
  for (const [frame,part] of parts) {
    const {audioStartMs:start,audioEndMs:end,log} = part;
    if (truncated && end > Math.ceil(bytes / 32)) continue;
    segments.push({frame,start,end,phone:part.raw,computer:part.computer,heard:part.heard,
      accepted:part.text,probe:part.probe,phrase:part.phrase,tailCheck:part.tailCheck,bridge:part.bridge,context:part.context,
      outcome:part.outcome,guard:log.guard,filter:log.filter,gap:log.gap,boundary:log.boundary});
  }
  const stats=timing && diagnosticRecord(timing);
  const header = new TextEncoder().encode(JSON.stringify({version:1,bytes,truncated,segments,stats}));
  const size = new ArrayBuffer(4);
  new DataView(size).setUint32(0,header.byteLength,true);
  return new Blob([size,header,...chunks],{type:'application/octet-stream'});
}

export function installSpeechSample({byId,identity,available}) {
  const panel=byId('sample'), arm=byId('sample-arm'), remove=byId('sample-remove'), label=byId('sample-status');
  const report=byId('sample-report'), auto=byId('sample-auto');
  if (!panel || !arm || !remove || !label) return;
  const notice=document.createElement('div');
  notice.className='speech-sample-notice';
  notice.setAttribute('role','status');
  const key='morai:phone-speech-test:receipt';
  const autoKey='morai:phone-speech-test:auto:v1';
  let retry, expiry, disabled=false, lastHost;
  function automatic(host) {
    try { return !!(host && auto && !disabled && localStorage.getItem(autoKey)===host); }
    catch { return false; }
  }
  function discard() {
    clearTimeout(retry);
    clearTimeout(expiry);
    pending=null;
    sending?.abort();
  }
  let receipt, armed, expires, timer, banner, current, pending, sending, removing;
  try { receipt=JSON.parse(localStorage.getItem(key)); } catch {}
  function show(text, floating = false) {
    label.textContent=text;
    clearTimeout(banner);
    if (!floating) { notice.remove(); return; }
    notice.textContent=text;
    document.body.append(notice);
    banner=setTimeout(()=>notice.remove(),6000);
  }
  function update() {
    const host=identity(), ok=host && available();
    const enabled=automatic(host);
    if (auto) auto.checked=enabled;
    if (host!==lastHost) {
      lastHost=host;
      show(receipt?.host===host && receipt.expires>Date.now() ?
        '最近一次测试录音已保存。'+(receipt.at?'保存时间 '+new Date(receipt.at).toLocaleString():'') :
        enabled?'自动保存已开启，等待下次听写。':'');
    }
    if (armed && (armed!==host || !ok || expires<=Date.now())) {
      armed=null;
      show('已取消待录的测试。');
    }
    const invalid=item=>item && (!ok || item.host!==host || !item.canShare() || (item.recurring && !enabled));
    if (invalid(current)) current.cancel();
    if (invalid(pending)) {
      discard();
      show('连接或授权已变更，已丢弃手机中待传的录音。');
    }
    const deletable=receipt?.host===host && receipt?.expires>Date.now();
    panel.hidden=!ok && !deletable && !enabled;
    if (auto) auto.disabled=!ok && !enabled;
    remove.hidden=!deletable;
    remove.disabled=Boolean(removing || sending || current);
    if (report) {
      report.hidden=!deletable;
      report.disabled=Boolean(removing || sending || current || pending || armed);
    }
    arm.hidden=!ok || (enabled && !current && !pending && !sending);
    arm.disabled=Boolean(!current && (sending || removing));
    arm.textContent=current ? '放弃本次留样' : sending ? '正在保存录音…' : pending ? '重试保存录音' :
      armed ? '取消下一次留样' : '仅保存下一次测试录音';
    arm.setAttribute('aria-pressed',String(Boolean(armed || current)));
  }
  function revoke() {
    disabled=true;
    try { localStorage.removeItem(autoKey); } catch {}
    armed=null;
    clearTimeout(timer);
    discard();
    current?.cancel();
    show('自动保存已关闭。已传到电脑的录音可单独删除。');
    update();
  }
  if (auto) auto.onchange=()=>{
    if (!auto.checked) return revoke();
    const host=identity();
    if (!host || !available()) return update();
    disabled=false;
    try { localStorage.setItem(autoKey,host); } catch {}
    if (!automatic(host)) {
      show('无法记住选择，自动保存未开启。');
    } else {
      armed=null;
      clearTimeout(timer);
      show('已开启自动保存。仅在你手动开始高精度听写后录音。');
    }
    update();
  };
  function remember(value) {
    receipt=value;
    try { if (value) localStorage.setItem(key,JSON.stringify(value)); else localStorage.removeItem(key); } catch {}
  }
  if (report) report.onclick=async()=>{
    const saved=receipt;
    if (!saved || report.disabled || saved.host!==identity()) return;
    report.disabled=true;
    const valid=()=>saved===receipt && saved.host===identity() && !current && !pending && !armed && !removing;
    try {
      const result=await fetch('/api/transcribe/sample/report',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:saved.id}),signal:AbortSignal.timeout(10000)});
      if (!result.ok) {
        if (result.status===404 && valid()) show('电脑未找到报告，请确认录音仍有效且电脑已更新。');
        else throw Error();
        return;
      }
      const r=await result.json();
      if (!valid()) return;
      show(r.pending?'电脑正在复听，请稍后再查看。':
        '共 '+r.total+' 段，复听文字有差异 '+r.different+' 段，未识别 '+r.missing+' 段。'+
        (r.numbers.length?'建议核对第 '+r.numbers.join('、')+' 段数字。':'')+
        (r.conflicts?.length?'第 '+r.conflicts.join('、')+' 段采用了电脑修改，独立复听与手机初稿一致。':'')+
        (r.supplemented?.length?'第 '+r.supplemented.join('、')+' 段已在电脑空闲时补听上下文，未改动输入框。':'')+
        '停顿或尾部有 '+r.gaps+' 处识别到文字。识别差异不等于识别错误。');
    } catch { if (valid()) show('未能获取复听报告，请稍后再试。'); }
    finally { update(); }
  };
  remove.onclick=async()=>{
    const saved=receipt;
    if (!saved || saved.host!==identity() || removing || sending) return;
    removing=true;
    update();
    try {
      const result=await fetch('/api/transcribe/sample/remove',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:saved.id}),signal:AbortSignal.timeout(15000)});
      if (!result.ok) throw Error();
      remember(null);
      show('已删除配对电脑上的测试录音和识别对照。');
    } catch { show('删除未确认，请在连接恢复后重试。'); }
    finally { removing=false; update(); }
  };
  async function upload() {
    update();
    if (!pending || sending || removing) return;
    const item=pending;
    if (Date.now()>=item.until) return expire(item);
    clearTimeout(retry);
    const request=sending=new AbortController();
    const limit=setTimeout(()=>request.abort(),90000);
    update();
    show('测试录音正在传到配对电脑，请保持连接。',true);
    try {
      const response=await fetch('/api/transcribe/sample',{method:'POST',body:item.body,
        headers:{'Content-Type':'application/octet-stream'},signal:request.signal});
      if (!response.ok) throw Object.assign(Error(),{status:response.status});
      const {id,expires}=await response.json();
      if (!id || !Number.isFinite(expires)) throw Error();
      if (!request.signal.aborted && identity()===item.host && item.canShare() && (!item.recurring || automatic(item.host))) {
        remember({host:item.host,id,expires,at:Date.now()});
        if (item!==pending) return;
        pending=null;
        clearTimeout(expiry);
        show((item.truncated?'已保存前 5 分钟。':'测试录音已保存。')+'配对电脑将自动复听。',true);
      }
    } catch (err) {
      if (item===pending) {
        const delay=[3000,12000,30000][item.failures++];
        if (err.status===401 || err.status===403) {
          discard();
          show('授权失效，已丢弃待传录音。',true);
        } else if (delay && (!err.status || err.status>=500 || [408,429].includes(err.status)) && Date.now()+delay<item.until) {
          show('保存未确认，'+delay/1000+' 秒后自动重试。请保持页面打开。',true);
          retry=setTimeout(()=>{ if (item===pending) void upload(); },delay);
        } else show('保存未确认。请在 '+new Date(item.until).toLocaleTimeString()+' 前到「安卓语音输入」重试。',true);
      }
    } finally {
      clearTimeout(limit);
      sending=null;
      update();
      // Serialize writes. Only the newest completed session waits behind
      // an in-flight upload; a late response cannot replace its packet.
      if (pending && pending!==item) void upload();
    }
  }
  function expire(item) {
    if (pending!==item) return;
    discard();
    show('待传录音已过期。',true);
    update();
  }
  arm.onclick=()=>{
    update();
    if (current) return current.cancel();
    if (sending || removing) return;
    if (pending) return void upload();
    if (automatic(identity())) return;
    clearTimeout(timer);
    armed=armed || !available() ? null : identity();
    expires=Date.now()+armMs;
    if (armed) timer=setTimeout(update,armMs+1);
    show(armed?'已就绪。请在 5 分钟内回到输入框开始听写，仅本次保存录音。':'已取消待录的测试。');
    update();
  };
  window.addEventListener('morai:relay-status',update);
  window.addEventListener('storage',e=>{ if (!e.key || e.key===autoKey) update(); });
  window.addEventListener('online',()=>{ if (pending?.failures && pending.failures<=3) void upload(); });
  return {
    update,revoke,
    take(canShare,signal) {
      update();
      const host=identity(), recurring=automatic(host);
      if (current || removing || !available() || (!armed && !recurring)) return;
      armed=null;
      clearTimeout(timer);
      if (signal.aborted || !canShare()) { show('未授权本次留样。'); update(); return; }
      const chunks=[];
      let count=0;
      const cancel=()=>{
        if (current!==sample) return;
        signal.removeEventListener('abort',cancel);
        current=null;
        chunks.length=0;
        show('本次测试录音未保存。',true);
        update();
      };
      const sample=current={host,canShare,cancel,recurring,
        append({audio,offset}) {
          if (current!==sample) return;
          if (offset!==count || !canShare() || identity()!==host) return cancel();
          try {
            const data=Uint8Array.from(atob(audio),ch=>ch.charCodeAt(0));
            count+=data.byteLength;
            if (count>maxBytes) return cancel();
            chunks.push(data);
          } catch { cancel(); }
        },
        finish(capture,parts,timing) {
          if (current!==sample) return;
          if (!canShare() || identity()!==host || signal.aborted || count!==capture.sampleBytes) return cancel();
          signal.removeEventListener('abort',cancel);
          // Finish the input-box update and its normal controller teardown
          // first. Only recognizer output and whitelisted counters are read.
          queueMicrotask(()=>{
            if (current!==sample || !canShare() || identity()!==host) return cancel();
            let body;
            try { body=testPacket(chunks,count,capture.sampleTruncated,parts,timing); } catch { return cancel(); }
            if (!body) return cancel();
            chunks.length=0;
            current=null;
            clearTimeout(expiry);
            clearTimeout(retry);
            const item=pending={host,body,truncated:capture.sampleTruncated,canShare,recurring,failures:0,until:Date.now()+armMs};
            expiry=setTimeout(()=>expire(item),armMs);
            void upload();
          });
        }
      };
      signal.addEventListener('abort',cancel,{once:true});
      show((recurring?'自动保存已开启':'单次测试中')+'，本次将保存录音和背景声。',true);
      update();
      return sample;
    }
  };
}
