/** Generate only test utterances in memory. Persist ASR drafts, never WAV or microphone input. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createRefiner,qwen3} from '../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../lib/tts-engine.mjs';
import {moraiData} from '../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../lib/local-streaming-asr.mjs';

export function fixtures() {
  const body = readFileSync(new URL('./unseen.json',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const id = createHash('sha256').update(body).digest('hex');
  if (id !== 'fdadfb787073402f67c054e060db2063ae362e5ec37fd07d92937fddcc94ca41')
    throw Error('Frozen evaluation data changed');
  return {id, cases:JSON.parse(body)};
}

async function generate(path) {
  if (!path) throw Error('Provide a new file for synthetic ASR results');
  const {id,cases} = fixtures();
  const sherpa = (await import('sherpa-onnx-node')).default;
  const modelId = 'kokoro-zh-en';
  const tts = createLocalTts({dataDir:moraiData});
  if (!tts.isReady(modelId)) throw Error('Missing local Kokoro');
  const asr = createRefiner(join(moraiData,'asr-models'),async()=>sherpa,qwen3);
  const rows = [];
  try {
    for (const [speakerId,speed] of [[3,1],[58,1.12]]) {
      for (const [i,[prompt]] of cases['合成录音'].entries()) {
        const {buffer,sampleRate} = await tts.synthesize(prompt,{modelId,speakerId,speed});
        if(buffer.toString('ascii',36,40) !== 'data') throw Error('Expected mono PCM16');
        const original = pcm16ToFloat32(buffer.subarray(44));
        const audio = new sherpa.LinearResampler(sampleRate,16000).flush(original);
        const text = await asr.decode(audio);
        if (!text.trim()) throw Error('Empty test transcript at '+i);
        rows.push({speakerId,speed,i,samples:audio.length,text,
          sha256:createHash('sha256').update(buffer).digest('hex')});
        audio.fill(0);
        original.fill(0);
        buffer.fill(0);
      }
      console.log('Completed voice',speakerId,rows.length,'clips');
    }
    writeFileSync(path, JSON.stringify({id,modelId,asr:qwen3.id,rows},null,2)+'\n',{flag:'wx'});
  } finally { asr.release(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await generate(process.argv[2]);
