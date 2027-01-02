function baseName(value) {
  return value.replace(/^['"]|['"]$/g, '').split(/[\\/]+/).at(-1);
}

function fileNames(value) {
  const matches = value.match(/"[^"\r\n]+\.[a-z\d]{1,12}"|'[^'\r\n]+\.[a-z\d]{1,12}'|[^\s'"|;,&(){}<>=$]+\.[a-z\d]{1,12}\b/gi) ?? [];
  return [...new Set(matches.filter(name => !/:\/\//.test(name)).map(baseName))].slice(0, 2).join('、');
}

function shellBody(value) {
  const shell = /^(?:&\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/.exec(value.trim());
  if (!shell) return value.trim();
  const executable = baseName(shell[1] ?? shell[2] ?? shell[3]).toLowerCase().replace(/\.exe$/, '');
  const args = shell[4];
  let body;
  if (['powershell', 'pwsh'].includes(executable)) body = /(?:^|\s)-(?:command|c)(?:\s+|:)([\s\S]+)/i.exec(args)?.[1];
  else if (['bash', 'sh', 'zsh'].includes(executable)) body = /(?:^|\s)-[a-z]*c\s+([\s\S]+)/i.exec(args)?.[1];
  else if (executable === 'cmd') body = /(?:^|\s)\/[ck]\s+([\s\S]+)/i.exec(args)?.[1];
  if (!body) return value.trim();
  const quote = body[0];
  return (['"', "'"].includes(quote) && body.endsWith(quote) ? body.slice(1, -1) : body).trim();
}

function actionTitle(action) {
  const location = typeof action.path === 'string' ? baseName(action.path) : '';
  if (action.type === 'read') return '读取 ' + (location || action.name || '文件');
  if (action.type === 'listFiles') return location ? '列出 ' + location + ' 的文件' : '列出目录文件';
  if (action.type === 'search') {
    const query = typeof action.query === 'string' ? action.query.trim().slice(0, 28) : '';
    return [location ? '搜索 ' + location : '搜索代码', query && '「' + query + '」'].filter(Boolean).join(' ');
  }
  return '';
}

function scriptTitle(script) {
  const morai = /启动 MORAI\.cmd/i.test(script);
  if (morai && /\bStart-Process\b/i.test(script)) return /\bStop-Process\b/i.test(script) ? '重启 MORAI 服务' : '启动 MORAI 服务';
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bpytest\b|\b(?:go|cargo|dotnet)\s+test\b/i.test(script)) {
    const syntax = /\bnode(?:\.exe)?\s+--check\s+([^\r\n;|]+)/i.exec(script);
    const files = syntax && fileNames(syntax[1]);
    return files ? '运行测试 · 检查 ' + files + ' 的语法' : '运行项目测试';
  }
  const nodeCheck = /\bnode(?:\.exe)?\s+--check\s+([^\r\n;|]+)/i.exec(script);
  if (nodeCheck) return '检查 ' + (fileNames(nodeCheck[1]) || 'JavaScript') + ' 的语法';
  const packageScript = /\b(npm|pnpm|yarn|bun)\s+run\s+([\w:-]+)/i.exec(script);
  if (packageScript) return '运行 ' + packageScript[1] + ' 脚本 ' + packageScript[2];
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:install|ci)\b/i.test(script)) return '安装项目依赖';
  if (/\bchromium\.launch\b|\bplaywright\b.*\btest\b/i.test(script)) return '运行浏览器测试';
  const explicitScript = /(?:^|[;&|\s])(?:node|python|python3)(?:\.exe)?\s+([^;\r\n|]+)/i.exec(script);
  if (explicitScript) {
    const args = explicitScript[1].trim();
    const file = !args.startsWith('-') && fileNames(args);
    if (file) return '运行 ' + file;
    const variable = /^\$([\w]+)$/.exec(args);
    if (variable) {
      const assignment = script.split(/\r?\n/).find(line => line.trimStart().startsWith('$' + variable[1] + '=') ||
        line.trimStart().startsWith('$' + variable[1] + ' ='));
      const name = assignment && fileNames(assignment);
      if (name) return '运行 ' + name;
    }
  }
  const psFile = /\b(?:powershell|pwsh)(?:\.exe)?['"]?\s+[^;\r\n]*?-File\s+([^\r\n;|]+)/i.exec(script);
  if (psFile && fileNames(psFile[1])) return '运行 ' + fileNames(psFile[1]);
  const web = /\b(?:curl(?:\.exe)?|Invoke-WebRequest|Invoke-RestMethod|fetch)\b/i.test(script);
  const url = web && /https?:\/\/[a-z\d.-]+(?::\d+)?[/-]?[^\x60'"\s?#),;\]}]*/i.exec(script);
  if (url) {
    const address = URL.parse(url[0]);
    if (address) return '请求 ' + address.host + (address.pathname === '/' ? '' : address.pathname);
  }
  const dns = /\b(?:Resolve-DnsName|nslookup)\s+['"]?([a-z\d.-]+\.[a-z]{2,})/i.exec(script);
  if (dns) return '查询 ' + dns[1] + ' 的 DNS 记录';
  const listen = /\bGet-NetTCPConnection\b[^\r\n;|]*-LocalPort\s+(\d+)/i.exec(script);
  if (listen) return '检查 ' + listen[1] + ' 端口';
  if (/\bdesktop\.owner\(/.test(script)) return '检查 Codex 会话连接';
  if (/\bapp\.asar\b/i.test(script)) return '检查 Codex 安装包';
  if (/\b(?:Get-CimInstance|Get-Process)\b/i.test(script)) return '查看进程信息';
  const search = /\b(?:rg|grep)(?:\.exe)?\s+([^\r\n;]+)/i.exec(script);
  if (search) {
    const files = fileNames(search[1]);
    return /^\s*--files\b/.test(search[1]) ? '查找项目文件' : '搜索 ' + (files || '代码');
  }
  const read = /\b(?:Get-Content|cat|head|tail)\s+([^\r\n;|]+)/i.exec(script);
  if (read) return '读取 ' + (fileNames(read[1]) || read[1].trim());
  const list = /\b(?:Get-ChildItem|ls|dir)\s+([^\r\n;|]+)/i.exec(script);
  if (list) return '列出 ' + (fileNames(list[1]) || '目录文件');
  if (/\bTest-Path\b/i.test(script)) return '检查文件是否存在';
  if (/^Get-Date\b/i.test(script)) return '查看当前时间';
  const git = /\bgit\s+(status|diff|log|show|fetch|pull|push|commit)\b/i.exec(script);
  if (git) return ({
    status: '查看 Git 工作区状态', diff: '查看 Git 差异', log: '查看 Git 提交记录', show: '查看 Git 对象',
    fetch: '获取远端 Git 更新', pull: '拉取 Git 更新', push: '推送 Git 更新', commit: '创建 Git 提交'
  })[git[1].toLowerCase()];
  const inline = /(?:\|\s*|^)(node|python|python3)(?:\.exe)?\s+(?:--input-type=module\b|-e\b|-c\b|-)/im.exec(script);
  if (inline) return '运行内联 ' + (inline[1].toLowerCase() === 'node' ? 'Node.js' : 'Python') + ' 脚本';
  const first = script.split(/\r?\n/).find(line => line.trim())?.trim() || '';
  return first.replace(/^("(?:[^"]+[\\/])[^"]+"|'(?:[^']+[\\/])[^']+'|[^\s]+[\\/][^\s]+)(?=\s|$)/, name => baseName(name));
}

export function commandTitle(item) {
  const actions = item.commandActions ?? [];
  const classified = [...new Set(actions.map(actionTitle).filter(Boolean))].slice(0, 2).join(' · ');
  const raw = (actions.length === 1 && actions[0].command) || item.command || '';
  const title = (classified || scriptTitle(shellBody(raw).slice(0, 16_000))).replace(/\s+/g, ' ').trim();
  return title.length > 80 ? title.slice(0, 79) + '…' : title || '运行命令';
}
