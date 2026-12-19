// Never persist transcript text, audio, embeddings, server responses or arbitrary errors.
const storageKey = 'morai.speech.diagnostics.v1';
const limit = 20;
const outcomes = { done: '已完成', empty: '未听清', failed: '失败', interrupted: '已中断', cancelled: '已取消', timeout: '等待超时', limit: '提前停止' };
const focusNames = { strong: '强近讲', near: '近讲', standard: '标准降噪' };
const referenceStates = { ready: '已建立', short: '需再说一句长句', missing: '未建立', failed: '模型出错', unavailable: '本次未运行' };
const speakerReasons = {
  reference: '参考声音', same: '与主讲人相符', notice: '仅提示变化', invalid: '无法提取声纹',
  busy: '手机忙', incomplete: '检查未覆盖整段', weak: '参考声音不足', short: '有效人声过短',
  mixed: '混合人声或比对不一致', gap: '停顿过短', long: '长段保留', uncertain: '证据不足',
  candidate: '建议整段过滤', partial: '建议局部过滤', alignment: '词与时间未对齐', tail:'待录音结束核对',
  interlude:'短句声纹不符，需核对前后两段'
};
const speakerDetails = {
  shortContrast:'低音量短句复查',
  pausePair:'核对停顿和末尾异声，待检查连续短句', nearVoice:'音量接近主讲人，保留当前语句',
  sequence: '与前段背景说话人连续匹配',
  sequenceEnd: '末尾短音与前段已确认的背景说话人相符',
  quietVoice: '主讲人停顿中有较轻的异声，已核对词时间',
  tailVoice: '停顿后低音量短句，三次声纹均与主讲人不同',
  pauseVoice: '停顿中两段背景人声与末句匹配', pauseMismatch: '停顿背景复查证据不足，保留短句',
  endVoice: '末尾短音与前面的背景声相符', endMismatch: '末尾短音缺少连续背景声证据，已保留',
  transition: '连续人声局部复查未通过', soundtrack: '连续背景人声，主讲人已停顿',
  shortMatch: '短句与已知背景声不够相似', shortVideo: '短句与之前的背景声相符',
  noProfile: '尚无可靠的背景声音', brief: '短句有声部分不足', nearby: '短句前停顿不足',
  silence: '缺少独立静音边界', anchor: '附近主讲人证据不足', isolation: '插话边界太短',
  owner: '局部仍有主讲人', coverage: '低分窗口覆盖不足', agreement: '两次局部复查不一致',
  pause: '长停顿后独立人声', boundary: '字词边界不确定', tokens: '字词或时间缺失', lag: '字词延迟不稳定'
};
const labels = {
  numeric: {disputed:'数字读法有分歧，保留原值供核对',repaired:'多路识别确认数字重读'},
  decision: { draft:'精修未完成，保护手机原稿', retry:'重试参数用词已核实', dictation:'听写用词已核实', reference:'指代用词已核实', restart:'改口已核实',
    anchored:'保留数字和名称，仅采纳一致短语',fieldRestart:'已整理参数起句重读',boundary:'复听补全分段缺字',
    keepTerm:'保留手机参数名', keepContext:'上下文支持手机初稿', link:'连接用词已复核', referent:'保留否定并纠正指代',
    host:'上下文确认端口归属',span:'两次复听确认局部用词',sound:'近音短语经复听确认',protocol:'复听确认连接协议',
    localWord:'按前后文采纳电脑初听的局部用词',storage:'两次识别确认本地存储技术名称' },
  vote: {same:'两端文字相同',phone:'沿用手机文字',computer:'采用电脑文字',refined:'采纳精修短语',context:'采纳跨段复听',partial:'合并多路文字'},
  contextState: {clause:'复听未完短句',host:'复听端口归属',retry:'复听重试参数',conflict:'复听分歧短语',phrase:'复听疑似近音短语',
    boundary:'复听分段缺字',countLead:'复听次数起始音节',
    busy:'电脑繁忙，略过复听',budget:'剩余时间不足，略过复听',expired:'跨段复听未及时返回',unavailable:'跨段复听不可用'},
  guard: { number: '数字或单位变化', negative: '否定含义变化', action: '操作或条件变化', length: '长度变化过大',
    identifier: '技术名称变化', literal: '代码或路径变化', tail: '可能丢字或错段', invalid: '候选结果无效', context:'仅局部有复听证据',term:'技术用词或上下文冲突' },
  boundary: { pause: '自然停顿', valley: '长句低音量切分', limit: '达到时长上限', speaker: '主讲人停顿切分', stop: '录音结束' },
  join: { kept: '跨段复听后保留', echo: '跨段复听去重', connected: '跨段复听已衔接', version:'已合并版本号重读', fragment:'已合并跨段起句',clause:'已衔接未完短句',field:'已合并跨段参数重读',restart:'已整理口误重读',spelling:'已合并技术名词重读',port:'已核对端口改口',
    resume:'保留前文并合并重新起句', modifier:'已合并跨段修饰词重读' },
  ending: { kept: '尾字复听后保留原稿', restored: '复听补回尾字' },
  repeat: { replayed: '已忽略相同录音', retained: '文字相同，保留重读', review: '已去除复核重复前文' },
  result: { same: '复核一致', revised: '复核已调整', partial: '仅采纳局部纠错', guarded: '校验后保留原稿' },
  review: { success: '复核成功', fallback: '手机回退', timeout: '复核超时', skipped: '跳过精修' },
  route: { light: '电脑仅实时识别', unacked: '未收到上传确认', waiting: '已确认收件，等待结果', local: '积压期间仅用手机' },
  filter: { pending: '未覆盖已编辑文字或无法恢复', text: '复核后无法安全定位', protected: '保护关键字或数字', cut: '已过滤',
    shortKeep:'短句可能是回答或缺少主讲人证据，已保留' }
};
function segmentLog(log) {
  if (!Array.isArray(log)) return [];
  return log.slice(-32).filter(row => Number.isInteger(row?.frame) && row.frame > 0 && row.frame <= 100000).map(row => {
    const entry = measurements(row, ['frame','gap','duration','rawSize','finalSize','revisionMs','contextMs',
      'sendWaitMs','backlogMs','ackMs','afterAckMs','inputQueueMs','queueMs','inferenceMs','processingMs','transferMs','roundTripMs']);
    for (const [name,values] of Object.entries(labels)) {
      if (typeof row[name] === 'string' && Object.hasOwn(values, row[name])) entry[name] = row[name];
    }
    return entry;
  });
}

const timeouts = { tail: '停止后等待复核超时', frame: '片段复核往返超时', host: '电脑处理超时' };
const engineName = /^(?:配对电脑|系统听写|手机识别|(?:X-ASR (?:160|480) ms|Zipformer|Paraformer)(?: · 手机| \+ (?:配对电脑|aliyun|doubao|tencent)))$/;

function measurements(data, fields) {
  const result = {};
  for (const key of fields) {
    const value = data?.[key];
    if (Number.isFinite(value) && value >= 0 && value <= 86400000) result[key] = Math.round(value);
  }
  return result;
}

// Similarities are rounded to thousandths by the phone. Keep aggregates
// only. Neither raw token positions nor voice vectors belong in storage.
function speakerLog(log) {
  if (!Array.isArray(log)) return [];
  return log.slice(-32).filter(row => Number.isInteger(row?.frame) && row.frame > 0 && row.frame <= 100000 &&
    typeof row.reason === 'string' && Object.hasOwn(speakerReasons, row.reason)).map(row => {
      const item = { ...measurements(row, ['frame', 'ms', 'windows', 'dense', 'anchors', 'gap','changes','rechecks']), reason: row.reason };
      for (const key of ['localOwner','single','shortCheck','confirmed']) if (row[key] === true) item[key] = true;
      if (typeof row.detail === 'string' && Object.hasOwn(speakerDetails, row.detail)) item.detail = row.detail;
      for (const field of ['min','max','backgroundMatch']) {
        if (Number.isInteger(row[field]) && Math.abs(row[field]) <= 1000) item[field] = row[field];
      }
      return item;
    });
}

export function diagnosticRecord(timing, at = Date.now()) {
  const capture = timing.capture || {}, review = capture.review || {};
  return {
    at, engine: typeof timing.engine === 'string' && engineName.test(timing.engine) ? timing.engine : '语音输入',
    outcome: Object.hasOwn(outcomes, timing.outcome) ? timing.outcome : 'done',
    ...measurements(timing, ['duration', 'first', 'stop', 'revision', 'invalidPorts',
      'prepareMs', 'modelsMs', 'permissionMs', 'consentMs', 'readyMs']),
    capture: {
      focus: Object.hasOwn(focusNames, capture.focus) ? capture.focus : undefined,
      reusedModel: capture.reusedModel === true,
      speakerCheck: typeof capture.speakerCheck === 'boolean' ? capture.speakerCheck : undefined,
      speakerReference: Object.hasOwn(referenceStates, capture.speakerReference) ? capture.speakerReference : undefined,
      limited: capture.limited === true, degraded: capture.degraded === true,
      segmentLog: segmentLog(capture.segmentLog),
      speakerLog: capture.speakerCheck ? speakerLog(capture.speakerLog) : [],
      ...measurements(capture, ['setupMs', 'peakMs', 'micMs', 'onsetMs', 'firstDecodeMs', 'removedRepeats','retainedRepeats','speakerAnchors','speakerPartial', 'speakerMs', 'speakerCompared', 'speakerChanges', 'speakerFiltered',
        'speakerWindows', 'speakerShort', 'speakerMixed', 'speakerSkipped', 'speakerCandidates', 'speakerMaskMs',
        'speakerLearned', 'speakerRechecks', 'speakerSingleChecks', 'speakerShortChecks','speakerSequences',
        'sustainedMs','firstInputMs','firstQueueMs','reducedPreviews']),
      review: {
        ...measurements(review, ['connectMs', 'reconnects', 'backoffs', 'light', 'prefetched', 'tailDraft', 'roundTripMs', 'hostMs', 'transferMs', 'queueMs', 'phoneMs', 'waitMs','numberProbes','repairedNumbers','earlyParts','phraseProbes','localEdits']),
        ...measurements(review,['contextChecks','contextSkipped']),
        ...(review.votes ? {votes:measurements(review.votes,['same','phone','computer','refined','context','partial','protected','heard','matched'])} : {}),
        timeout: Object.hasOwn(timeouts, review.timeout) ? review.timeout : undefined,
        segments: measurements(review.segments, ['total', 'success', 'timeout', 'skipped', 'fallback'])
      }
    }
  };
}

export function diagnosticHistory(storage) {
  let records = [], temporary = false;
  try {
    const raw = JSON.parse(storage.getItem(storageKey));
    if (Array.isArray(raw)) records = raw.filter(item => Number.isSafeInteger(item?.at) && item.at > 0 && item.at < 8640000000000000)
      .slice(0, limit).map(item => diagnosticRecord(item, item.at));
  } catch { /* Corrupt or unavailable storage must never block recording. */ }
  function save() {
    try {
      if (records.length) storage.setItem(storageKey, JSON.stringify(records));
      else storage.removeItem(storageKey);
      temporary = false;
    } catch { temporary = true; }
  }
  return {
    get records() { return records; },
    get temporary() { return temporary; },
    add(timing) { records = [diagnosticRecord(timing), ...records.slice(0, limit - 1)]; save(); },
    clear() { records = []; save(); }
  };
}

function sections(item) {
  const c = item.capture, r = c.review, s = r.segments;
  const ms = n => n == null ? null : n + ' 毫秒';
  const count = n => n == null ? null : n + ' 段';
  const groups = [];
  const add = (title, fields) => {
    const rows = Object.entries(fields).filter(([,value]) => value != null);
    if (rows.length) groups.push({ title, rows });
  };
  add('听写', {
    '本次耗时': ms(item.duration), '启动到首字': ms(item.first), '结束到转写完成': ms(item.stop),
    '最近一段停顿至复核': ms(item.revision), [c.reusedModel ? '复用模型' : '加载模型']: ms(c.setupMs),
    '最长待识别音频': ms(c.peakMs), '手机收尾': ms(r.phoneMs),
    '去除重复': count(c.removedRepeats), '可能重读，已保留': count(c.retainedRepeats)
  });
  const difference = (end, start) => end >= start ? ms(end - start) : null;
  // Only completed edits count. In live delivery the editor can reject
  // a patch after the native recognizer has finished.
  const short=new Set(c.speakerLog.filter(row=>row.reason==='interlude').map(row=>row.frame));
  const tally=predicate=>count(c.segmentLog.filter(predicate).length);
  if (c.segmentLog.length) add('纠错明细 · 最近 '+c.segmentLog.length+' 段', {
    '整段改写被拦截':tally(row=>row.result==='guarded' || row.result==='partial' && row.guard),
    '安全局部纠错':tally(row=>row.result==='partial'),
    '补回缺字':tally(row=>row.ending==='restored' || row.decision==='boundary'),
    '整理口误':tally(row=>['resume','modifier','restart','fragment','field','spelling','version','port'].includes(row.join) ||
      ['restart','fieldRestart'].includes(row.decision)),
    '短句声纹不符':short.size? tally(row=>short.has(row.frame)):null,
    '其中已过滤':short.size? tally(row=>short.has(row.frame) && row.filter==='cut'):null
  });
  add('首次上屏', {
    '启动至准备完成': ms(item.prepareMs), '查询模型状态': ms(item.modelsMs),
    '麦克风权限检查': ms(item.permissionMs), '等待确认授权': ms(item.consentMs),
    '启动至录音就绪': ms(item.readyMs), '手机打开麦克风': ms(c.micMs),
    '开麦至持续强声': ms(c.sustainedMs), '持续强声至首字输入音频': difference(c.firstInputMs,c.sustainedMs),
    '首字时待识别': ms(c.firstQueueMs), '积压时减少预览': c.reducedPreviews ? c.reducedPreviews+' 次' : null,
    '开麦至检测到语音': ms(c.onsetMs), '检测到语音至手机出字': difference(c.firstDecodeMs, c.onsetMs),
    '检测到语音至上屏约': difference(item.first, item.readyMs + c.onsetMs)
  });
  if (c.speakerCheck === false) add('CAM++ 说话人比对', { '说话人比对': '未开启或未安装' });
  if (c.speakerCheck) add('CAM++ 说话人比对', {
    '主讲人参考声音': referenceStates[c.speakerReference], '参考片段': count(c.speakerAnchors),
    '参考质量': c.speakerReference === 'ready' && c.speakerLearned != null ?
      (c.speakerAnchors > 1 ? '多段相互印证' : '仅初始参考，局部过滤更严格') : null,
    '局部补充参考': count(c.speakerLearned), '连续人声复查': count(c.speakerRechecks),
    '其中单参考复查': count(c.speakerSingleChecks), '短句复查': count(c.speakerShortChecks),
    '比对片段': c.speakerCompared == null ? '未运行或不可用' : count(c.speakerCompared),
    '滑窗检查': c.speakerWindows == null ? null : c.speakerWindows + ' 次',
    '累计声纹计算': ms(c.speakerMs), '疑似变化': count(c.speakerChanges),
    '背景抑制处理音频': c.speakerMaskMs ? ms(c.speakerMaskMs) : null,
    '建议过滤': c.speakerCandidates > c.speakerFiltered ? count(c.speakerCandidates) : null,
    '主讲人过滤': c.speakerFiltered == null ? '未开启' : count(c.speakerFiltered),
    '其中局部过滤': count(c.speakerPartial),
    '连续背景声匹配': count(c.speakerSequences),
    '有声部分过短': count(c.speakerShort), '比对不一致，已保留': count(c.speakerMixed), '跳过比对': count(c.speakerSkipped)
  });
  add('分段复核', {
    '复核成功': s.total && s.success != null ? s.success + '/' + s.total + '（' + Math.round(100 * s.success / s.total) + '%）' : null,
    '超时': count(s.timeout), '跳过精修': count(s.skipped), '其他回退': count(s.fallback),
    '复用停顿预处理': count(r.prefetched),
    '长句提前精修': count(r.earlyParts), '数字复听': count(r.numberProbes),
    '分歧短语复听': count(r.phraseProbes), '按短语采纳纠错': count(r.localEdits),
    '跨段复听':count(r.contextChecks),'略过或提前结束复听':count(r.contextSkipped),
    '数字重读修正': r.repairedNumbers ? r.repairedNumbers+' 处' : null,
    '电脑仅实时识别': count(r.light), '积压或连续超时暂停复核': r.backoffs == null ? null : r.backoffs + ' 次',
    '收尾精修超出预算，保留手机稿': count(r.tailDraft),
    '复核重连': r.reconnects == null ? null : r.reconnects + ' 次',
    '建立连接': ms(r.connectMs), '最近一段电脑复核': ms(r.hostMs), '其中精修排队': ms(r.queueMs),
    '往返传输约': ms(r.transferMs), '最近一段传输及复核': ms(r.roundTripMs), '收尾等复核': ms(r.waitMs)
  });
  if (r.votes) {
    const v=r.votes;
    const total=['phone','computer','refined','context','partial'].reduce((n,k)=>n+(v[k]||0),0);
    const ratio=(n,d)=>d ? (n||0)+'/'+d+'（'+Math.round(100*(n||0)/d)+'%）' : null;
    add('纠错采纳 · 仅统计复核成功的分段', {
      '两端文字相同':count(v.same),'文字有分歧':count(total),'分歧中保留手机':ratio(v.phone,total),
      '分歧中采用电脑':ratio(v.computer,total),'精修短语':count(v.refined),'跨段确认':count(v.context),
      '合并多路':count(v.partial),'拦截可能误改':count(v.protected),'与精修文字一致':ratio(v.matched,v.heard)
    });
  }
  if (c.speakerLog.length) {
    groups.push({ title: '声纹明细 · 相似度范围', rows: c.speakerLog.map(row => {
      const value = n => (n / 1000).toFixed(3);
      const range = row.min == null || row.max == null ? '' :
        row.min === row.max ? value(row.min) : value(row.min) + '–' + value(row.max);
      return ['第 ' + row.frame + ' 段', [range, row.windows != null && row.windows + ' 窗',
        row.dense ? '加密检查 ' + row.dense + ' 窗' : '', row.anchors ? row.anchors + ' 段参考' : '',
        row.changes ? '连续异声 ' + row.changes + ' 次' : '',
        row.localOwner ? '从局部补充参考' : '', row.single ? '单参考复查' : row.rechecks ? '连续人声复查' : '',
        row.shortCheck ? '短句复查' : '',
        row.backgroundMatch!=null && '前段背景相似度 '+(row.backgroundMatch/1000).toFixed(3),
        ms(row.ms), speakerReasons[row.reason], speakerDetails[row.detail]].filter(Boolean).join(' · ')];
    }) });
  }
  if (c.segmentLog?.length) {
    groups.push({ title: '分段识别与纠错', rows: c.segmentLog.map(row => {
      const size = row.rawSize == null ? '' : row.rawSize + (row.finalSize != null && row.rawSize !== row.finalSize ? '→' + row.finalSize : '') + ' 字符';
      return ['第 ' + row.frame + ' 段', [row.duration != null && '录音 ' + ms(row.duration),
        row.gap != null && '前停顿 ' + ms(row.gap), size, labels.repeat[row.repeat],
        labels.boundary[row.boundary], labels.join[row.join], labels.ending[row.ending],
        labels.review[row.review], labels.route[row.route], labels.result[row.result], labels.decision[row.decision], labels.guard[row.guard],
        labels.vote[row.vote],labels.numeric[row.numeric],labels.contextState[row.contextState],row.contextMs!=null && '跨段复听 '+ms(row.contextMs),
        row.sendWaitMs != null && '待发 ' + ms(row.sendWaitMs),
        row.backlogMs != null && '未确认音频约 ' + ms(row.backlogMs),
        row.ackMs != null && '上传确认往返 ' + ms(row.ackMs),
        row.afterAckMs != null && '确认后等待 ' + ms(row.afterAckMs),
        row.inputQueueMs != null && '电脑接收排队 ' + ms(row.inputQueueMs),
        row.queueMs != null && '精修排队 ' + ms(row.queueMs),
        row.inferenceMs != null && '精修推理 ' + ms(row.inferenceMs),
        row.processingMs != null && '电脑处理 ' + ms(row.processingMs),
        row.transferMs != null && '传输往返约 ' + ms(row.transferMs),
        row.roundTripMs != null && '等待结果 ' + ms(row.roundTripMs),
        row.revisionMs != null && '停顿至复核 ' + ms(row.revisionMs), labels.filter[row.filter]].filter(Boolean).join(' · ')];
    }) });
  }
  const notes = [timeouts[r.timeout], c.limited && '手机已降低识别负载', c.degraded && '部分片段已回退至手机识别',
    item.invalidPorts && '有 ' + item.invalidPorts + ' 处端口号超出范围，请核对数字'].filter(Boolean);
  return { groups, notes };
}

const dateLabel = item => new Date(item.at).toLocaleString('zh-CN', { hour12: false });
const title = item => [item.engine, focusNames[item.capture.focus]].filter(Boolean).join(' · ');

export function diagnosticText(item) {
  const { groups, notes } = sections(item);
  return ['语音统计 · ' + dateLabel(item) + ' · ' + outcomes[item.outcome], title(item),
    ...groups.map(group => group.title + ' · ' + group.rows.map(row => row.join(' ')).join(' · ')), ...notes].join('\n');
}

export function installSpeechDiagnostics({ showSheet, closeSettingsMenu, copyText, element }) {
  let storage;
  try { storage = window.localStorage; } catch { /* Private browsing. */ }
  const history = diagnosticHistory(storage);
  const label = document.getElementById('speech-timing');
  let panel;

  function summary() {
    const recent = history.records[0];
    if (label) {
      label.hidden = !recent;
      label.textContent = recent ? ['最近一次语音', title(recent), outcomes[recent.outcome],
        recent.first != null && '启动到首字 ' + recent.first + ' 毫秒',
        recent.stop != null && '结束到转写完成 ' + recent.stop + ' 毫秒'].filter(Boolean).join(' · ') : '';
    }
    if (panel?.isConnected && panel.closest('dialog')?.open) render();
    else panel = undefined;
  }

  function render() {
    const records = history.records;
    panel.replaceChildren();
    if (!records.length) {
      panel.append(element('p', '暂无语音记录。完成一次语音输入后，在这里查看耗时、说话人比对和复核结果。'));
    } else {
      const select = element('select'), details = element('section');
      select.setAttribute('aria-label', '选择语音记录');
      records.forEach((item, index) => {
        const prefix = index === 0 ? '最近一次' : '第 ' + (index + 1) + ' 条';
        select.append(new Option(prefix + ' · ' + dateLabel(item) + ' · ' + outcomes[item.outcome], index));
      });
      function selectRecord() {
        const item = records[select.selectedIndex];
        const { groups, notes } = sections(item);
        const header = element('header'), copy = element('button', '复制诊断信息');
        copy.type = 'button';
        copy.onclick = async () => {
          try {
            await copyText(diagnosticText(item));
            copy.textContent = '已复制';
          } catch { copy.textContent = '复制失败，点此重试'; }
        };
        header.append(element('strong', title(item)), copy);
        details.replaceChildren(header);
        for (const note of notes) details.append(element('p', note, 'speech-warning'));
        for (const group of groups) {
          const list = element('dl');
          for (const [key, value] of group.rows) {
            const row = element('div');
            row.append(element('dt', key), element('dd', value));
            list.append(row);
          }
          details.append(element('h3', group.title), list);
        }
      }
      select.onchange = selectRecord;
      panel.append(select, details);
      selectRecord();
    }
    const footer = element('footer');
    footer.append(element('small', history.temporary ? '本机存储不可用，本次更改无法保存。' :
      '此设备当前站点只保留最近 20 次统计，不保存录音和转写正文。'));
    if (records.length) {
      const clear = element('button', '清空记录');
      clear.type = 'button';
      clear.onclick = () => {
        if (!window.confirm('清空本机的全部语音统计？')) return;
        history.clear();
        summary();
      };
      footer.append(clear);
    }
    panel.append(footer);
  }

  function open() {
    closeSettingsMenu();
    const sheet = showSheet('语音统计');
    panel = element('div', '', 'speech-stats');
    sheet.append(panel);
    render();
    sheet.scrollTop = 0;
  }

  document.getElementById('settings-speech-stats')?.addEventListener('click', open);
  document.getElementById('config-speech-stats')?.addEventListener('click', open);
  summary();
  return { record(timing) { history.add(timing); summary(); } };
}
