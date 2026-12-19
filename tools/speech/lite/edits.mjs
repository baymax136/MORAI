// Procedural supervision. Last variant of each confusion and last two leads
// are reserved for evaluation. Never inspect a replay or a correction history.
import { editFeatures, liteSlots } from '../../../public/speech-lite.js';

const contexts = [
  [['网络请求','连接失败','自动','超时后','重连','最大'], ['间隔','次数','策略']],
  [['客户端','网络','代理','网关','远程','数据库'], ['超时','状态','失败']],
  [['浏览器','系统','磁盘','本地','页面','客户端'], ['目录','失效','文件']],
  [['文件','工程项目','相对','安装','工作区','输出'], ['不存在','错误','无效']],
  [['系统','接口','网络','传输','音频','请求'], ['时间','过大','偏高']],
  [['录音','听写','麦克风','转写','音频','朗读'], ['输入','识别','合成']],
  [['图像','文字','人脸','语音','转写','手写'], ['速度','精度','结果']],
  [['HTTP','TCP','协议','网关','SSH','TLS'], ['连接','实时连接','双向通信']]
];

const rows = [];
function add(split, left, word, right, slot, label) {
  rows.push([split, editFeatures(left,word,right,slot), label]);
}

for (const [i,slot] of liteSlots.entries()) {
  const [leads,tails] = contexts[i];
  for (const test of [false,true]) {
    const split = test ? 'test' : 'train';
    for (const word of test ? slot[3].slice(-1) : slot[3].slice(0,-1)) {
      for (const lead of test ? leads.slice(-2) : leads.slice(0,-2)) {
        for (const tail of tails) {
          for (const more of ['', '设置为300毫秒','的配置项']) {
            add(split,lead,word,tail+more,slot,1);
            add(split,'检查'+lead,word,tail+more,slot,1);
            add(split,'我的朋友说'+lead,word,tail+more,slot,0);
          }
          add(split,'',word,tail,slot,0);
          add(split,'请检查',word,tail+'为五次',slot,1);
          add(split,lead,word,'去上班',slot,0);
          add(split,'今天和同学',word,tail+'20秒',slot,0);
          add(split,lead,word,'美好时光',slot,0);
        }
      }
    }
    for (const phrase of test ? ['现在我想','然后我们','还有关于'] :
          ['我正在考虑','我打算明天','我们计划今年','我希望以后','关于这方面','接下来我','另外我想']) {
      for (const suffix of ['需要了解','怎么操作','准备测试','计划调整','想处理','会继续']) {
        add(split,'',phrase,suffix,null,1);
        add(split,'语音输入',phrase,suffix,null,1);
        add(split,'特意强调',phrase,suffix,null,0);
        add(split,'',phrase,'。',null,0);
        add(split,'',phrase,'重复两遍',null,0);
        add(split,'','日日夜夜',suffix,null,0);
      }
    }
  }
}
for (const test of [false,true]) {
  const split = test ? 'test' : 'train';
  for (const subject of test ? ['这些是外地','那里是新建','这是学生'] : ['这是公司','那是附近','这里是本地','那就是刚才','这是朋友家里']) {
    for (const noun of ['公园','房子','资料','文档','程序','音乐']) {
      for (const suffix of ['', '然后出发','需要查看','。','我很喜欢','的介绍']) {
        const modifier = test ? '找到的' : '提供的';
        const addExpanded = (lead, phrase, ok) => rows.push([split,editFeatures(lead,phrase,suffix,null,modifier),ok]);
        addExpanded('',subject+noun,1);
        addExpanded('这个',subject+noun,1);
        addExpanded('重复两遍',subject+noun,0);
        addExpanded('强调',subject+noun,0);
        addExpanded('', '周末整理'+noun,0);
      }
    }
  }
}
process.stdout.write(JSON.stringify(rows));
