const STORAGE_KEY = 'morai:ui-lang';
const VALID_LOCALES = new Set(['zh-CN', 'en']);

const listeners = new Set();
let persistHook = null;
let currentLocale = readStoredLocale();
let observer = null;
let applyingDom = false;

const origTextNodes = new WeakMap();
const origAttrs = new WeakMap();

const SKIP_SELECTOR = [
  '[data-no-ui-i18n]',
  'script',
  'style',
  'code',
  'pre',
  'textarea',
  '.markdown',
  '.message-text',
  '.message-translated',
  '.reasoning-translated',
  '.thread-row strong',
  '.thread-row .thread-preview',
  '.workspace-toggle > span',
  '.workspace-toggle small',
  '#workspace-name',
  '#thread-name',
  '#chatgpt-title',
  '.terminal-text',
  '.diff-output',
  '.code-block',
  '.fulltext-hit'
].join(', ');

export const ZH_TO_EN = Object.freeze({
  // Topbar & Sidebar
  '收起会话侧栏': 'Collapse sidebar',
  '展开会话侧栏': 'Expand sidebar',
  '拖动调整会话侧栏宽度': 'Drag to resize sidebar',
  '调整会话侧栏宽度': 'Resize sidebar',
  '切换会话 / 工作区': 'Switch session / workspace',
  '选择 ChatGPT 对话': 'Select ChatGPT chat',
  '选择对话': 'Select chat',
  '切换电脑': 'Switch computer',
  '客户端与设置': 'Clients & Settings',
  '客户端与常用设置': 'Clients & Quick Settings',
  '对话': 'Chat',
  '会话模式': 'Conversation mode',
  '会话与工作区': 'Sessions & Workspaces',
  '会话分组': 'Session grouping',
  '新建会话': 'New Chat',
  '新建工作区': 'New Workspace',
  '新建对话': 'New Chat',
  '连接能力': 'Capabilities',
  '远程画面': 'Remote Screen',
  '打开远程画面': 'Open Remote Screen',
  '最近会话': 'Recent',
  '按工作区': 'By Workspace',
  '搜索会话或工作区': 'Search chats or workspaces',
  '搜索最近对话': 'Search recent chats',
  '刷新': 'Refresh',
  '刷新中': 'Refreshing',
  '刷新会话和工作区': 'Refresh chats & workspaces',
  '刷新 ChatGPT 对话': 'Refresh ChatGPT chats',
  '置顶': 'Pinned',
  '没有匹配的会话': 'No matching chats',
  '暂无会话': 'No chats yet',
  '桌面侧栏当前未显示该工作区的会话。': 'No sessions visible for this workspace in desktop sidebar.',
  '展开更多': 'Show more',
  '收起': 'Collapse',
  '使用对话链接': 'Open via chat link',
  'ChatGPT 对话链接': 'ChatGPT chat URL',
  '引入': 'Import',
  '打开': 'Open',
  '手机登录 ChatGPT': 'Sign in ChatGPT on phone',
  '重新连接 ChatGPT': 'Reconnect ChatGPT',
  '打开配置中心': 'Open Settings',
  '复制文件夹路径': 'Copy folder path',

  // Quick settings menu
  '切换客户端': 'Switch Client',
  '常用设置': 'Quick Settings',
  '更多常用设置': 'More Quick Settings',
  '点按设置旁的锁图标可防止误触，再次点按即可解锁。': 'Tap the lock beside a setting to prevent accidental changes. Tap again to unlock.',
  '自定义': 'Customize',
  '展开全部': 'Show all',
  '自定义常用设置': 'Customize Quick Settings',
  '勾选要显示的项目，使用箭头调整顺序。': 'Select what to show. Use the arrows to change the order.',
  '点「自定义」添加常用设置。': 'Choose Customize to add quick settings.',
  '已选项目': 'Selected',
  '更多设置': 'More settings',
  '暂不可用': 'Unavailable',
  '清空选择': 'Clear all',
  '恢复默认': 'Reset',
  '上移': 'Move up',
  '下移': 'Move down',
  '无法保存，请检查本地存储后重试。': 'Could not save. Check local storage and try again.',
  '本机离线听写（不上传录音）': 'Offline dictation on this device',
  '语音降噪': 'Noise reduction',
  '任务提示音': 'Task sounds',
  '自定义提示音': 'Customize sounds',
  '系统通知': 'System notifications',
  '下载记录与进度': 'Downloads',
  '外观': 'Theme',
  '外观主题': 'Appearance theme',
  '浅色': 'Light',
  '深色': 'Dark',
  '自动': 'Auto',
  '系统语言': 'Language',
  '界面语言': 'Interface Language',
  '全局翻译': 'Auto Translate',
  '内容翻译': 'Content Translation',
  '译文显示': 'Display',
  '仅译文': 'Translated',
  '译文': 'Translated',
  '双语': 'Bilingual',
  '原文': 'Original',
  '运行中发送': 'While busy',
  '运行中发送方式': 'Send while busy',
  '排队': 'Queue',
  '引导': 'Steer',
  '取消发送': 'Cancel send',
  '正在取消…': 'Cancelling…',
  '已取消发送，内容已放回输入框。': 'Send cancelled. The message is back in the composer.',
  '取消发送失败，请稍后重试。': 'Could not cancel the message. Try again shortly.',
  '无法取消这条排队消息。': 'This queued message cannot be cancelled.',
  '这条消息已离开队列，无法取消发送。': 'This message has already left the queue.',
  '这条消息正在提交，请等它进入桌面队列后再取消。': 'This message is being submitted. Cancel it once it reaches the desktop queue.',
  '正在处理队列消息，请稍后重试。': 'A queue action is in progress. Try again shortly.',
  '消息过长，请分开发送。': 'The message is too long. Split it into smaller messages.',
  '每条消息最多 10 个附件。': 'You can attach up to 10 files per message.',
  '附件合计最多 40 MB。': 'Attachments cannot exceed 40 MB in total.',
  '选择文件': 'Choose files',
  '引用电脑上的文件夹': 'Reference a folder on this computer',
  '上传文件夹（ZIP）': 'Upload a folder (ZIP)',
  '引用文件夹路径': 'Reference a folder path',
  '文件夹完整路径': 'Full folder path',
  '只把路径加入草稿，不上传文件夹内容。': 'Only the path is added to the draft. No folder contents are uploaded.',
  '未能识别完整路径。请选择电脑上的文件夹，或粘贴路径。': 'The full path could not be detected. Choose a folder on the computer or paste its path.',
  '选择电脑上的文件夹': 'Choose a folder on this computer',
  '使用此文件夹': 'Use this folder',
  '加入路径': 'Insert path',
  '请选择文件夹或粘贴完整路径。': 'Choose a folder or paste its full path.',
  '打包上传 ZIP': 'Upload as ZIP',
  '文件夹在其他设备上时可选择上传，ZIP 可能包含隐藏文件。': 'If the folder is on another device, you can upload it as a ZIP. Hidden files may be included.',
  '引用路径只会发送文字。需要 ChatGPT 阅读文件内容时，请上传文件。': 'A path is sent as text. Upload files if you want ChatGPT to read their contents.',
  '松开以添加文件或文件夹': 'Drop to attach files or folders',
  '文件夹可引用路径或打包上传': 'Insert a folder path or upload a ZIP',
  '可拖入文件或文件夹。电脑上的文件夹可直接引用路径，其他设备上的文件夹可打包上传。': 'Drop files or folders into the chat. Reference folders on the connected computer by path, or upload folders from other devices as ZIP files.',
  '每条消息最多 10 个附件，合计 40 MB。单张图片最多 12 MB，其他文件每个最多 20 MB。': 'Up to 10 attachments and 40 MB per message. Each image can be up to 12 MB and other files up to 20 MB each.',
  '给 ChatGPT 发消息（可拖入文件或文件夹）…': 'Message ChatGPT or drop files and folders…',
  '正在打包文件夹…': 'Preparing folder archive…',
  '正在上传附件…': 'Uploading attachments…',
  '文件夹太大，请分批添加或先压缩到 20 MB 以内。': 'Folder too large. Split it into batches or compress it to 20 MB or less.',
  '无法读取拖入的项目，请改用文件选择器或先压缩文件夹。': 'Cannot read this item. Use the file picker or zip the folder first.',
  '文件名无效。': 'Invalid file name.',
  '排队模式': 'Queue mode',
  '引导模式': 'Steer mode',
  '已切换为引导模式。': 'Switched to Steer mode.',
  '已切换为排队模式。': 'Switched to Queue mode.',
  '优先发送': 'Send next',
  '已置为下一条发送': 'Moved to the front of the queue',
  '已请求优先发送': 'Priority send requested',
  '已排队 · 优先发送': 'Queued · Next to send',
  '未引导 · 下轮优先发送': 'Not steered · First in line for the next turn',
  '未引导 · 已排队，请升级 Kimi Code': 'Queued instead of steered · Update Kimi Code',
  '当前连接无法引导，将优先排队': 'Steering is unavailable on this connection. Sending next.',
  '当前功能按实际接口启用，无需仅因版本不同而降级。': 'Available features depend on this connection. A different version alone does not require a downgrade.',
  '请在空闲后重新连接 Kimi Code 并检查版本。': 'When idle, reconnect Kimi Code and check its version.',
  '当前 Kimi Code 缺少引导接口，请检查版本。': 'This Kimi Code connection lacks the steering API. Check its version.',
  '当前 Kimi Code 缺少审批与提问接口，请检查版本。': 'This Kimi Code connection lacks the interactions API. Check its version.',
  '正在上屏…': 'Sending…',
  '正在引导…': 'Steering…',
  '已请求引导': 'Steering requested',
  '已发送引导': 'Steering message sent',
  '引导失败，请稍后重试。': 'Could not steer. Try again shortly.',
  '已加入排队，等待当前回复完成': 'Queued until the current reply finishes',
  '已排队 · 等待当前回复完成': 'Queued · Waiting for current reply',
  '显示语音输入': 'Voice input',
  '语音触发': 'Voice trigger',
  '语音触发方式': 'Voice trigger mode',
  '点击': 'Tap',
  '长按': 'Hold',
  '语音上屏': 'Voice mode',
  '语音上屏方式': 'Voice delivery mode',
  '实时': 'Live',
  '整段': 'Whole',
  '预览精修': 'Hybrid',
  '语音栏位': 'Voice layout',
  '语音按钮位置': 'Voice button layout',
  '单语音键': 'Single',
  '独立行': 'Bar',
  '工具栏': 'Toolbar',
  '上下文圆环': 'Context ring',
  'Token 数值': 'Token count',
  '剩余额度': 'Quota remaining',
  '自动朗读回复': 'Auto-read replies',
  '任务完成/审批提示音': 'Completion / approval sound',
  '浏览器系统通知': 'Browser notifications',
  '公网连接角标': 'Relay status badge',
  '窗口悬浮桌宠': 'Floating pet',
  '桌宠形象': 'Pet avatar',
  '悬浮桌宠形象': 'Floating pet avatar',
  '星环': 'Orbit',
  '桃桃': 'Peach',
  '青芽': 'Sprout',
  '月兔': 'Luna',
  '冰蓝光环 · 星光眼': 'Ice-blue halo · Starlit eyes',
  '蜜桃猫耳 · 弯弯笑眼': 'Peach cat ears · Smiling eyes',
  '薄荷新芽 · 圆环眼': 'Mint leaves · Ring eyes',
  '月金长耳 · 琥珀眼': 'Golden ears · Amber eyes',
  '桌宠大小': 'Pet size',
  '桌宠显示大小': 'Pet display size',
  '常用桌宠大小': 'Pet size presets',
  '常用桌宠透明度': 'Pet opacity presets',
  '缩小桌宠': 'Decrease pet size',
  '放大桌宠': 'Increase pet size',
  '已保存到形象库。解锁桌宠形象后即可切换。': 'Saved to the gallery. Unlock the pet avatar to switch.',
  '桌宠透明度': 'Pet opacity',
  '桌宠工坊 / 自定义': 'Pet Studio / Custom',
  '详细设置': 'Full Settings',
  '清空记录': 'Clear history',
  '语音中有端口号超出 0–65535 范围，请核对数字。': 'A dictated port is outside the range 0–65535. Check the digits.',
  '退出到主页': 'Return to Home',

  // Pairing & Relay
  '配对电脑': 'Pair Computer',
  '继续上次连接': 'Reconnect to Last Computer',
  '输入长效配对码，或扫描电脑管理页中对应地址的二维码。': 'Enter the long-term pairing code or scan the QR code on your computer.',
  '配对码': 'Pairing code',
  '输入配对码': 'Enter pairing code',
  '配对': 'Pair',
  '记住配对码': 'Remember pairing code',
  '扫码配对': 'Scan QR',
  '公网连接方式': 'Public relay sign-in method',
  '账号登录': 'Account Sign-in',
  '账号邮箱': 'Email',
  '密码': 'Password',
  '请输入密码（至少 8 位）': 'Enter password (min 8 chars)',
  '登录并查找在线电脑': 'Sign in & find online PCs',
  '没有账号？免费注册': 'No account? Sign up free',
  '已有账号？返回登录': 'Have an account? Sign in',
  '订阅与密钥管理 ↗': 'Subscription & Keys ↗',
  '门户': 'Portal',
  '退出': 'Sign out',
  '复制': 'Copy',
  '已复制': 'Copied',
  '复制失败': 'Copy failed',
  '授权': 'Authorize',
  '输入电脑端配对码完成首次授权': 'Enter PC pairing code for first-time authorization',
  '改用扫码授权': 'Use QR scan instead',
  '返回列表': 'Back to list',
  '扫描电脑端公网二维码': 'Scan PC Public QR Code',
  '或粘贴公网配对链接': 'Or paste public pairing link',
  '连接': 'Connect',

  // Composer & Chat & Transcript
  '发送': 'Send',
  '停止': 'Stop',
  '语音输入': 'Voice input',
  '恢复原文': 'Restore original',
  '发送消息': 'Send message',
  '给当前会话发消息…': 'Message current session…',
  '给 ChatGPT 发消息…': 'Message ChatGPT…',
  '输入消息，Enter 发送，Shift+Enter 换行': 'Type a message, Enter to send, Shift+Enter for newline',
  '附加文件': 'Attach files',
  '添加参考': 'Add reference',
  '工作区文件': 'Workspace files',
  '复制路径': 'Copy path',
  '下载文件': 'Download file',
  '再次下载': 'Download again',
  '用其他应用打开': 'Open with another app',
  '打开已保存的文件': 'Open the saved file',
  '用其他应用打开已保存的文件': 'Open the saved file with another app',
  '分享工作区当前版本': 'Share the current workspace version',
  '选择应用打开': 'Choose an app',
  '正在准备文件…': 'Preparing file…',
  '此格式暂不支持预览。': 'Preview is unavailable for this format.',
  '当前设备无法预览此格式。': 'This device cannot preview this format.',
  '可用其他应用打开。': 'Open it with another app.',
  '请下载原文件。': 'Download the original file to view it.',
  '请从浏览器下载列表选择应用打开此文件。': 'Choose an app from your browser’s downloads to open this file.',
  '全屏预览': 'Full screen',
  '还原大小': 'Restore size',
  '拖动调整预览宽度': 'Drag to resize preview width',
  '拖动调整预览高度': 'Drag to resize preview height',
  '网页终端': 'Web terminal',
  '终端': 'Terminal',
  '继续阅读': 'Read more',
  '重新加载': 'Reload',
  '加载更多': 'Load more',
  '重试': 'Retry',
  '正在加载…': 'Loading…',
  '暂无输出': 'No output',
  '自动换行': 'Word wrap',
  '显示行号': 'Show line numbers',
  '隐藏行号': 'Hide line numbers',
  '开启自动换行': 'Enable word wrap',
  '关闭自动换行': 'Disable word wrap',
  '纯文本': 'Plain text',
  '朗读回复': 'Read reply aloud',
  '回复朗读': 'Reply playback',
  '朗读列表': 'Reading list',
  '列表': 'List',
  '正在朗读': 'Reading',
  '待朗读': 'Queued',
  '已读完': 'Finished',
  '已跳过': 'Skipped',
  '已暂停': 'Paused',
  '暂停朗读': 'Pause reading',
  '继续朗读': 'Resume reading',
  '移除当前朗读': 'Remove current reply',
  '定位当前朗读': 'Go to the reply being read',
  '定位当前回复': 'Go to current reply',
  '从这里开始朗读': 'Read from here',
  '清空列表': 'Clear list',
  '点击 AI 回复旁的朗读按钮即可加入列表。': 'Tap the speaker beside an AI reply to add it here.',
  '点击任意回复，从该条开始朗读。': 'Tap a reply to start reading from there.',
  '正在定位朗读原文…': 'Finding the original reply…',
  '定位朗读原文失败，请重试。': 'Could not locate the original reply. Try again.',
  '朗读对应的会话暂不可用。': 'The original conversation is unavailable.',
  '暂时未找到朗读对应的回复。': 'Could not find the original reply.',
  '停止当前朗读': 'Stop reading',
  '朗读回复（播放中将自动排队）': 'Read reply aloud (queues automatically)',
  '推理摘要': 'Reasoning',
  '思考过程': 'Thinking',
  '执行过程': 'Execution',
  '工具调用': 'Tool Call',
  '运行命令': 'Run command',
  '工具': 'Tool',
  '工具输出图片': 'Tool output image',
  '变更文件': 'Changed files',
  '文件变更': 'File changes',
  '此文件没有可显示的 diff。': 'No diff available for this file.',
  '待办': 'Todo',
  '待处理': 'Pending',
  '消息中心': 'Message center',
  '推荐追问': 'Suggested follow-ups',
  '隐藏这条建议': 'Dismiss this suggestion',
  '填入': 'Insert',
  '暂时无法提交，请确认答案后重试。': 'Unable to submit. Check your answer and try again.',
  'MORAI 会逐次自动同意 Kimi 的工具审批，包括执行高风险命令、删除文件和访问敏感文件。问题仍由你回答。': 'MORAI automatically approves each Kimi tool request, including high-risk commands, file deletion, and sensitive file access. You still answer questions.',
  '已开启 YOLO。MORAI 未能自动处理这次工具审批，请手动确认。': 'YOLO is on. MORAI could not approve this tool call automatically. Please review it.',
  '上次查看': 'Last viewed',
  '会话摘要': 'Conversation summary',
  '最近已读 · 24 小时': 'Read in the last 24 hours',
  '开启系统通知': 'Enable notifications',
  '关闭系统通知': 'Disable notifications',
  '接收各电脑的待处理和完成提醒，后台运行时会显示常驻通知。': 'Get requests and completion alerts from all computers. A persistent notification appears while monitoring.',
  '全部': 'All',
  '待审批': 'Approval',
  '待确认': 'Confirm',
  '待回答': 'Question',
  '已完成未读': 'Unread',
  '当前': 'Current',
  '在线': 'Online',
  '离线': 'Offline',
  '连接中': 'Connecting',
  '需要授权': 'Access required',
  '需要配对': 'Pairing required',
  '请更新电脑端': 'Update desktop app',
  '电脑身份已变更': 'Computer identity changed',
  '连接失败': 'Connection failed',
  '授权查看': 'Allow access',
  '打开并配对': 'Open and pair',
  '暂无会话动态': 'No chat activity',
  '未命名会话': 'Untitled chat',
  '目标会话暂不可用，请刷新消息中心。': 'Chat unavailable. Refresh the message center.',
  '计划': 'Plan',
  '进行中': 'In progress',
  '等待中': 'Pending',
  '已完成': 'Completed',
  '失败': 'Failed',
  '已拒绝': 'Declined',
  '已中断': 'Interrupted',
  '超时': 'Timed out',
  '运行中': 'Running',
  '等待启动': 'Starting',
  '已停止': 'Stopped',
  '不可用': 'Unavailable',
  '这一轮已停止': 'This turn was stopped',
  '这一轮执行失败，请重试。': 'This turn failed. Please try again.',
  '语音会话转写': 'Voice transcript',
  '没有转写文字。': 'No transcript text.',
  '附加信息': 'Context',
  '你发送的消息': 'Your message',
  '助手回复': 'Assistant reply',
  '交给另一个助手': 'Hand off to another assistant',
  '这台电脑暂无可接收交接的其他助手。': 'No other assistant on this computer can receive a handoff.',
  '请选择助手': 'Select an assistant',
  '请选择会话': 'Select a conversation',
  '目标助手': 'Target assistant',
  '目标会话': 'Target conversation',
  '原会话': 'Original conversation',
  '打开原会话': 'Open original conversation',
  '文件路径': 'File path',
  '交接内容（可编辑）': 'Handoff content (editable)',
  '确认发送': 'Confirm and send',
  '重试发送': 'Retry send',
  '发送超时 · 未确认是否送达': 'Send timed out · Delivery unknown',
  '发送超时 · 尚未发送': 'Send timed out · Not sent',
  '核对发送结果': 'Check delivery',
  '原消息可能已送达。请先核对会话，重复发送可能让任务执行两次。': 'The original message may have arrived. Check the conversation first. Resending could run the task twice.',
  '核对回执并重试': 'Check receipt and retry',
  '仅移除本地记录': 'Remove local copy only',
  '等待桌面确认…': 'Waiting for desktop confirmation…',
  '移除': 'Remove',
  '移除本地记录？': 'Remove local copy?',
  '只移除这条消息在本机的发送记录，不会撤回消息或停止桌面任务。': 'This only removes the send record on this device. It won’t recall the message or stop the task on the desktop.',
  '原消息已送达，无需重发。': 'The original message was delivered. No retry needed.',
  '原消息已取消。': 'The original message was cancelled.',
  '桌面仍在发送，请稍后再核对。': 'The desktop is still sending. Check again shortly.',
  '暂时无法核对发送结果，请稍后重试。': 'Could not check delivery. Try again shortly.',
  '请等待会话接通后重试。': 'Wait for the conversation to connect and try again.',
  '预览包含已加载的内容。返回原会话可加载更多。': 'This preview includes the loaded content. Return to the conversation to load more.',
  '长内容将作为 Markdown 附件随消息发送。': 'Long content will be sent as a Markdown attachment.',
  '交接内容超过附件大小限制，请缩小选择范围。': 'The handoff exceeds the attachment size limit. Select a shorter excerpt.',
  '正在加载目标会话…': 'Loading conversations…',
  '该助手还没有可选会话。': 'This assistant has no conversations to select.',
  '目标助手当前为只读，连接后可重试。': 'The target assistant is read-only. Connect it and try again.',
  '加载目标会话失败，请重试。': 'Could not load conversations. Try again.',
  '正在加入发送队列…': 'Adding to the send queue…',
  '交接未能加入发送队列，请重试。': 'Could not queue the handoff. Try again.',
  '交接已加入发送队列，目标会话接通后自动发送。': 'Handoff queued. It will send when the target conversation connects.',
  '目标会话暂不可用。重新打开该会话后将继续发送队列中的交接。': 'The target conversation is unavailable. Reopen it to send the queued handoff.',
  '当前电脑已切换，请重新打开交接。': 'The connected computer changed. Reopen the handoff.',
  '提问': 'User message',
  '附件：{name}': 'Attachment: {name}',
  '未命名附件': 'Unnamed attachment',
  '图片': 'Image',
  '生成图片': 'Generated image',
  '查看原图': 'View full image',
  '图片无法加载：{name}': 'Image unavailable: {name}',
  '查看原尺寸长图': 'Open full-size image',
  '无法加载长图排版样式。': 'Could not load the image layout.',
  'MORAI 对话分享': 'MORAI Conversation',
  '由 MORAI 生成 · {date}': 'Exported by MORAI · {date}',
  '过程说明': 'Progress update',
  '生成分享长图': 'Share as an image',
  '起始消息': 'Start message',
  '结束消息': 'End message',
  '加载更早消息': 'Load earlier messages',
  '正在加载更早消息…': 'Loading earlier messages…',
  '加载更早消息失败，请重试。': 'Could not load earlier messages. Please try again.',
  '生成长图': 'Generate image',
  '当前对话暂无可导出的文字消息。': 'This conversation has no text messages to export.',
  '结束消息须在起始消息处或之后。': 'The end message must be at or after the start message.',
  '正在绘制分享长图…': 'Generating image…',
  '对话分享长图': 'Conversation image',
  '保存 PNG 长图': 'Save PNG',
  '系统分享': 'Share',
  '部分消息读取失败，请重试。': 'Could not load some messages. Please try again.',
  '生成分享长图失败。': 'Could not generate the image.',
  '无法生成分享图片。': 'Could not generate the image.',
  '无法生成分享图片，请缩小导出范围后重试。': 'Could not generate the image. Select a shorter range and try again.',
  '所选内容太长，无法生成单张图片，请缩小导出范围。': 'The selected content is too long for one image. Select a shorter range.',
  '会话轮次': 'Conversation turn',
  '已选择': 'Selected',
  '修改': 'Edit',
  '提交答案': 'Submit answers',
  '或填写其他答案': 'Or enter another answer',
  '填写答案': 'Enter an answer',
  '电脑上的文件已更改，请重新下载。': 'The file on the computer has changed. Download it again.',
  '多次尝试续传失败，请检查网络和电脑连接后重新下载。': 'Could not resume the download. Check the network and computer connection, then try again.',
  '翻译': 'Translate',
  '翻译中…': 'Translating…',
  '查看原文': 'Original',
  '查看译文': 'Translated',
  '重新翻译': 'Retranslate',
  '译文（点击切换原文）': 'Translated (click to show original)',
  '翻译此回复': 'Translate this reply',
  '切换原文 / 译文': 'Toggle original / translation',
  '后台任务已完成': 'Background task completed',
  '后台任务超时': 'Background task timed out',
  '后台任务已停止': 'Background task stopped',
  '后台任务已断开': 'Background task disconnected',
  '后台任务失败': 'Background task failed',
  '后台通知': 'Background notice',

  // Configuration Center
  '配置中心': 'Settings',
  '日常使用': 'Everyday use',
  '语音中心': 'Voice',
  '账号与工作': 'Accounts & work',
  '新会话默认': 'New chat defaults',
  '任务与通知': 'Tasks & notifications',
  '连接与管理': 'Connections & admin',
  '配对与二维码': 'Pairing & QR codes',
  '网络入口': 'Network access',
  '配置迁移': 'Transfer settings',
  '主力机共享': 'Primary computer',
  '管理的电脑': 'Computer to manage',
  '仅切换下方的共享设置，当前会话保持连接。': 'Change which computer you manage here without disconnecting your chat.',
  '正在连接所选电脑…': 'Connecting to the selected computer…',
  '主力机在线处理请求，服务密钥留在主力机。客户端、账号、MCP、权限和项目仍由各台电脑管理。': 'The primary computer processes requests while online and keeps the service keys. Each computer manages its own clients, accounts, MCP, permissions and projects.',
  '要跟随的主力机': 'Primary computer to follow',
  '主力机邀请': 'Invitation from primary computer',
  '粘贴主力机邀请': 'Paste invitation',
  '停止跟随': 'Stop following',
  '跟随其他主力机': 'Follow a primary computer',
  '切换主力机或调整服务': 'Change primary computer or services',
  '邀请副机': 'Invite another computer',
  '撤销授权': 'Revoke access',
  '管理共享': 'Manage sharing',
  '推送配置来源': 'Push settings from',
  '当前连接': 'Connected to',
  '本机（主力机）': 'This computer (primary)',
  '本机配置': 'Local settings',
  '发送测试通知': 'Send test notification',
  '正在发送测试通知…': 'Sending test notification…',
  '无法确认推送配置来源，已暂停测试。': 'Testing is paused until the source of push settings can be verified.',
  '主力机离线或共享不可用，推送已暂停，不会改用副机地址。': 'The primary computer is offline or sharing is unavailable. Push is paused. The local URL will not be used.',
  '请更新主力机和副机后再测试共享推送。': 'Update both computers before testing shared notifications.',
  '请在主力机启用推送并保存 Webhook 地址。': 'Enable push and save the webhook URL on the primary computer.',
  '任务和测试通知均由主力机发送。停止共享后恢复副机原有配置。': 'The primary computer sends both task and test notifications. Local settings resume when sharing stops.',
  '推送配置来源已变化，请核对后再试。': 'The source of push settings changed. Check it and try again.',
  '刚刚已发起测试，请稍后再试。': 'A test was just requested. Try again in a few seconds.',
  '主力机推送失败，请检查主力机的推送配置和网络。': 'Check the push settings and network on the primary computer. Delivery failed.',
  '共享详情': 'Sharing details',
  '独立使用': 'Standalone',
  '副机 · 已连接': 'Follower · Connected',
  '副机 · 未连接': 'Follower · Disconnected',
  '主机代调': 'Via primary',
  '语音识别、复核与 AI 纠错': 'Speech recognition, review and AI correction',
  '朗读服务与音色': 'Read aloud and voice',
  '翻译与跨语言搜索': 'Translation and cross-language search',
  '界面偏好与兼容的新会话模型': 'Preferences and compatible default models for new chats',
  '任务通知（将标题和事件交给主力机投递）': 'Task notifications (send titles and events via the primary computer)',
  '设为主力机': 'Make primary',
  '结束共享': 'Stop sharing',
  '核对并跟随': 'Verify and follow',
  '复制一次性邀请': 'Copy one-time invitation',
  '展开配置导航菜单': 'Show settings sections',
  '本机输入': 'This device',
  '电脑识别': 'Host recognition',
  '语音朗读': 'Read aloud',
  '解锁电脑设置': 'Unlock host settings',
  '语音设置': 'Voice settings',
  '输入与上屏': 'Input & delivery',
  '安卓识别方案': 'Android recognition',
  '离线听写板': 'Offline notepad',
  '手机离线听写 · 无需配对': 'Offline dictation without pairing',
  '手机离线听写': 'Offline dictation',
  '开始听写': 'Start dictation',
  '结束听写': 'Finish dictation',
  '正在整理…': 'Finalizing…',
  '本机识别方案': 'On-device recognition',
  '无需登录或连接电脑。文字只暂存在此页面，不会发送。': 'No login or computer required. Drafts stay on this page.',
  '输入来源与复核方式': 'Input and review',
  '仅手机 · 实时识别': 'On device · live',
  '仅手机 · 实时识别与停顿精修': 'On device · refine at pauses',
  '手机初稿 + 配对电脑本地复核': 'Phone draft + local host review',
  '手机初稿 + 已授权云端复核': 'Phone draft + approved cloud review',
  '系统离线听写': 'System offline dictation',
  '独立语音服务器（规划中）': 'Dedicated speech server (planned)',
  '手机流式模型': 'Phone streaming model',
  '自动选择已下载的模型': 'Choose an installed model',
  '管理引擎和模型': 'Manage engine and models',
  '手机独立识别档位': 'On-device quality',
  '仅手机识别 · 点选下方档位立即切换': 'Phone only · Tap a preset below to switch immediately',
  '实时预览，结束精修（默认）': 'Preview, then refine (default)',
  '整段识别，说完上屏': 'Insert when finished',
  '边说边上屏': 'Insert while speaking',
  '单语音键（默认）': 'Single voice button (default)',
  '独立一行': 'Separate row',
  '整理文字': 'Polish text',
  '显示按钮': 'Show button',
  '隐藏并自动整理': 'Hide and auto-polish',
  '同步工作区': 'Sync workspace',
  '并入下方工具栏': 'In the bottom toolbar',
  '此设备的朗读偏好': 'Read aloud on this device',
  '自动朗读 AI 回复': 'Read AI replies aloud',
  '项目词库与技术词': 'Project dictionary & terms',
  '以下选项在此设备上即时保存。': 'Changes are saved on this device immediately.',
  '配对电脑识别': 'Paired computer recognition',
  '保存后，使用这台电脑识别的网页与手机会一起切换。仅手机识别不受影响。': 'Saving changes host recognition for connected browsers and phones. Phone-only dictation is unaffected.',
  '处理方式': 'Processing',
  '电脑本地识别': 'Local on computer',
  '云端语音 API': 'Cloud speech API',
  'Windows 系统离线': 'Windows offline',
  '关闭电脑识别': 'Disable host recognition',
  '电脑与引擎': 'Computer and engine',
  '自动匹配此电脑': 'Choose automatically',
  '选择识别档位': 'Recognition quality',
  '电脑识别档位': 'Host quality',
  '低 · 轻量': 'Low · Fast',
  '中 · 均衡': 'Medium · Balanced',
  '高 · 精细': 'High · Detailed',
  'Voice 3.0 成稿': 'Voice 3.0 editing',
  'Qwen3-ASR 1.7B 边说边出字，Qwen3.5 9B 在电脑上处理整段。不会自动发送。': 'Qwen3-ASR 1.7B streams a draft and Qwen3.5 9B edits on the host. No automatic sending.',
  '成稿方式': 'Editing',
  '跟随电脑快捷键设置': 'Use desktop hotkey settings',
  '逐字保留': 'Verbatim',
  '智能整理': 'Smart editing',
  '整段成稿': 'Full passage',
  '停顿多久后精修初稿': 'Refine draft after a pause',
  '仅结束时整理': 'Edit only when finished',
  '以上只影响配对听写。长按说话时松开结束。桌面全局快捷键、麦克风和显存常驻在 Windows 启动器中设置。': 'Applies to paired dictation. Release to stop in hold mode. Set the global shortcut, microphone and GPU residency in the Windows launcher.',
  '保存语音配置': 'Save voice settings',
  '自定义组合': 'Customize',
  '收起自定义': 'Hide advanced options',
  '保存自定义组合': 'Save custom settings',
  '录音和成稿仅在配对电脑处理，不联网查词。': 'The paired computer processes audio and text locally. Online term lookup is off.',
  '配对电脑在本地识别和整理。若电脑允许联网查词，可能向百度和必应发送疑难词的拼音、类别、品牌或型号。': 'The paired computer transcribes and edits locally. If it allows online lookups, it may send pinyin, categories, brands or model names to Baidu and Bing.',
  '配对电脑用 Qwen3-ASR 1.7B 出初稿，用 Qwen3.5 9B 整理。手机无需下载模型。联网查词限制见语音中心。': 'The paired computer uses Qwen3-ASR 1.7B for drafts and Qwen3.5 9B for editing. No model download is needed on your phone. See Voice Center for online lookup restrictions.',
  '设备码登录': 'Device sign-in',
  '复制设备码': 'Copy device code',
  '登录已完成。': 'Signed in.',
  '正在请求登录授权…': 'Requesting sign-in…',
  '设备码已复制。': 'Device code copied.',
  '1.2 秒': '1.2 seconds',
  '2.3 秒': '2.3 seconds',
  '3.5 秒': '3.5 seconds',
  '点击开始 / 再点结束': 'Tap to start or stop',
  '长按说话 / 松开结束': 'Hold to speak, release to finish',
  '准备就绪。停顿时自动整理，点结束完成听写。': 'Ready. Pauses refine the draft. Tap Finish to stop dictation.',
  '手机实时出字。经授权后，配对电脑在本地复核。': 'The phone streams a draft. With permission, the paired host reviews it locally.',
  '麦克风使用配对电脑的识别方案。选择预览精修可以边说边看，结束后再核对。': 'The microphone uses host recognition. Select preview and refine to see live text and review it after speaking.',
  '配置分区': 'Settings sections',
  '返回会话': 'Back to Chat',
  '返回会话 ↗': 'Back to Chat ↗',
  '使用偏好': 'Preferences',
  '项目与订阅': 'Project & Subscription',
  '续费与兑换': 'Renew & Redeem',
  'MORAI 官网': 'MORAI Website',
  '开源仓库': 'Source Repository',
  '使用文档': 'Documentation',
  '语言与翻译': 'Language & Translation',
  '管理解锁': 'Admin Unlock',
  '多账号管理': 'Accounts',
  'MCP 工具': 'MCP Tools',
  '语音输出': 'Voice Output (TTS)',
  '公网安全中继': 'Public E2EE Relay',
  '访问地址': 'Access Endpoints',
  '客户端默认配置': 'Client Defaults',
  '通知提醒': 'Notifications',
  '浏览器界面与交互': 'Interface & Interaction',
  '页面缩放': 'Page Zoom',
  '文字大小': 'Font Size',
  '恢复默认比例': 'Reset Default Zoom',
  '显示语音输入按钮': 'Show voice input button',
  '显示剩余额度圆环': 'Show quota ring',
  '显示上下文圆环': 'Show context ring',
  '显示上下文 token 数值': 'Show context token count',
  '自动朗读助手回复': 'Auto-read assistant replies',
  '显示悬浮桌宠': 'Show floating pet',
  '显示公网连接角标': 'Show public relay status badge',
  '当前会话': 'Current Session',
  '模型、推理与权限': 'Model, Reasoning & Permissions',
  '审批策略': 'Approval Policy',
  '复制会话链接': 'Copy Session Link',
  '长效配对码': 'Long-term Pairing Code',
  '解锁': 'Unlock',
  '保存': 'Save',
  '保存设置': 'Save Settings',
  '保存翻译配置': 'Save Translation Config',
  '刷新状态': 'Refresh Status',
  '取消': 'Cancel',
  '确定': 'Confirm',
  '删除': 'Delete',
  '关闭': 'Close',
  '测试翻译': 'Test Translation',
  '清空翻译缓存': 'Clear Translation Cache',
  '启用全局内容翻译': 'Enable global content translation',
  '翻译目标语言': 'Target language',
  '目标语言': 'Target Language',
  '跟随界面语言': 'Follow UI language',
  '简体中文': 'Simplified Chinese',
  '英文 (English)': 'English',
  '译文显示方式': 'Display mode',
  '仅显示译文（可随时切回原文）': 'Translated only (toggleable to original)',
  '双语对照（原文 + 译文）': 'Bilingual (original + translation)',
  '翻译内容范围': 'Translation Scope',
  '项目列表（工作区名称）': 'Project list (workspace names)',
  '对话名称（会话标题与预览）': 'Conversation titles & previews',
  '思考过程（推理摘要）': 'Thinking / reasoning process',
  'AI 回复（助手消息）': 'AI replies (assistant messages)',
  '服务端翻译引擎': 'Server Translation Engine',
  '翻译引擎': 'Translation Engine',
  '智能自动（推荐：免配置免费引擎，配好大模型后自动优先）': 'Auto (Recommended: free zero-config engine, prefers LLM if configured)',
  'MyMemory 免费翻译（国内直连，免 Key）': 'MyMemory Free Translate (No API key)',
  '微软免费翻译（免 Key）': 'Microsoft Free Translate (No API key)',
  'Google 免费翻译（免 Key，需外网/代理）': 'Google Free Translate (No API key)',
  'AI 大模型翻译（OpenAI 兼容接口）': 'AI LLM Translate (OpenAI-compatible)',
  '快捷预设': 'Quick Presets',
  '接口地址 (Base URL)': 'API Base URL',
  '模型名称': 'Model Name',
  '清除已保存 Key': 'Clear Saved Key',
  '已保存翻译设置。': 'Translation settings saved.',
  '已清空翻译缓存。': 'Translation cache cleared.',
  '全局语言与内容翻译': 'Global Language & Translation',
  '切换系统界面语言（中文 / English），并配置自动翻译项目列表、对话名称、思考过程与 AI 回复。': 'Switch UI language (Chinese / English) and configure automatic translation for project lists, chat titles, thinking traces, and AI replies.',
  '无需填写任何 Key 即可使用“智能自动 / 微软免费翻译”。如需更高技术准确度，可切换 AI 大模型并填写 OpenAI 兼容接口（与语音 AI 纠错同域名时自动复用 Key）。': 'Works out of the box with Auto / Microsoft Free Translate (no API key needed). For higher technical accuracy, switch to AI LLM (automatically reuses Speech Polish API key when on the same host).'
});

const DYNAMIC_PATTERNS = [
  [/^「(.+)」为空或超过 (\d+) MB。$/, (_, name, limit) => '“' + name + '” is empty or exceeds ' + limit + ' MB.'],
  [/^(Kimi Code [\w.+-]+) 与已验证版本 ([\w.+-]+) 不同$/, (_, name, version) => `${name} differs from the tested version ${version}`],
  [/^(Kimi Code(?: [\w.+-]+)?) 缺少兼容的 KAP 接口$/, (_, name) => `${name} lacks a compatible KAP API`],
  [/^「(.+)」已发送测试通知，请在对应通道查看。$/, (_, name) => `${name} sent a test notification. Check the destination channel.`],
  [/^(Kimi Code(?: [\w.+-]+)?) 缺少审批与提问接口$/, (_, name) => `${name} lacks the interactions API`],
  [/^(Kimi Code(?: [\w.+-]+)?) 当前连接不支持引导$/, (_, name) => `${name} cannot steer on this connection`],
  [/^运行中追加的消息将排队。(.+)$/, (_, text) => 'Follow-ups will be queued. ' + translateUiString(text)],
  [/^请在 Kimi Code 中处理待办。(.+)$/, (_, text) => 'Respond to requests in Kimi Code. ' + translateUiString(text)],
  [/^请在任务和队列结束后升级至 ([\w.+-]+)。$/, (_, version) => `Update to ${version} when the task and queue finish.`],
  [/^MORAI 已验证版本为 ([\w.+-]+)。如遇问题，请检查版本兼容性。$/, (_, version) => `MORAI was tested with ${version}. Check compatibility if you encounter problems.`],
  [/^锁定「(.+)」$/, (_, name) => `Lock ${translateUiString(name)}`],
  [/^解锁「(.+)」$/, (_, name) => `Unlock ${translateUiString(name)}`],
  [/^已选 (\d+) 条消息，含 (\d+) 条你的消息$/, (_, n, users) => `${n} ${n === '1' ? 'message' : 'messages'} selected (${users} from you)`],
  [/^长图已生成，包含 (\d+) 条消息，其中 (\d+) 条是你发送的。$/, (_, n, users) => `Image ready with ${n} ${n === '1' ? 'message' : 'messages'} (${users} from you).`],
  [/^执行过程 · (\d+) 项工具调用$/, (_, n) => `Execution · ${n} tool ${n === '1' ? 'call' : 'calls'}`],
  [/^工具调用 · (\d+) 项$/, (_, n) => `Tool calls · ${n}`],
  [/^(\d+) 项进行中$/, (_, n) => `${n} running`],
  [/^(\d+) 项失败$/, (_, n) => `${n} failed`],
  [/^(\d+) 项进行中 · (\d+) 项失败$/, (_, r, f) => `${r} running · ${f} failed`],
  [/^变更文件 · (\d+) 个$/, (_, n) => `Changed files · ${n}`],
  [/^模型请求失败，等待状态更新$/, () => 'Model request failed. Waiting for an update'],
  [/^模型请求(超时|失败)，(即将开始|正在进行)第 (\d+(?:\/\d+)?) 次尝试$/, (_, reason, phase, n) =>
    `Model request ${reason === '超时' ? 'timed out' : 'failed'}. ${phase === '即将开始' ? 'Starting attempt' : 'Attempt'} ${n}`],
  [/^(\d+(?:\.\d+)?) 秒$/, (_, s) => `${s}s`],
  [/^退出码 (-?\d+)$/, (_, c) => `Exit code ${c}`],
  [/^聊天全文匹配（(\d+)）$/, (_, n) => `Full-text matches (${n})`],
  [/^正在全文搜索「(.+)」…$/, (_, q) => `Searching "${q}"…`],
  [/^在 (.+) 新建会话$/, (_, name) => `New chat in ${name}`],
  [/^(.+) 的选项$/, (_, name) => `Options for ${name}`],
  [/^修改第 (\d+) 题，(.+)$/, (_, n, answer) => `Edit question ${n}, ${answer}`],
  [/^已下载 (.+)，正在尝试续传（第 (\d+) 次）…$/, (_, size, n) => `${size} downloaded. Resuming (attempt ${n})…`],
  [/^此文件超出预览上限（(\d+) MB）。$/, (_, limit) => `This file exceeds the ${limit} MB preview limit.`],
  [/^已恢复下载 (.+)，已接收 (.+)。$/, (_, name, size) => `Resumed ${name}, ${size} received.`],
  [/^(.+) 连接能力$/, (_, name) => `${name} Capabilities`],
  [/^(.+) 远程画面$/, (_, name) => `${name} Remote Screen`],
  [/^排队朗读中（第 (\d+) 位，点击取消排队）$/, (_, n) => `Queued for TTS (#${n}, click to cancel)`],
  [/^第 (\d+) \/ (\d+) 条 · 点击任意回复切换$/, (_, i, n) => i + ' of ' + n + ' · Tap a reply to switch'],
  [/^定位第 (\d+) 条回复$/, (_, n) => 'Go to reply ' + n],
  [/^移除第 (\d+) 条朗读$/, (_, n) => 'Remove reply ' + n],
  [/^点击恢复默认大小 \((\d+)%\)$/, (_, n) => `Click to reset default size (${n}%)`],
  [/^点击恢复不透明 \((\d+)%\)$/, (_, n) => `Click to reset opacity (${n}%)`],
  [/^已缓存 (\d+) 条译文$/, (_, n) => `${n} cached translations`]
];

function readStoredLocale() {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (VALID_LOCALES.has(val)) return val;
  } catch { /* ignore */ }
  return 'zh-CN';
}

export function getLocale() {
  return currentLocale;
}

export function isEnglish() {
  return currentLocale === 'en';
}

export function setLocalePersist(fn) {
  persistHook = typeof fn === 'function' ? fn : null;
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function translateUiString(raw) {
  if (typeof raw !== 'string' || !raw) return raw;
  if (currentLocale !== 'en') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  let translated = ZH_TO_EN[trimmed];
  if (!translated) {
    for (const [pattern, replacer] of DYNAMIC_PATTERNS) {
      const m = pattern.exec(trimmed);
      if (m) {
        translated = replacer(...m);
        break;
      }
    }
  }
  if (!translated) return raw;
  const lead = raw.slice(0, raw.indexOf(trimmed));
  const trail = raw.slice(raw.indexOf(trimmed) + trimmed.length);
  return lead + translated + trail;
}

export function t(zhText, vars) {
  let out = currentLocale === 'en' ? translateUiString(zhText) : zhText;
  if (vars && typeof vars === 'object') {
    out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }
  return out;
}

function shouldSkipElement(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
  if (el.closest?.(SKIP_SELECTOR)) return true;
  return false;
}

function applyElementAttributes(el) {
  if (shouldSkipElement(el)) return;
  const attrs = ['placeholder', 'title', 'aria-label'];
  let saved = origAttrs.get(el);
  for (const attr of attrs) {
    const val = el.getAttribute(attr);
    if (val === null || val === '') continue;
    if (!saved) {
      saved = {};
      origAttrs.set(el, saved);
    }
    const knownEn = saved[attr] !== undefined ? translateUiString(saved[attr]) : null;
    if (saved[attr] === undefined || (val !== saved[attr] && val !== knownEn)) {
      // Capture latest Chinese source (or original source)
      if (/[\u3400-\u9FFF]/.test(val) || saved[attr] === undefined) {
        saved[attr] = val;
      }
    }
    const desired = currentLocale === 'en' ? translateUiString(saved[attr]) : saved[attr];
    if (desired !== val) el.setAttribute(attr, desired);
  }
}

function applyTextNode(node) {
  const parent = node.parentElement;
  if (!parent || shouldSkipElement(parent)) return;
  const val = node.nodeValue;
  if (!val || !val.trim()) return;
  let orig = origTextNodes.get(node);
  if (orig === undefined) {
    if (!/[\u3400-\u9FFF]/.test(val)) return;
    orig = val;
    origTextNodes.set(node, orig);
  } else {
    const knownEn = translateUiString(orig);
    if (val !== orig && val !== knownEn && /[\u3400-\u9FFF]/.test(val)) {
      orig = val;
      origTextNodes.set(node, orig);
    }
  }
  const desired = currentLocale === 'en' ? translateUiString(orig) : orig;
  if (desired !== val) node.nodeValue = desired;
}

export function applyDomTranslations(root = document.body) {
  if (!root || applyingDom) return;
  applyingDom = true;
  try {
    if (root.nodeType === Node.ELEMENT_NODE) applyElementAttributes(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.ELEMENT_NODE) applyElementAttributes(node);
      else if (node.nodeType === Node.TEXT_NODE) applyTextNode(node);
    }
  } finally {
    applyingDom = false;
  }
}

export function setLocale(next, { persist = true, notify = true } = {}) {
  const normalized = VALID_LOCALES.has(next) ? next : 'zh-CN';
  const changed = normalized !== currentLocale;
  currentLocale = normalized;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized;
    document.documentElement.dataset.lang = normalized;
  }
  if (persist) {
    try { localStorage.setItem(STORAGE_KEY, normalized); } catch { /* ignore */ }
    try { persistHook?.(normalized); } catch { /* ignore */ }
  }
  if (typeof document !== 'undefined' && document.body) {
    applyDomTranslations(document.body);
  }
  if (changed && notify) {
    for (const fn of listeners) {
      try { fn(normalized); } catch { /* ignore */ }
    }
  }
  return normalized;
}

export function installDomI18n() {
  if (typeof document === 'undefined' || !document.body) return;
  document.documentElement.lang = currentLocale;
  document.documentElement.dataset.lang = currentLocale;
  if (currentLocale === 'en') applyDomTranslations(document.body);
  if (observer) return;
  observer = new MutationObserver(mutations => {
    if (applyingDom || currentLocale !== 'en') return;
    applyingDom = true;
    try {
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target?.nodeType === Node.TEXT_NODE) {
          applyTextNode(m.target);
        } else if (m.type === 'attributes' && m.target?.nodeType === Node.ELEMENT_NODE) {
          applyElementAttributes(m.target);
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            if (added.nodeType === Node.TEXT_NODE) {
              applyTextNode(added);
            } else if (added.nodeType === Node.ELEMENT_NODE && !shouldSkipElement(added)) {
              applyElementAttributes(added);
              const walker = document.createTreeWalker(added, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                if (node.nodeType === Node.ELEMENT_NODE) applyElementAttributes(node);
                else if (node.nodeType === Node.TEXT_NODE) applyTextNode(node);
              }
            }
          }
        }
      }
    } finally {
      applyingDom = false;
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['placeholder', 'title', 'aria-label']
  });
}
