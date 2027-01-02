import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,delimiter,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyFile} from '../../lib/speech-refine.mjs';
import {replaySpeechSample,projectSpeakerCut} from '../../lib/speech-regression.mjs';
import {numberProbePlan} from '../../public/speech-numbers.js';
import {createContextReview} from '../../lib/speech-context.mjs';
import {needsHostContext} from '../../public/speech-arbitration.js';

const modelHashes={
  'encoder.int8.onnx':'68633dced8b8891be5b9309496cd939bbeba9188f1c1774957196f11a491aa25',
  'decoder.onnx':'a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257',
  'joiner.int8.onnx':'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3',
  'tokens.txt':'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c'
};
const toolDir=dirname(fileURLToPath(import.meta.url));
const int=value=>{const buf=Buffer.alloc(4);buf.writeInt32BE(value);return buf;};
const utf=value=>{const data=Buffer.from(value,'utf8');return Buffer.concat([int(data.length),data]);};
const thousandths=n=>Number.isFinite(Number(n))?Math.round(1000*Number(n)):undefined;

// Java owns focus, speaker windows and decisions. Pipe PCM and CAM++ vectors
// in memory. No Android device, server connection or plaintext fixture.
async function androidPass(sample,cam,rec,classpath) {
  const source=join(toolDir,'../../mobile/android/app/src/main/java/com/huivos/morai');
  const files=['SpeechWindow','SpeechFocus','SpeechSpeakerCheck','SpeakerMask','SpeakerTransition',
    'SpeakerTurn','SpeechCadence','BackgroundSequence','PauseAudio'].map(name=>join(source,name+'.java'));
  const java=tool=>process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin',tool):tool;
  const root=realpathSync(tmpdir());
  const temp=mkdtempSync(join(root,'morai-replay-'));
  const gaps=new Map(sample.segments.map(p=>[p.frame,p.gap]));
  for (const r of sample.stats.capture.segmentLog) if (Number.isInteger(r.gap)) gaps.set(r.frame,r.gap);
  const speakerLog=[], filteredFrames=[], speakerCuts=[], clips=[];
  let proc,ended;
  try {
    execFileSync(java('javac'),['-encoding','UTF-8','-cp',classpath,'-d',temp,...files,join(toolDir,'ReplayAudio.java')],{windowsHide:true});
    proc=spawn(java('java'),['-cp',temp+delimiter+classpath,'com.huivos.morai.ReplayAudio'],
      {windowsHide:true,stdio:['pipe','pipe','inherit']});
    ended=once(proc,'close');
    proc.stdin.on('error',err=>proc.stdout.destroy(err));
    const input=Buffer.concat([int(sample.segments.length),...sample.segments.flatMap(p=>
      [int(p.frame),int(p.start),int(p.end),int(gaps.get(p.frame)),
        int(p===sample.segments.at(-1) && (sample.stats.capture.segmentLog.find(r=>r.frame===p.frame)?.boundary??p.boundary)==='stop'?1:0)]),int(sample.pcm.length)]);
    proc.stdin.write(input);
    proc.stdin.write(sample.pcm);
    const chunks=proc.stdout[Symbol.asyncIterator]();
    let pending=Buffer.alloc(0);
    async function read(size) {
      if(size<0 || size>25*64000) throw Error('复测数据长度无效');
      while(pending.length<size) {
        const {value,done}=await chunks.next();
        if(done) throw Error('安卓处理提前结束');
        pending=pending.length?Buffer.concat([pending,value]):value;
      }
      const part=pending.subarray(0,size);
      pending=pending.subarray(size);
      return part;
    }
    const nextInt=async()=>(await read(4)).readInt32BE(0);
    for (;;) {
      const id=await nextInt();
      if(id===0) break;
      if(id===-2147483648) {
        const frame=sample.segments[speakerLog.length]?.frame;
        if(!frame || clips.length!==speakerLog.length+1) throw Error('复核片段顺序不一致');
        const line=await read((await read(2)).readUInt16BE(0));
        const [reason,detail,filter,confirmed,windows,anchors,low,high,match,sustained,changes,short]=line.toString().split('|');
        if(filter==='true') filteredFrames.push(frame);
        speakerLog.push({frame,reason,detail,confirmed:confirmed==='true',windows:+windows,anchors:+anchors,
          min:thousandths(low),max:thousandths(high),backgroundMatch:thousandths(match),gap:gaps.get(frame),
          sustainedMs:+sustained,changes:+changes,shortCheck:short==='true'});
        const count=await nextInt();
        if(count<0 || count>6000) throw Error('无效的复核区间');
        for(let i=0;i<count;i++) speakerCuts.push({frame,start:await nextInt(),end:await nextInt(),
          independent:!!await nextInt(),transition:!!await nextInt(),quiet:!!await nextInt()});
        continue;
      }
      const data=await read(id>0?id*4:await nextInt());
      const samples=new Float32Array(data.buffer.slice(data.byteOffset,data.byteOffset+data.length));
      data.fill(0);
      try {
        if (id>0) {
          const stream=cam.createStream();
          stream.acceptWaveform({sampleRate:16000,samples});
          stream.inputFinished();
          if(!cam.isReady(stream)) throw Error('声纹片段过短');
          const vector=cam.compute(stream,false);
          const packet=Buffer.concat([int(vector.length),Buffer.from(vector.buffer,vector.byteOffset,vector.byteLength)]);
          vector.fill(0);
          proc.stdin.write(packet,()=>packet.fill(0));
          continue;
        }
        const p=sample.segments[clips.length];
        if(-id!==p?.frame) throw Error('复测片段顺序不一致');
        const stream=rec.createStream();
        for(let i=0;i<samples.length;i+=512) {
          stream.acceptWaveform({sampleRate:16000,samples:samples.subarray(i,i+512)});
          while(rec.isReady(stream))rec.decode(stream);
        }
        stream.acceptWaveform({sampleRate:16000,samples:new Float32Array(13600)});
        stream.inputFinished();
        while(rec.isReady(stream))rec.decode(stream);
        const pcm=Buffer.alloc(samples.length*2);
        for(let i=0;i<samples.length;i++) pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(samples[i]*32768))),i*2);
        const result=rec.getResult(stream);
        const phone=result.text.trim();
        const tokens=result.tokens?.length===result.timestamps?.length ? result.tokens || [] : [];
        const packet=Buffer.concat([utf(phone),int(tokens.length),...tokens.flatMap((token,i)=>{
          const time=Buffer.alloc(4);
          time.writeFloatBE(result.timestamps[i]);
          return [utf(token),time];
        })]);
        proc.stdin.write(packet,()=>packet.fill(0));
        clips.push({phone,pcm});
      } finally {samples.fill(0);}
    }
    proc.stdin.end();
    if((await ended)[0]!==0 || clips.length!==sample.segments.length || speakerLog.length!==clips.length) throw Error('安卓处理不完整');
    return {native:{filteredFrames,speakerLog,speakerCuts},clips};
  } catch(error) {
    for(const clip of clips) clip.pcm.fill(0);
    throw error;
  } finally {
    if(proc && proc.exitCode==null) proc.kill();
    await ended?.catch(()=>{});
    if(dirname(realpathSync(temp))===root && realpathSync(temp)===temp) rmSync(temp,{recursive:true});
  }
}

// Reuse the real Android capture and CAM++ path for public multi-speaker
// regression clips as well as private end-to-end replays. Callers own PCM.
export async function replayPhoneModels(sample,dir,model) {
  const cp=process.env.MORAI_REPLAY_CP;
  if(!dir || !model || !cp) throw Error('需要 X-ASR 160 模型目录、CAM++ 文件和 MORAI_REPLAY_CP，参见 docs/speech-input.md');
  const capture=sample.stats?.capture;
  if(!capture?.speakerCheck || capture.focus!=='strong' || !sample.segments.length ||
      sample.segments.some((p,i)=>p.start%32 || p.end%32 || p.end*32>sample.pcm.length ||
        (i && p.start<sample.segments[i-1].end) ||
        !Number.isInteger(p.gap) && !capture.segmentLog.some(r=>r.frame===p.frame && Number.isInteger(r.gap))))
    throw Error('需要强近讲和说话人比对开启、时间与停顿记录完整的 32 毫秒对齐片段');
  for(const [name,sha256] of Object.entries(modelHashes))await verifyFile(join(dir,name),{name,sha256});
  await verifyFile(model,{name:'CAM++',sha256:'53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b'});
  const {default:sherpa}=await import('sherpa-onnx-node');
  const cam=new sherpa.SpeakerEmbeddingExtractor({model,numThreads:3,provider:'cpu',debug:0});
  const rec=new sherpa.OnlineRecognizer({featConfig:{sampleRate:16000,featureDim:80},
    modelConfig:{transducer:{encoder:join(dir,'encoder.int8.onnx'),decoder:join(dir,'decoder.onnx'),
      joiner:join(dir,'joiner.int8.onnx')},tokens:join(dir,'tokens.txt'),provider:'cpu',numThreads:2},decodingMethod:'greedy_search'});
  return androidPass(sample,cam,rec,cp);
}

export async function replayModels(sample,asr,dir,model) {
  if(!asr.isReady('paraformer-zh-en') || !asr.isRefinerReady('qwen3')) throw Error('需要本机 Paraformer 和 Qwen3-ASR 模型');
  const {native,clips}=await replayPhoneModels(sample,dir,model);
  const context=createContextReview();
  try {
    const segments=[], original=[];
    for(const [i,{pcm,phone}] of clips.entries()) {
      const unit=await asr.createSession('paraformer-zh-en',{delivery:'hybrid',phoneAligned:true,refineMode:'qwen3',neuralVad:true});
      try {
        for(let j=0;j<pcm.length;j+=5120)unit.pushPcm16(pcm.subarray(j,j+5120));
        unit.review.numberAt=numberProbePlan(phone,'')?.center;
        unit.review.hostHint=unit.review.numberAt==null && needsHostContext(phone);
        unit.review.deadline=performance.now()+5200;
        const draft=unit.finish().find(e=>e.type==='replace')?.text;
        const computer=draft && await unit.refine(draft) || draft;
        const prev=sample.segments[i];
        const checked=await context.check(prev.frame,unit,draft,computer);
        const evidence={context:checked.contextReplay,contextMs:checked.contextMs,contextState:checked.contextState};
        original.push({...prev,...evidence});
        segments.push({...prev,...evidence,phone,computer,heard:unit.acousticCheck(),probe:unit.numericCheck(),
          phrase:unit.phraseCheck(),outcome:computer?'success':'fallback'});
      } finally {unit.close();}
    }
    // Slices are offsets in a specific decoder result. A saved phone draft
    // may differ, e.g. from hotwords or an earlier endpoint.
    const aligned=native.speakerCuts.map(c=>{
      const i=original.findIndex(p=>p.frame===c.frame);
      return projectSpeakerCut(c,clips[i]?.phone,original[i]?.phone);
    }).filter(Boolean);
    const recorded=await replaySpeechSample({...sample,segments:original},{native:{...native,speakerCuts:aligned}});
    native.speakerCuts=native.speakerCuts.filter(c=>c.end>c.start);
    const fresh=await replaySpeechSample({...sample,segments},{native});
    return {recorded,fresh,native};
  } finally {
    context.stop();
    for(const clip of clips) clip.pcm.fill(0);
    await asr.releaseGpu();
  }
}
