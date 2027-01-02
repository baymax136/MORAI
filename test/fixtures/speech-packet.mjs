import { diagnosticRecord } from '../../lib/speech-diagnostics.mjs';

// Construct legacy packets for offline replay tests only.
const maxBytes = 300 * 32000;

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
