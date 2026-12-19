/** Controlled speech challenge for development. No references from personal recordings. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../lib/tts-engine.mjs';
import {moraiData} from '../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../lib/local-streaming-asr.mjs';

const cases=[];
function add(group, text, target=text) {cases.push({group,text,target});}
for (const [subject,verb,old,correct] of [
 ['接待员','换成','小李','小蒋'],['新书','放在','教室里','书架里'],
 ['海报的背景','改成','灰色','米色'],['这一站','安排在','杭州','宁波'],
 ['下次晚餐','约在','周三','周日'],['这套包装','用','普通纸','牛皮纸'],
 ['入场券','订','四张','九张'],['这本书','寄给','小郑','小何'],
 ['请假单','交给','班长','教练'],['欢迎页','调成','浅色','深色'],
 ['放映时间','定在','明天下午','后天晚上'],['那双鞋','拿','中号','小号']
]) add('改口',subject+verb+old+'，不对，'+verb+correct+'。',subject+verb+correct+'。');
for (const [start,end] of [
 ['正式开播之前','先检查一下麦克风'],['我想知道','你还有多久才能上车'],
 ['周末我打算','去花市买两盆绿萝'],['请帮我看一下','刚发的那份协议'],
 ['我说的是','前一次的检测结果'],['比较重要的是','地址和姓名都得写对'],
 ['我还没有','弄明白这个按钮是干什么的'],['上次去昆明的时候','我给你拍了好几张照片'],
 ['大家都觉得','中午的会议可以取消了'],['打开手机以后','屏幕突然闪了一下'],
 ['我的想法是','以后能直接说话就好了'],['你们可以先','把不需要的资料挑出来']
]) add('重说',start+'，'+start+end+'。',start+end+'。');
for(const text of [
 '先确认网络连接状态，再设置重试间隔和最大重试次数。',
 '登录设备之前请检查当前账号的权限。','我刚才收到一条连接超时的消息。',
 '手机上的软件版本和电脑上的版本不一致。','能不能把那个发送按钮换个颜色？',
 '请查看数据库的配置文件和服务器的运行日志。','我们要统计一下语音识别结果的准确率。',
 '图标的颜色太浅了，背景可以换成米白色。','最近耳机的蓝牙连接经常断开。',
 '查看这个项目的部署记录，先不要提交代码。','接口返回错误以后应该自动重试。',
 '我们得把这两份合同的电子版发给办公室。'
]) add('技术词',text);
for(const text of [
 '我的意思是先不要修改这两处。','我再强调一遍，不可以，不可以！',
 '你上次说的那个地址不对，请重新发给我。','超市下午关门，我们得提前过去。',
 '忘记密码就重置密码，暂时不要注销账号。','有一件事情我很重视，请认真听完。',
 '出口右边就是服务区，那里有充电桩。','我的同事刚买了一部新手机。',
 '我在等你的回复，没有答应提交。','你先看完视频，再决定要不要分享链接。',
 '这批货已经发出去了，不需要重复发货。','你确认一下这些数字对不对？'
]) add('保真',text);
const file=process.argv[2];
const audit=process.argv[3]==='--audit';
const everyday=process.argv[3]==='--everyday';
const restarts=process.argv[3]==='--restarts';
const reserve=process.argv[3]==='--reserve';
const interruptions=reserve||process.argv[3]==='--interruptions';
const finalCheck=interruptions||restarts||everyday||audit||process.argv[3]==='--dictation';
const voices=reserve?[[59,1.16]]:interruptions?[[6,1.08],[60,1.13]]:restarts?[[5,1.09],[62,1.04]]:everyday?[[7,1.1],[59,1.02]]:audit?[[6,1.06],[61,1.15]]:finalCheck?[[4,1.04],[60,1.12]]:[[3,1.08],[58,1],[3,1.22],[58,1.16]];
if(finalCheck) {
  cases.length=0;
  const test=JSON.parse(readFileSync(new URL(reserve?'./reserve6.json':interruptions?'./spoken6.json':restarts?'./spoken5.json':everyday?'./everyday.json':audit?'./audit.json':'./dictation.json',import.meta.url),'utf8'));
  for (const [group,rows] of Object.entries(test)) for (const pair of rows) add(group,...pair);
  if(cases.length!==(reserve?40:interruptions?80:restarts?64:everyday?72:audit?60:36)) throw Error('Incomplete dictation set');
}
if(!file) throw Error('Expected a private temporary output path');
const tts=createLocalTts({dataDir:moraiData});
const sherpa=(await import('sherpa-onnx-node')).default;
const asr=createRefiner(join(moraiData,'asr-models'),async()=>interruptions?{
  OfflineRecognizer:{createAsync:options=>sherpa.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}
}:sherpa,qwen3);
const rows=[];
try {
  for(const [speakerId,speed] of voices) {
    for(const item of cases) {
      const {buffer,sampleRate}=await tts.synthesize(item.text,{modelId:'kokoro-zh-en',speakerId,speed});
      if(buffer.toString('ascii',36,40)!=='data') throw Error('Expected mono PCM');
      const original=pcm16ToFloat32(buffer.subarray(44));
      const pcm=new sherpa.LinearResampler(sampleRate,16000).flush(original);
      const draft=(await asr.decode(pcm)).trim();
      rows.push({...item,speakerId,speed,draft,samples:pcm.length,sha256:createHash('sha256').update(buffer).digest('hex')});
      pcm.fill(0);
      original.fill(0);
      buffer.fill(0);
      if(rows.length%12===0 || rows.length===cases.length*voices.length) {
        writeFileSync(file,JSON.stringify(rows));
        console.log(finalCheck?'Dictation':'Dev audio',rows.length,cases.length*voices.length);
      }
    }
  }
} finally {asr.release();}
