// Centralized semantic & data-testid selectors for Antigravity Desktop (Electron).

export const antigravityShellSelector = [
  '[data-testid="conversation-view"]',
  '[data-testid="conversation-list-sidebar"]',
  '[contenteditable="true"][aria-label="Message input"]',
  '[contenteditable="true"][role="combobox"]',
  '[role="textbox"]',
  'aside'
].join(', ');

export const antigravitySelectors = {
  composer: [
    '[contenteditable="true"][aria-label="Message input"]',
    '[contenteditable="true"][aria-label*="Message" i]',
    '[contenteditable="true"][role="combobox"]',
    '[contenteditable="true"][role="textbox"]',
    'textarea[aria-label*="Ask" i]',
    'textarea[aria-label*="Message" i]',
    'textarea[placeholder*="Ask" i]',
    'textarea[placeholder*="Message" i]',
    'textarea[placeholder*="询问" i]',
    'textarea[placeholder*="输入" i]',
    'form textarea',
    'main textarea'
  ].join(', '),
  conversationView: '[data-testid="conversation-view"]',
  sidebar: '[data-testid="conversation-list-sidebar"], aside, nav, [role="navigation"]',
  sidebarRow: '[data-testid="conversation-row-sidebar"]',
  sidebarItem: 'a[href*="/c/"], a[href], button, [role="button"], [role="listitem"], [role="treeitem"]',
  newChat: '[data-testid="new-conversation-button"]',
  modelTrigger: '[data-testid="model-selector-trigger"]',
  modelPanel: '[data-testid="model-selector-panel"]',
  modelGroupLabel: '[data-testid="model-selector-effort-group"]',
  viewUsage: '[data-testid="model-selector-view-usage"]',
  quotaPanel: '[data-testid="model-quota-panel"]',
  effortSlider: '[data-testid="model-selector-panel"] [role="slider"], [data-ces-effort-row] [role="slider"], [role="slider"][aria-label*="推理"], [role="slider"][aria-label*="Effort" i]',
  permissionsTrigger: '[data-testid="permissions-selector-trigger"]',
  permissionsMenu: '[data-testid="permissions-menu"]',
  permissionsOption: '[data-testid^="permissions-preset-option-"]',
  cancelButton: '[data-testid="input-cancel-button"]',
  sendButton: '[data-testid="input-send-button"], [data-testid="send-button"]',
  fileInput: 'input[type="file"]',
  slashMenu: '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]'
};

export const antigravityLabels = {
  send: ['send', 'send message', 'submit', '发送', '发送消息', '提交'],
  stop: ['cancel (ctrl+d)', 'stop', 'cancel', 'stop generation', 'stop responding', 'abort', '停止', '取消', '停止生成'],
  newChat: ['new conversation', 'new chat', '新建对话', '新对话', '新建会话'],
  accept: ['allow once', 'approve', 'accept', 'run', 'proceed', 'allow', 'confirm', '允许一次', '批准', '执行', '继续', '允许', '确认'],
  acceptForSession: ['allow for session', 'allow this conversation', 'always allow in workspace', '本会话允许', '本次会话允许'],
  alwaysAllow: ['always allow', 'always proceed', '始终允许', '总是允许'],
  decline: ['reject', 'deny', 'decline', 'cancel', '拒绝', '不允许', '取消'],
  modelTrigger: ['select model', 'model', 'gemini', 'claude', 'gpt', '模型'],
  policyTrigger: ['agent permissions preset', 'approval', 'policy', 'permission', 'sandbox', 'turbo', 'review', '权限', '审批', '策略']
};

export const effortNameMap = {
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
  ultra: 'ultra'
};
