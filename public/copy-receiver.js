const params = new URLSearchParams(location.hash.slice(1));
const source = params.get('source');
const token = params.get('token');
const opener = window.opener;
const info = document.getElementById('info');
const allow = document.getElementById('allow');
const status = document.getElementById('status');
if (!opener || !/^https?:\/\//.test(source) || new URL(source).origin !== source || !/^[a-f0-9]{32}$/.test(token)) {
  info.textContent = '请在源电脑的会话或工作区菜单发起复制。';
} else {
  info.textContent = source + ' 请求在本机查看目录、复制项目与会话或双向同步文件。同步可读取文件并覆盖同名文件。请仅允许自己刚发起、且信任来源的操作。';
  allow.hidden = false;
  allow.onclick = () => {
    allow.hidden = true;
    status.textContent = '已连接。请回到源窗口选择目录并开始复制，完成前保持本页打开。';
    const channel = new MessageChannel();
    const port = channel.port1;
    let job;
    port.onmessage = async ({ data: { id, action, body } }) => {
      if (action === 'close') { port.close(); window.close(); return; }
      try {
        if (!['targets', 'folders', 'workspaces', 'begin', 'write', 'cancel', 'status', 'reconnect', 'verify', 'scan-dir', 'prepare', 'select', 'read', 'push'].includes(action) ||
            ((['write', 'cancel', 'status', 'read', 'push', 'select'].includes(action) || action === 'verify' && body.id) &&
             (!job || job !== body.id))) throw new Error('无效的接收或同步操作。');
        const response = await fetch('/api/configuration/copy/' + action, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        const result = await response.json();
        if (!response.ok) throw Object.assign(new Error(result.error || '请先配对目标电脑。'), { status: response.status });
        if (action === 'reconnect' && result.phase && !['missing', 'done'].includes(result.phase)) job = body.id;
        if (action === 'begin' || action === 'prepare') {
          job = result.id;
          if (result.lan?.urls?.length) status.textContent = '已就绪，支持局域网高速直传…';
        }
        if (action === 'write') status.textContent = result.dest ? '已保存到 ' + result.dest : '正在接收项目…';
        if (action === 'status' && result.result?.dest) status.textContent = '已保存到 ' + result.result.dest;
        port.postMessage({ id, result });
        if (action === 'cancel') job = undefined;
        if (result.dest && action === 'write') port.close();
      } catch (error) {
        status.textContent = error.message;
        port.postMessage({ id, error: error.message, status: error.status });
      }
    };
    opener.postMessage({ type: 'morai-copy', token }, source, [channel.port2]);
    window.focus();
  };
}
