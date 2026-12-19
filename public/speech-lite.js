import { soundDistance, consistentIntent } from './speech-intent.js';
import { protectLiterals, revisionGuard } from './speech-text.js';
import { layers } from './speech-lite-model.js';

// Propose only closed-class changes. The classifier has no output vocabulary,
// no way to generate an instruction, and never supplies a number or a unit.
export const liteSlots = [
  ['重试', /(?:请求|失败|连接|最大|超时|网络|自动|允许|重连)/, /^(?:间隔|次数|机制|策略|延迟|上限)/, ['重视','重事','重拾','虫是','同事','同室','从时','重时','充实','冲试']],
  ['连接', /(?:请求|客户端|网络|协议|代理|服务器|网关|数据库|远程)/, /^(?:超时|断开|失败|成功|状态|服务器|数据库|网络|端口)/, ['连续','连结','联结','连界','联接','链接']],
  ['缓存', /(?:本地|浏览器|网页|系统|磁盘|内存|页面|客户端)/, /^(?:目录|数据|文件|命中|失效|策略|空间|大小)/, ['环存','缓村','换存','还存','缓寸','缓从']],
  ['路径', /(?:文件|项目|安装|相对|绝对|目录|输出|工作区)/, /^(?:错误|不存在|太长|无效|过长|为空|配置)/, ['路经','录径','录镜','陆径','路径儿','鹿径']],
  ['延迟', /(?:连接|网络|接口|响应|请求|系统|音频|传输)/, /^(?:时间|偏高|过大|太高|降低|增加|超过|大于)/, ['延池','颜值','言迟','延持','研制','盐池']],
  ['语音', /(?:听写|录音|麦克风|转写|说话|声音|音频|朗读)/, /^(?:输入|识别|转写|转文字|听写|合成)/, ['语因','雨音','余音','与音','语应','语英']],
  ['识别', /(?:语音|人脸|图像|文字|自动|听写|转写|手写)/, /^(?:精度|速度|准确|模型|率|结果|引擎)/, ['时别','实别','石别','十别','是别','式别']],
  ['建立', /(?:TCP|HTTPS?|SSH|TLS|WebSocket|MQTT|协议|客户端|网关)/i, /^(?:实时|双向|安全|远程|持久)?(?:连接|通信|会话)/, ['建力','见立','便利','遍历','简历','监理']]
];

const unsafe = /[\x60“”「」『』"‘’]|逐字|原文|示例|引用|照抄|字面|拼写|翻译|命令|叫做|专有名词/;
const everyday = /同学|小区|老师|公司|杯子|饭店|酒店|房间|小时|分钟后|每天|开会|见面|同桌|身高|长相|粉丝|朋友|请假|上班/;
const tech = /服务器|端口|浏览器|请求|网络|程序|故障|重试|识别|录音|转写|音频|传输|组件|性能|软件|网关|客户端|数据库|协议|接口|设置为|设备|连接|输入框|毫秒|[A-Z]{2,}/;
const measurement = /(?:[0-9零一二两三四五六七八九十百千]+\s*(?:毫秒|秒|次|ms|MB|GB|%))/i;
const restart = /^(?:这是|那是|这里是|那里是|这些是|那些是|这就是|那就是|我想|我打算|我希望|我正在|我们计划|接下来|关于|刚才|现在|那个|这个|还有|另外|麻烦|请帮我|然后)/;

export function editFeatures(left, word, right, slot, expansion = '') {
  const context = left.slice(-24) + ' ' + right.slice(0,24);
  const repeat = !slot;
  return [
    Boolean(expansion), expansion.endsWith('的'), repeat, repeat && restart.test(word), Math.min(word.length/10,1),
    repeat ? 0 : soundDistance(word, slot[0]),
    repeat ? false : slot[1].test(left.slice(-14)),
    repeat ? false : slot[2].test(right.trimStart()),
    tech.test(context), measurement.test(right.slice(0,18)), everyday.test(context),
    /重读|重复|强调|两遍|练习|朗读|连说|口号/.test(context),
    /^(?:的|在|去|要|将|请|能|想|希望|应该|需要|关于|打算|正在|计划|准备|继续|会|怎么|如何|查看|了解|调整|处理|解决)/.test(right.trimStart()),
    /^(?:[，。！？、,.!?]|$)/.test(right.trimStart())
  ].map(Number);
}

export function editScore(input) {
  let values = input;
  for (const { w, b, scale } of layers) {
    values = w.map((row, i) => {
      const z = row.reduce((n, weight, j) => n + weight * scale * values[j], b[i]);
      return w.length === 1 ? 1/(1+Math.exp(-z)) : Math.tanh(z);
    });
  }
  return values[0];
}

const alternatives = new Map(liteSlots.flatMap(slot => slot[3].map(word => [word, slot])));
const words = new RegExp([...alternatives.keys()].join('|'), 'gu');
// In an immediate restart the second noun phrase may complete the first
// with a short modifier. Match both edges and keep the later phrase intact.
const expanded = /((?:[这那](?:里|些|就)?是)[\u3400-\u9fff]{2,8})([\u3400-\u9fff]{2,4})[，,、 \t]*\1([\u3400-\u9fff]{1,4}的)\2/gu;
const fragments = /([\u3400-\u9fff]{4,12})[，,、 \t]*\1(?=[\u3400-\u9fff])/gu;
const reserved = /[零〇幺一二两三四五六七八九十百千万亿不没无否勿未禁]|提交|删除|发送|上传|下载|部署|运行|发布|安装|启用|禁用|备份|保存|执行|清空|修改|开启|取消|打开|关闭|确认|撤销|停止|重启|允许|如果|除非|只有|或者|还是|之前|之后|改为|改成/;

export function liteCorrect(raw, format = {}) {
  if (!raw || raw.length > 1200 || unsafe.test(raw) || protectLiterals(raw).hasLiterals) return raw;
  let text = raw;
  if (format.autoFixTypos !== false) {
    // For unknown homophones require both the protocol context and a timed
    // setting, as well as a near phonetic match. Leave known words to their
    // separate checks below, including everyday meanings of 同事.
    text = raw.replace(/[\u3400-\u9fff]{2}(?=间隔(?:设置为|配置为|设为|为|是)\s*[零一二两三四五六七八九十百千0-9]+\s*(?:毫秒|ms))/gu,
      (word, i) => {
        const slot = liteSlots[0];
        if (reserved.test(word) || alternatives.has(word) || /^(?:同时|通时|通常|定时|计时|用时|耗时|重试)$/.test(word)) return word;
        const left = raw.slice(Math.max(0,i-24),i), right = raw.slice(i+2,i+26);
        if (!slot[1].test(left.slice(-14)) || soundDistance(word,slot[0]) > .11 || everyday.test(left+right)) return word;
        return editScore(editFeatures(left,word,right,slot)) >= .95 ? slot[0] : word;
      });
    text = text.replace(words, (word, i) => {
      const slot = alternatives.get(word);
      const left = raw.slice(Math.max(0, i-24), i), right = raw.slice(i+word.length, i+word.length+24);
      if (reserved.test(word) || !slot[2].test(right.trimStart())) return word;
      if (word === '同事' && (/(请|让|我|和|找|新|帮|那位|这位|的|跟|叫|问|与|几位)$/.test(left) ||
          !/^(?:间隔|次数)(?:配置为|设置为|设为|为|是)\s*[零一二两三四五六七八九十百千0-9]+\s*(?:毫秒|ms|次)/i.test(right))) return word;
      if (word === '连续' || word === '链接' || word === '遍历' && !/^实时连接/.test(right)) return word;
      const features = editFeatures(left, word, right, slot);
      if (!slot[1].test(left.slice(-14)) && !measurement.test(right.slice(0,18))) return word;
      if (everyday.test(left+right) || editScore(features) < .95) return word;
      return slot[0];
    });
  }
  if (format.autoClean !== false) {
    text = text.replace(expanded, (pair, lead, noun, modifier, i, full) => {
      if (reserved.test(pair) || /[而也和与或但]/.test(noun+modifier)) return pair;
      const left = full.slice(Math.max(0,i-24),i), right = full.slice(i+pair.length,i+pair.length+24);
      if (/反复|强调|两遍|重复|练习|对比/.test(left+right)) return pair;
      return editScore(editFeatures(left,lead+noun,right,null,modifier)) >= .95 ? lead+modifier+noun : pair;
    });
    text = text.replace(fragments, (pair, word, i, full) => {
      if (reserved.test(word) || !restart.test(word)) return pair;
      const right = full.slice(i + pair.length, i + pair.length + 24);
      const features = editFeatures(full.slice(Math.max(0,i-24),i), word, right);
      return /反复|强调|两遍|重复|练习|对比/.test(full) || editScore(features) < .95 ? pair : word;
    });
  }
  return text !== raw && !revisionGuard(raw, text) && consistentIntent(raw, text) ? text : raw;
}
