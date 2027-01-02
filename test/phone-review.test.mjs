import test from 'node:test';
import assert from 'node:assert/strict';
import { listenOnPhone, removeSpeakerInserts } from '../public/phone-speech.js';
import { phoneVerification } from '../lib/speech-phone.mjs';

test('带否定词的独立问句需要额外声纹与完整句界，操作条件仍受保护', () => {
  for (const phrase of ['今天不聊，怎么啦','今天不要，怎么啦','文件不删除，怎么了']) {
    const raw = '前面的话，' + phrase + '？接着说话。';
    const cut = {start:5,end:5+phrase.length};
    assert.equal(removeSpeakerInserts(raw,raw,[cut]).removed,0);
    const value = removeSpeakerInserts(raw,raw,[{...cut, independent:true}]);
    if (phrase==='今天不聊，怎么啦') assert.equal(value.text,'前面的话，接着说话。');
    else assert.equal(value.text,raw);
  }
});

const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { livePcm = true, whole = false, canShare = () => true, progress = false, numberPosition=false, contextHint=false, reviewPriority=false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = { WebSocket: globalThis.WebSocket, location: globalThis.location };
  t.after(() => Object.assign(globalThis, old));
  const sockets = [], events = [];
  globalThis.location = { protocol: 'https:', host: 'test.invalid' };
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { super(); sockets.push(this); }
    send(msg) { this.sent.push(msg); }
    close() { this.closed = true; }
    reply(msg) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) })); }
    ready() {
      this.dispatchEvent(new Event('open'));
      this.reply({ type: 'ready', phone: livePcm, heartbeat: true, phoneProgress: progress, numberPosition, contextHint, reviewPriority });
    }
  };
  let end, emit;
  const session = { controller: new AbortController(), deliveryMode: whole ? 'whole' : 'hybrid' };
  const android = { listenLocal: (_, listener) => new Promise(resolve => { end = resolve; emit = listener; }) };
  const result = listenOnPhone(android, { mode: 'paired', share: true, livePcm, canShare },
    session, {}, event => events.push(event));
  if (livePcm) sockets[0].ready();
  function say(frame, text, gap = 0) {
    const audio = 'AAE=';
    if (livePcm) emit({ type: 'pcm', frame, audio });
    emit({ type: 'final', frame, text, gap, audio });
  }
  return { sockets, session, events, emit, say, result, stop() {
    session.stopRequestedAt = performance.now();
    end({ focus: 'strong' });
    return flush();
  } };
}

for (const reviewPriority of [false,true]) test('仅协商后的配对电脑可收到单字节优先提示 '+reviewPriority,async t=>{
  const {sockets:[ws],say,stop,result}=fixture(t,{reviewPriority,progress:true});
  say(1,'这里使用 TypeScript');
  say(2,'现在接着说下去');
  assert.equal(ws.sent[1].byteLength,reviewPriority?5:4);
  if(reviewPriority)assert.equal(new Uint8Array(ws.sent[1])[4],126);
  assert.equal(ws.sent[3].byteLength,4);
  for (const frame of [1,2]) ws.reply({type:'verified',frame,text:'完成'});
  await stop();
  await result;
});

for (const contextHint of [false,true]) test('端口归属的复听提示仅在协商后使用，兼容旧电脑 '+contextHint,async t=>{
  const {sockets,say,stop,result}=fixture(t,{numberPosition:true,contextHint});
  const ws=sockets[0];
  say(1,'不过现在端口设置为九零九幺');
  const [pcm,end]=ws.sent;
  assert.equal(end.byteLength,contextHint?5:4);
  if(contextHint) assert.equal(new Uint8Array(end)[4],127);
  const unit={review:{},contextSource:{take(){}},pushPcm16(){},finish:()=>[{type:'replace',text:'复核。'}],acousticCheck(){},close(){}};
  const pipe=phoneVerification(unit,assert.fail,x=>ws.reply(x),()=>true);
  await pipe.push(Buffer.from(pcm));
  await pipe.push(Buffer.from(end));
  await pipe.finish();
  assert.equal(!!unit.review.hostHint,contextHint);
  assert.equal(unit.review.numberAt,undefined);
  await stop();
  await result;
});

test('电脑确认支持后手机仅传数字位置，带位置的结束帧不会被丢弃',async t=>{
  const {sockets,say,stop,result}=fixture(t,{numberPosition:true});
  const ws=sockets[0];
  say(1,'端口设置为三一零零九零');
  const [pcm,end]=ws.sent;
  assert.equal(end.byteLength,5);
  const unit={review:{},pushPcm16(){},finish:()=>[{type:'replace',text:'复听。'}],acousticCheck:()=>'复听。',numericCheck:()=>'二六',close(){}};
  let answer;
  const pipe=phoneVerification(unit,assert.fail,x=>{answer=x;ws.reply(x);},()=>true);
  await pipe.push(Buffer.from(pcm));
  await pipe.push(Buffer.from(end));
  await pipe.finish();
  assert.ok(unit.review.numberAt>0 && unit.review.numberAt<1);
  assert.equal(answer.numericProbe,'二六');
  await stop();
  await result;
});

test('安卓收到复核与原音证据后修正版本重读，异常端口仅显示候选，保留可恢复原文',async t=>{
  const {sockets,session,events,say,stop,result}=fixture(t);
  say(1,'端口为三一零零九零');
  sockets[0].reply({type:'verified',frame:1,text:'端口为 31009。',replay:'端口为310090。',numericProbe:'端口为三一零零九零'});
  say(2,'当前版本是三点一点二漏二六');
  sockets[0].reply({type:'verified',frame:2,text:'当前版本是 3.1.2 漏二六。',replay:'当前版本是三点一点二六二六。',numericProbe:'版本是三点一点二六'});
  await stop();
  await result;
  assert.equal(events.find(x=>x.type==='revision' && x.frame===2)?.text,'当前版本是 3.1.26。');
  assert.deepEqual(session.numberChoices[0].candidates,['31090','31009']);
  assert.equal(events.at(-1).capture.review.numberProbes,2);
  assert.equal(events.at(-1).capture.review.repairedNumbers,1);
  assert.match(events.at(-1).original,/三点一点二漏二六/);
});

test('复核断线保留手机稿，跨越断点的半句话不补传，新连接从 1 编号并按原段回写', async t => {
  const { sockets, events, emit, say, stop, result } = fixture(t);
  const old = sockets[0];
  say(1, '第一段。');
  old.reply({ type: 'verified', frame: 1, text: '第一段。' });
  say(2, '第二段。');
  emit({ type: 'pcm', frame: 3, audio: 'AQE=' });
  old.dispatchEvent(new Event('close'));
  say(3, '第三段。');
  assert.equal(sockets.length, 1);
  say(4, '第四段。');
  assert.equal(sockets.length, 2);
  const socket = sockets[1];
  socket.ready();
  assert.deepEqual(socket.sent.map(bytes => [new DataView(bytes).getUint32(0, true), bytes.byteLength]), [[1, 6], [1, 4]]);
  old.reply({ type: 'verified', frame: 2, text: '过期校正。' });
  socket.reply({ type: 'verified', frame: 0, text: '错误段号。' });
  socket.reply({ type: 'verified', frame: 1, text: '第四段。' });
  say(5, '第五段。');
  assert.equal(new DataView(socket.sent.at(-1)).getUint32(0, true), 2);
  socket.reply({ type: 'verified', frame: 2, text: '第五段。' });
  await stop();
  await result;
  assert.deepEqual(events.filter(e => e.type === 'revision').map(e => e.frame), [1, 4, 5]);
  assert.deepEqual(events.filter(e => e.type === 'reviewConnection').map(e => e.connected), [false, true]);
  const done = events.at(-1);
  assert.equal(done.original, '第一段。第二段。第三段。第四段。第五段。');
  assert.equal(done.capture.review.reconnects, 1);
  assert.deepEqual(done.capture.review.segments, { total: 5, success: 3, timeout: 0, fallback: 2, skipped: 0 });
});

test('复核中断后撤销共享不会再次连接，离线时可直接结束', async t => {
  let granted = true;
  const { sockets, events, say, stop, result } = fixture(t, { canShare: () => granted });
  say(1, '原稿。');
  sockets[0].dispatchEvent(new Event('close'));
  granted = false;
  say(2, '离线句子。');
  granted = true;
  say(3, '后续内容。');
  await stop();
  await result;
  assert.equal(sockets.length, 1);
  assert.equal(events.at(-1).original, '原稿。离线句子。后续内容。');
  assert.equal(events.at(-1).capture.review.timeout, undefined);
});

test('已收到全部片段时直接结束，无需等连接确认，忽略重复和不存在的帧', async t => {
  const { sockets: [ws], events, say, emit, stop, result } = fixture(t);
  say(1, '今天的校果。');
  emit({ type: 'final', frame: 1, text: '重复。' });
  ws.reply({ type: 'verified', frame: 7, text: '其他消息。' });
  ws.reply({ type: 'verified', frame: 1, text: '今天的效果。', processingMs: 12 });
  ws.reply({ type: 'verified', frame: 1, text: '旧消息。' });
  emit({ type: 'discard', frame: 2 });
  assert.equal(ws.closed, undefined);
  await stop();
  assert.equal(ws.closed, true);
  await result;
  assert.deepEqual(events.map(e => e.type), ['final', 'revision', 'done']);
  const done = events.at(-1);
  assert.equal(done.degraded, false);
  assert.equal(done.capture.review.hostMs, 12);
  assert.deepEqual(done.capture.review.segments, { total: 1, success: 1, timeout: 0, fallback: 0, skipped: 0 });
  assert.ok(done.capture.review.connectMs >= 0 && done.capture.review.phoneMs >= 0);
  assert.equal(done.capture.review.timeout, undefined);
  assert.equal(done.original, '今天的校果。');
});

test('停录后只等未回来的片段，超时保留本机尾句和其他成功精修，不再接受迟到覆盖', async t => {
  const { sockets: [ws], events, say, stop, result } = fixture(t, { whole: true });
  say(1, '今天的校果。');
  say(2, '保留最后一句。', 2800);
  await stop();
  ws.reply({ type: 'verified', frame: 1, text: '今天的效果。' });
  t.mock.timers.tick(3199);
  assert.equal(ws.closed, undefined);
  t.mock.timers.tick(1);
  await result;
  ws.reply({ type: 'verified', frame: 2, text: '迟到的内容。' });
  assert.equal(events.at(-1).capture.review.timeout, 'tail');
  assert.equal(events.at(-1).degraded, true);
  assert.equal(events.at(-2).text, '今天的效果。\n保留最后一句。');
});

test('旧版按句复核不串行阻塞，统一限制停止等待时间', async t => {
  const { sockets, events, say, stop, result } = fixture(t, { livePcm: false });
  say(1, '开头。');
  say(2, '目前的校果。');
  assert.equal(sockets.length, 2);
  for (const ws of sockets) ws.ready();
  sockets[1].reply({ type: 'replace', text: '目前的效果。' });
  sockets[1].reply({ type: 'done' });
  await stop();
  t.mock.timers.tick(3200);
  await result;
  assert.equal(events.find(e => e.type === 'revision').frame, 2);
  assert.equal(events.at(-1).capture.review.timeout, 'tail');
  assert.ok(sockets.every(ws => ws.closed));
  assert.deepEqual(events.at(-1).capture.review.segments, { total: 2, success: 1, timeout: 1, fallback: 0, skipped: 0 });
});

test('配对电脑重复包含上一句开头，仍按帧更新，不吃掉识别完成的动词', async t => {
  const { sockets: [ws], events, say, stop, result } = fixture(t, { whole: true });
  say(1, '这里已经说完了。');
  say(2, '下面这句话有校果。');
  say(3, '保留已经识别完成的内容。');
  ws.reply({ type: 'verified', frame: 1, text: '这里已经说完了。' });
  ws.reply({ type: 'verified', frame: 2, text: '这里已经说完了。下面这句话有效果。' });
  ws.reply({ type: 'verified', frame: 3, text: '保留已经完成的内容。' });
  await stop();
  await result;
  assert.equal(events.at(-2).text, '这里已经说完了。下面这句话有效果。保留已经识别完成的内容。');
});

test('长录音中过期帧单独回退，后续片段仍可复核', async t => {
  const { sockets: [ws], events, say, stop, result } = fixture(t);
  say(1, '第一句话。');
  ws.reply({ type: 'ack' });
  t.mock.timers.tick(8000);
  say(2, '第二句话。');
  await stop();
  ws.reply({ type: 'verified', frame: 1, text: '迟到的回复。' });
  ws.reply({ type: 'verified', frame: 2, text: '第二句话。' });
  await result;
  assert.equal(events.at(-1).capture.review.timeout, 'frame');
  assert.equal(events.at(-1).degraded, true);
  assert.deepEqual(events.filter(e => e.type === 'revision').map(e => e.frame), [2]);
});

test('分段统计区分成功、超时、跳过、回退，忽略重复或迟到帧', async t => {
  const { sockets: [ws], events, say, stop, result } = fixture(t);
  for (let id = 1; id <= 5; id++) say(id, '语音测试。');
  ws.reply({ type: 'verified', frame: 1, text: '语音测试。' });
  ws.reply({ type: 'verified', frame: 1, timedOut: true });
  ws.reply({ type: 'verified', frame: 2, timedOut: true, degraded: true });
  ws.reply({ type: 'verified', frame: 3, degraded: true, text: '语音测试。' });
  ws.reply({ type: 'verified', frame: 4, degraded: true, skipped: true, queueMs: 2700 });
  await stop();
  t.mock.timers.tick(3200);
  await result;
  const stats = events.at(-1).capture.review;
  assert.equal(stats.queueMs, 2700);
  assert.deepEqual(stats.segments, { total: 5, success: 1, timeout: 2, fallback: 1, skipped: 1 });
});

test('两次复核超时后暂停，按下一句完整录音恢复，不接受旧连接的回复', async t => {
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const {sockets,events,say,stop,result}=fixture(t,{progress:true});
  const old=sockets[0];
  for(let i=1;i<=2;i++) {
    say(i,'手机识别。');
    old.reply({type:'ack',packets:i*2,frame:i,committed:true});
    clock+=8000;
    t.mock.timers.tick(8000);
  }
  assert.equal(old.closed,true);
  say(3,'断线时继续说。');
  clock+=2500;
  say(4,'恢复之后说。');
  const current=sockets[1];
  current.ready();
  assert.deepEqual(current.sent.map(packet=>new DataView(packet).getUint32(0,true)),[1,1]);
  old.reply({type:'verified',frame:1,text:'错误回写。'});
  clock+=150;
  current.reply({type:'ack',frame:1,committed:true,packets:2});
  clock+=850;
  current.reply({type:'verified',frame:1,text:'恢复之后说。',queueMs:100,processingMs:800,inferenceMs:650,inputQueueMs:5});
  await stop(); await result;
  const {segmentLog,review}=events.at(-1).capture;
  assert.deepEqual(events.filter(e=>e.type==='revision').map(e=>e.frame),[4]);
  assert.deepEqual(review.segments,{total:4,timeout:2,fallback:1,success:1,skipped:0});
  assert.equal(review.backoffs,1);
  assert.deepEqual(segmentLog.map(row=>row.route),['waiting','waiting','local',undefined]);
  assert.equal(segmentLog[3].ackMs,150);
  assert.equal(segmentLog[3].inferenceMs,650);
  assert.equal(segmentLog[3].transferMs,200);
});

test('公网没有 bufferedAmount 时按电脑收件进度限制积压，整句回退手机', async t=>{
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const {sockets,events,emit,stop,result}=fixture(t,{progress:true});
  const audio=btoa('a'.repeat(5120));
  for(let i=0;i<45;i++){
    emit({type:'pcm',frame:1,audio});
    clock+=160;
  }
  emit({type:'final',frame:1,text:'还在录音。'});
  await stop(); await result;
  assert.equal(sockets.length,1);
  assert.ok(sockets[0].sent.length<35);
  assert.equal(events.at(-1).original,'还在录音。');
  assert.equal(events.at(-1).capture.review.backoffs,1);
  assert.equal(events.at(-1).capture.review.segments.fallback,1);
});

test('持续慢精修保留流式稿，暂时跳过重计算再恢复，仅发布一次',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const sent=[],release=[];
  let calls=0,closed=0;
  const create=()=>({review:{},pushPcm16(){},finish:()=>[{type:'replace',text:'实时稿'}],
    refine(){ if(++calls<=2)return new Promise(ok=>release.push(ok)); return '恢复成功'; },
    acousticCheck(){},close(){closed++;}});
  const pipe=phoneVerification(create(),create,item=>sent.push(item),()=>true);
  for(let i=1;i<=5;i++){
    await pipe.push(Buffer.from([i,0,0,0,1,2]));
    await pipe.push(Buffer.from([i,0,0,0]));
    if(i<=2){clock+=5200;t.mock.timers.tick(5200);}
    await flush();
  }
  await pipe.finish();
  for(const late of release)late('迟到');
  await flush();
  assert.equal(calls,3);
  assert.deepEqual(sent.map(x=>x.text),['实时稿','实时稿','实时稿','实时稿','恢复成功']);
  assert.equal(sent.filter(x=>x.light).length,2);
  assert.equal(closed,5);
  pipe.close();
});

test('电脑超时会释放精修资源，后续结果独立返回，迟到的计算不再回写', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let complete, closed = 0;
  const sent = [];
  const unit = refine => ({ pushPcm16() {}, finish: () => [{ type: 'replace', text: '主讲' }],
    refine, acousticCheck() {}, close() { closed++; } });
  const pipe = phoneVerification(unit(() => new Promise(ok => { complete = ok; })),
    () => unit(() => '完成'), data => sent.push(data), () => true);
  for (const n of [1, 2]) {
    await pipe.push(Buffer.from([n, 0, 0, 0, 0, 1]));
    await pipe.push(Buffer.from([n, 0, 0, 0]));
  }
  await flush();
  assert.equal(sent[0].frame, 2);
  assert.ok(sent[0].processingMs >= 0);
  t.mock.timers.tick(7000);
  await pipe.finish();
  complete('迟到');
  await flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].timedOut, true);
  assert.equal(closed, 2);
  pipe.close();
});
