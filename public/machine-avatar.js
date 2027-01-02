const palette = ['#325eac', '#6952ad', '#117a69', '#b15039', '#985875', '#346c88'];

export function defaultColor(name) {
  let hash = 0;
  for (const part of String(name)) hash = (hash * 31 + part.codePointAt(0)) >>> 0;
  return palette[hash % palette.length];
}

export function drawAvatar(node, { name, color, image }) {
  name = String(name || '').trim() || 'MORAI';
  const background = /^#[0-9a-f]{6}$/i.test(color) ? color : defaultColor(name);
  const [r, g, b] = background.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  node.style.backgroundColor = background;
  node.style.color = .2126 * r + .7152 * g + .0722 * b > .179 ? '#101217' : '#fff';
  const initial = name.match(/[\p{L}\p{N}]/u)?.[0] || Array.from(name)[0];
  node.textContent = Array.from(initial.toUpperCase())[0];
  if (image?.startsWith('data:image/png;base64,')) {
    const picture = document.createElement('img');
    picture.alt = '';
    picture.onload = () => {
      if (picture.parentElement === node && node.firstChild.nodeType === Node.TEXT_NODE) node.firstChild.remove();
    };
    picture.onerror = () => picture.remove();
    picture.src = image;
    node.append(picture);
  }
}

async function thumbnail(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
    throw Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  const source = await createImageBitmap(file);
  try {
    const size = Math.min(source.width, source.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    canvas.getContext('2d').drawImage(source, (source.width - size) / 2, (source.height - size) / 2, size, size, 0, 0, 128, 128);
    return canvas.toDataURL('image/png');
  } finally { source.close(); }
}

export function mountAvatarEditor(container, profile, save) {
  const draft = { id: profile.id, name: profile.name, color: profile.color || defaultColor(profile.name), image: profile.image || '' };
  const make = (tag, text, css) => {
    const el = document.createElement(tag);
    if (css) el.className = css;
    if (text) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  };
  const editor = make('section', '', 'avatar-editor');
  const preview = make('span', '', 'machine-avatar');
  preview.setAttribute('aria-hidden', 'true');
  const heading = make('div', '', 'avatar-identity');
  const name = make('strong', draft.name);
  name.dataset.noUiI18n = '';
  const colorLabel = make('label', '背景颜色');
  const color = make('input');
  color.type = 'color';
  color.value = draft.color;
  colorLabel.append(color);
  heading.append(preview, name, colorLabel);
  const actions = make('div', '', 'avatar-actions');
  const upload = make('button', '选择图片');
  const reset = make('button', '使用首字');
  const apply = make('button', '保存头像');
  const input = make('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp';
  input.hidden = true;
  const status = make('p', '图片将居中裁成方形，只保存在这台电脑上。');
  status.role = 'status';
  const draw = () => {
    drawAvatar(preview, draft);
    reset.disabled = !draft.image;
  };
  const busy = value => {
    for (const el of [upload, reset, apply, color]) el.disabled = value;
    if (!value) draw();
  };
  color.oninput = () => { draft.color = color.value; status.textContent = ''; draw(); };
  reset.onclick = () => { draft.image = ''; status.textContent = ''; draw(); };
  upload.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    busy(true);
    try {
      draft.image = await thumbnail(file);
      status.textContent = '已预览，保存后生效。';
    } catch (error) { status.textContent = error.message || '无法读取图片。'; }
    finally { busy(false); }
  };
  apply.onclick = async () => {
    busy(true);
    try {
      await save({ id: draft.id, color: draft.color, image: draft.image });
      status.textContent = '头像已保存在电脑上。';
    } catch (error) { status.textContent = error.message || '保存失败。'; }
    finally { busy(false); }
  };
  actions.append(input, upload, reset, apply);
  editor.append(heading, actions, status);
  draw();
  container.replaceChildren(editor);
}
