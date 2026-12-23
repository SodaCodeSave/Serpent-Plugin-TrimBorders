'use strict';

const params = new URLSearchParams(location.search);
const pluginId = location.hostname;
const instanceId = params.get('instanceId') || decodeURIComponent(location.pathname.split('/')[1] || '');
const contributionId = params.get('contributionId') || 'trim-preview';
const libraryId = params.get('libraryId') || '';
const content = document.getElementById('content');
const lens = document.getElementById('lens');
const lensGrid = document.getElementById('lens-grid');
const lensTitle = document.getElementById('lens-title');
const lensZoom = document.getElementById('lens-zoom');
const cursorDot = document.getElementById('cursor-dot');

const PANE_SIZE = 240;
const lensImageCache = new Map();
const selection = new Set();
const cardNodes = [];
let selectionCountNode = null;
const lensState = {
  active: false,
  hoverImg: null,
  panes: [],
  item: null,
  side: 'before',
  rx: 0.5,
  ry: 0.5,
  zoom: 3,
  clientX: 0,
  clientY: 0,
};

const BORDER_MODE_LABELS = {
  transparent: '仅透明边',
  white: '仅白边',
  both: '透明边 + 白边',
};

function request(message) {
  window.parent.postMessage(message, '*');
}

function mediaUrl(assetId, kind) {
  const url = new URL(`serpent-plugin://${pluginId}/${encodeURIComponent(instanceId)}/__library-media__/${kind}/${encodeURIComponent(assetId)}`);
  url.searchParams.set('libraryId', libraryId);
  url.searchParams.set('contributionId', contributionId);
  return url.toString();
}

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(2) + ' MB';
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createImage(src, alt) {
  const img = create('img');
  img.src = src;
  img.alt = alt;
  img.addEventListener('error', () => {
    img.replaceWith(create('span', '', '图片加载失败'));
  });
  return img;
}

function lensSourceImage(item) {
  if (lensImageCache.has(item.assetId)) return lensImageCache.get(item.assetId);
  const img = create('img');
  img.alt = item.name;
  const kinds = ['source', 'preview', 'thumbnail'];
  let index = 0;
  img.addEventListener('error', () => {
    index += 1;
    if (index < kinds.length) img.src = mediaUrl(item.assetId, kinds[index]);
    else img.removeAttribute('src');
  });
  img.addEventListener('load', () => {
    if (lensState.active) positionLens();
  });
  img.src = mediaUrl(item.assetId, kinds[0]);
  lensImageCache.set(item.assetId, img);
  return img;
}

function imageBox(img) {
  const rect = img.getBoundingClientRect();
  const nw = img.naturalWidth || rect.width;
  const nh = img.naturalHeight || rect.height;
  if (nw <= 0 || nh <= 0 || rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / nw, rect.height / nh);
  const width = nw * scale;
  const height = nh * scale;
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  };
}

function mapCoords(item, side, rx, ry) {
  const ox = item.originalWidth || 1;
  const oy = item.originalHeight || 1;
  const cx = item.x || 0;
  const cy = item.y || 0;
  const cw = item.width || 1;
  const ch = item.height || 1;
  if (side === 'before') {
    const px = rx * ox;
    const py = ry * oy;
    return {
      before: { rx, ry },
      after: { rx: clamp((px - cx) / cw, 0, 1), ry: clamp((py - cy) / ch, 0, 1) },
    };
  }
  const px = cx + rx * cw;
  const py = cy + ry * ch;
  return {
    before: { rx: clamp(px / ox, 0, 1), ry: clamp(py / oy, 0, 1) },
    after: { rx, ry },
  };
}

function positionPane(node, rx, ry) {
  const img = node.querySelector('img');
  if (!img) return;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) return;
  const drawWidth = nw * lensState.zoom;
  const drawHeight = nh * lensState.zoom;
  img.style.width = drawWidth + 'px';
  img.style.height = drawHeight + 'px';
  img.style.transform = `translate(${PANE_SIZE / 2 - rx * drawWidth}px, ${PANE_SIZE / 2 - ry * drawHeight}px)`;
}

function positionLens() {
  if (!lensState.active) return;
  const box = lensState.hoverImg ? imageBox(lensState.hoverImg) : null;
  if (box) {
    lensState.rx = clamp((lensState.clientX - box.left) / box.width, 0, 1);
    lensState.ry = clamp((lensState.clientY - box.top) / box.height, 0, 1);
  }
  const coords = mapCoords(lensState.item, lensState.side, lensState.rx, lensState.ry);
  positionPane(lensState.panes[0], coords.before.rx, coords.before.ry);
  positionPane(lensState.panes[1], coords.after.rx, coords.after.ry);
  lensZoom.textContent = '放大 ' + lensState.zoom.toFixed(1) + '× · 滚轮调倍率';

  const width = lens.offsetWidth || PANE_SIZE * 2 + 18;
  const height = lens.offsetHeight || PANE_SIZE + 32;
  let left = lensState.clientX + 20;
  if (left + width + 8 > window.innerWidth) left = lensState.clientX - width - 20;
  let top = lensState.clientY + 20;
  if (top + height + 8 > window.innerHeight) top = lensState.clientY - height - 20;
  lens.style.left = clamp(left, 8, Math.max(8, window.innerWidth - width - 8)) + 'px';
  lens.style.top = clamp(top, 8, Math.max(8, window.innerHeight - height - 8)) + 'px';
  cursorDot.style.left = lensState.clientX + 'px';
  cursorDot.style.top = lensState.clientY + 'px';
}

function hideLens() {
  lensState.active = false;
  lensState.hoverImg = null;
  lensState.panes = [];
  lensState.item = null;
  lens.classList.remove('active');
  cursorDot.classList.remove('active');
}

function showLens(thumb, item, side, event) {
  const beforePane = create('div', 'lens-pane');
  beforePane.append(create('span', 'lens-tag', '原图'));
  beforePane.append(lensSourceImage(item));
  const afterPane = create('div', 'lens-pane');
  afterPane.append(create('span', 'lens-tag', '裁剪后'));
  const afterImg = create('img');
  afterImg.src = item.afterLarge;
  afterImg.alt = item.name;
  afterImg.addEventListener('load', () => {
    if (lensState.active) positionLens();
  });
  afterPane.append(afterImg);

  lensTitle.textContent = item.name + ' · 同步对比同一位置';
  lensState.panes = [beforePane, afterPane];
  lensState.item = item;
  lensState.side = side;
  lensState.hoverImg = thumb.querySelector('img');
  lensState.clientX = event.clientX;
  lensState.clientY = event.clientY;
  lensState.active = true;
  lensGrid.replaceChildren(beforePane, afterPane);
  lens.classList.add('active');
  cursorDot.classList.add('active');
  positionLens();
}

function renderCard(item) {
  const card = create('div', 'card');
  const checkLabel = create('label', 'card-check');
  checkLabel.title = '勾选后才会原地覆盖此图片';
  const check = create('input');
  check.type = 'checkbox';
  check.checked = selection.has(item.assetId);
  check.addEventListener('change', () => {
    if (check.checked) selection.add(item.assetId);
    else selection.delete(item.assetId);
    updateSelection();
  });
  checkLabel.append(check);
  const before = create('div', 'side');
  const beforeHead = create('div', 'side-head');
  beforeHead.append(create('span', 'before', '原图'));
  beforeHead.append(create('span', '', item.originalWidth + '×' + item.originalHeight));
  const beforeThumb = create('div', 'thumb');
  beforeThumb.append(createImage(mediaUrl(item.assetId, 'thumbnail'), item.name));
  before.append(beforeHead, beforeThumb);

  const after = create('div', 'side');
  const afterHead = create('div', 'side-head');
  afterHead.append(create('span', 'after', '裁剪后'));
  afterHead.append(create('span', '', item.width + '×' + item.height));
  const afterThumb = create('div', 'thumb');
  afterThumb.append(createImage(item.afterThumb, item.name));
  after.append(afterHead, afterThumb);

  const info = create('div', 'info');
  const name = create('div', 'name', item.name);
  name.title = item.name;
  const line = create('div', 'line', '裁剪区域：x=' + item.x + '，y=' + item.y
    + ' · 尺寸 ' + item.originalWidth + '×' + item.originalHeight + ' → ' + item.width + '×' + item.height);
  const saving = create('div', 'line');
  saving.append('减少 ');
  saving.append(create('strong', '', item.removedPercent + '%'));
  saving.append(' 面积 · 体积 ' + formatBytes(item.beforeBytes) + ' → ' + formatBytes(item.afterBytes));
  info.append(name, line, saving);

  card.append(checkLabel, before, create('div', 'arrow', '→'), after, info);
  beforeThumb.addEventListener('mouseenter', (event) => showLens(beforeThumb, item, 'before', event));
  beforeThumb.addEventListener('mouseleave', hideLens);
  afterThumb.addEventListener('mouseenter', (event) => showLens(afterThumb, item, 'after', event));
  afterThumb.addEventListener('mouseleave', hideLens);
  cardNodes.push({ card, check, item });
  return card;
}

function updateSelection() {
  for (const { card, check, item } of cardNodes) {
    const checked = selection.has(item.assetId);
    check.checked = checked;
    card.classList.toggle('unchecked', !checked);
  }
  if (selectionCountNode) {
    selectionCountNode.textContent = '已勾选 ' + selection.size + ' / ' + cardNodes.length + ' 张';
  }
}

function reportSize() {
  const width = Math.max(640, Math.min(document.documentElement.scrollWidth, 1600));
  const height = Math.max(360, Math.min(document.documentElement.scrollHeight, 4000));
  request({ type: 'plugin-ui.dialog-content-size', width, height });
}

function render(data) {
  hideLens();
  lensImageCache.clear();
  selection.clear();
  cardNodes.length = 0;
  if (!data || !Array.isArray(data.items) || data.items.length === 0) {
    content.replaceChildren(create('div', 'error-box', '没有可显示的裁剪项。'));
    reportSize();
    return;
  }
  for (const item of data.items) selection.add(item.assetId);

  const options = data.options || {};
  const mode = options['border-mode'] || 'transparent';
  const panel = create('div', 'panel');
  const summary = create('div', 'summary');
  summary.append(create('strong', '', '发现 ' + data.summary.matched + ' 张含多余' + (BORDER_MODE_LABELS[mode] || '边缘')));
  summary.append(create('span', '', '已分析 ' + data.summary.analyzed + ' 张 · 跳过 '
    + data.summary.skipped + ' 张 · 点击宿主「提交」将原地覆盖勾选的图片'));
  panel.append(summary);

  const selectionBar = create('div', 'selection-bar');
  const selectAll = create('button', '', '全选');
  selectAll.type = 'button';
  selectAll.addEventListener('click', () => {
    for (const { item } of cardNodes) selection.add(item.assetId);
    updateSelection();
  });
  const invert = create('button', '', '反选');
  invert.type = 'button';
  invert.addEventListener('click', () => {
    for (const { item } of cardNodes) {
      if (selection.has(item.assetId)) selection.delete(item.assetId);
      else selection.add(item.assetId);
    }
    updateSelection();
  });
  selectionCountNode = create('span', '', '');
  selectionBar.append(selectAll, invert, selectionCountNode);
  panel.append(selectionBar);

  const controls = create('div', 'controls');
  const modeLabel = create('label', '', '检测模式');
  const modeSelect = create('select');
  for (const [value, label] of Object.entries(BORDER_MODE_LABELS)) {
    const option = create('option', '', label);
    option.value = value;
    modeSelect.append(option);
  }
  modeSelect.value = mode;
  modeLabel.append(modeSelect);

  const thresholdLabel = create('label', '', '透明阈值');
  const thresholdInput = create('input');
  thresholdInput.type = 'range';
  thresholdInput.min = '0';
  thresholdInput.max = '255';
  thresholdInput.step = '1';
  thresholdInput.value = String(options['alpha-threshold'] ?? 0);
  const thresholdOut = create('output', '', thresholdInput.value);
  thresholdInput.addEventListener('input', () => { thresholdOut.textContent = thresholdInput.value; });
  thresholdLabel.append(thresholdInput, thresholdOut);

  const whiteLabel = create('label', '', '白边容差');
  const whiteInput = create('input');
  whiteInput.type = 'range';
  whiteInput.min = '0';
  whiteInput.max = '255';
  whiteInput.step = '1';
  whiteInput.value = String(options['white-threshold'] ?? 16);
  const whiteOut = create('output', '', whiteInput.value);
  whiteInput.addEventListener('input', () => { whiteOut.textContent = whiteInput.value; });
  whiteLabel.append(whiteInput, whiteOut);

  const paddingLabel = create('label', '', '保留边距');
  const paddingInput = create('input');
  paddingInput.type = 'range';
  paddingInput.min = '0';
  paddingInput.max = '32';
  paddingInput.step = '1';
  paddingInput.value = String(options.padding ?? 0);
  const paddingOut = create('output', '', paddingInput.value + ' px');
  paddingInput.addEventListener('input', () => { paddingOut.textContent = paddingInput.value + ' px'; });
  paddingLabel.append(paddingInput, paddingOut);

  const recalc = create('button', '', '用新参数重新计算');
  recalc.type = 'button';
  recalc.addEventListener('click', () => {
    request({
      type: 'plugin-ui.dialog-complete',
      result: {
        retry: {
          'border-mode': modeSelect.value,
          'alpha-threshold': Number(thresholdInput.value),
          'white-threshold': Number(whiteInput.value),
          padding: Number(paddingInput.value),
        },
      },
    });
  });
  controls.append(modeLabel, thresholdLabel, whiteLabel, paddingLabel, recalc);
  panel.append(controls);

  content.replaceChildren(panel);
  content.append(create('p', 'hint', '鼠标悬浮到原图或裁剪后缩略图上，光标处浮出双图放大镜，同步显示两张图同一位置的细节，滚轮可调倍率。'
    + '裁剪结果写回原资产，保留资产 ID、标签与文件夹位置。'));
  for (const item of data.items) content.append(renderCard(item));
  updateSelection();
  if (data.truncated) {
    content.append(create('p', 'hint', '预览仅展示前 ' + data.items.length + ' 项，未展示的项不会被裁剪。'));
  }
  reportSize();
}

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  if (event.origin !== 'null' && !event.origin.startsWith('serpent-plugin://')) return;
  const message = event.data;
  if (!message || typeof message !== 'object') return;

  if (message.type === 'plugin-ui.theme-changed') {
    for (const [name, value] of Object.entries(message.tokens || {})) {
      document.documentElement.style.setProperty('--serpent-' + name.slice(2), value);
    }
    return;
  }
  if (message.type === 'plugin-ui.dialog-payload') {
    const payload = message.payload;
    if (payload && Array.isArray(payload.items)) render(payload);
    else content.replaceChildren(create('div', 'error-box', '预览数据为空或格式不正确。'));
    return;
  }
  if (message.type === 'plugin-ui.dialog-request-submit') {
    hideLens();
    request({
      type: 'plugin-ui.dialog-complete',
      result: { confirmed: true, selectedIds: [...selection] },
    });
  }
  if (message.type === 'plugin-ui.dialog-cancelled') {
    hideLens();
  }
});

document.addEventListener('mousemove', (event) => {
  if (!lensState.active) return;
  lensState.clientX = event.clientX;
  lensState.clientY = event.clientY;
  positionLens();
});
document.addEventListener('wheel', (event) => {
  if (!lensState.active) return;
  event.preventDefault();
  const delta = event.deltaY < 0 ? 0.5 : -0.5;
  lensState.zoom = clamp(Math.round((lensState.zoom + delta) * 2) / 2, 1.5, 8);
  positionLens();
}, { passive: false });
window.addEventListener('scroll', hideLens, true);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && lensState.active) hideLens();
}, true);

request({
  type: 'plugin-ui.ready',
  contributionId,
  instanceId,
  viewType: 'dialog',
});
