'use strict';

const { spawn } = require('node:child_process');

const SUPPORTED_EXTENSIONS = new Set(['png', 'webp', 'avif', 'tif', 'tiff', 'gif', 'jpg', 'jpeg', 'jpe', 'jfif']);
const JPEG_EXTENSIONS = new Set(['jpg', 'jpeg', 'jpe', 'jfif']);
const BORDER_MODES = new Set(['transparent', 'white', 'both']);
const PAGE_LIMIT = 200;
const PREVIEW_DIALOG_ID = 'trim-preview';
const MAX_PREVIEW_ITEMS = 40;
const MAX_PREVIEW_PAYLOAD_BYTES = 16 * 1024 * 1024;
const ORIGINAL_PREVIEW_MAX_BYTES = 3 * 1024 * 1024;
const MAX_DECODE_PIXELS = 12_000_000;
const DEFAULTS = {
  'border-mode': 'transparent',
  'alpha-threshold': 0,
  'white-threshold': 16,
  padding: 0,
  'max-image-bytes': 20,
  workers: 3,
  'include-linked': false,
  'skip-animated': true,
};

const activeChildren = new Set();

function extensionOf(asset) {
  const name = String(asset && (asset.name || asset.relativeFilePath) || '');
  const match = name.toLowerCase().match(/\.([a-z0-9]+)$/u);
  return match ? match[1] : '';
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function errorMessage(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error);
  return message.replace(/[A-Za-z]:[\\/][^\s]+/gu, '<path>').slice(0, 160);
}

function isCancelled(signal, error) {
  if (signal && signal.aborted) return true;
  return Boolean(error && /cancelled|aborted|SIGKILL/iu.test(String(error.message)));
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function loadBinaries(serpent) {
  return serpent.media.getBinaryPaths();
}

async function loadOptions(serpent, overrides) {
  const options = { ...DEFAULTS };
  const storedEntries = await Promise.all(Object.keys(DEFAULTS).map(async (key) => {
    for (const scope of ['library', 'user']) {
      try {
        const stored = await serpent.storage.get(`settings.${key}`, { scope });
        if (stored !== null && stored !== undefined) return [key, stored];
      } catch {
        continue;
      }
    }
    return null;
  }));
  for (const entry of storedEntries) {
    if (entry) options[entry[0]] = entry[1];
  }
  for (const [key, value] of Object.entries(overrides || {})) {
    if (value !== undefined && value !== null) options[key] = value;
  }
  if (!BORDER_MODES.has(options['border-mode'])) options['border-mode'] = DEFAULTS['border-mode'];
  options['alpha-threshold'] = Math.round(clampNumber(options['alpha-threshold'], 0, 255, DEFAULTS['alpha-threshold']));
  options['white-threshold'] = Math.round(clampNumber(options['white-threshold'], 0, 255, DEFAULTS['white-threshold']));
  options.padding = Math.round(clampNumber(options.padding, 0, 32, DEFAULTS.padding));
  options['max-image-bytes'] = clampNumber(options['max-image-bytes'], 1, 100, DEFAULTS['max-image-bytes']);
  options.workers = Math.round(clampNumber(options.workers, 1, 6, DEFAULTS.workers));
  options['include-linked'] = Boolean(options['include-linked']);
  options['skip-animated'] = Boolean(options['skip-animated']);
  return options;
}

function runBinary(binaryPath, args, input, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const child = spawn(binaryPath, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    activeChildren.add(child);
    const stdoutChunks = [];
    const stderrChunks = [];
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      child.kill('SIGKILL');
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      activeChildren.delete(child);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (aborted || (signal && signal.aborted)) {
        reject(new Error('cancelled'));
        return;
      }
      if (code !== 0) {
        reject(new Error(stderrChunks.join('').trim().slice(0, 200) || `解码进程退出码 ${code}`));
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
    child.stdin.end(input);
  });
}

async function probeDimensions(buffer, ffprobePath, signal) {
  const { stdout } = await runBinary(ffprobePath, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,nb_frames',
    '-of', 'json',
    'pipe:0',
  ], buffer, signal);
  const parsed = JSON.parse(stdout.toString('utf8'));
  const stream = (parsed.streams || [])[0];
  const width = Number(stream && stream.width);
  const height = Number(stream && stream.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('无法读取图片尺寸');
  }
  return { width, height, frames: Number(stream && stream.nb_frames) };
}

async function decodeRgba(buffer, ffmpegPath, sampleWidth, sampleHeight, signal) {
  const filter = sampleWidth > 0 && sampleHeight > 0
    ? `scale=${sampleWidth}:${sampleHeight}:flags=area,format=rgba`
    : 'format=rgba';
  const { stdout } = await runBinary(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', 'pipe:0',
    '-vf', filter,
    '-frames:v', '1',
    '-f', 'rawvideo',
    'pipe:1',
  ], buffer, signal);
  return stdout;
}

function isBlankPixel(rgba, offset, options) {
  const alpha = rgba[offset + 3];
  const transparent = alpha <= options['alpha-threshold'];
  if (options['border-mode'] !== 'white' && transparent) return true;
  if (options['border-mode'] !== 'transparent' && alpha > options['alpha-threshold']) {
    const floor = 255 - options['white-threshold'];
    return rgba[offset] >= floor
      && rgba[offset + 1] >= floor
      && rgba[offset + 2] >= floor;
  }
  return false;
}

function findContentBounds(rgba, width, height, options) {
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (!isBlankPixel(rgba, row + x * 4, options)) {
        if (y < minY) minY = y;
        maxY = y;
        break;
      }
    }
  }
  if (maxY < 0) return null;

  let minX = width;
  let maxX = -1;
  for (let y = minY; y <= maxY; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (!isBlankPixel(rgba, row + x * 4, options)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

function codecArgsFor(mimeType) {
  return mimeType === 'image/jpeg'
    ? ['-vcodec', 'mjpeg', '-q:v', '2']
    : ['-vcodec', 'png'];
}

async function cropImage(buffer, ffmpegPath, region, mimeType, signal) {
  const { stdout } = await runBinary(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', 'pipe:0',
    '-vf', `crop=${region.width}:${region.height}:${region.x}:${region.y}`,
    '-frames:v', '1',
    '-f', 'image2pipe',
    ...codecArgsFor(mimeType),
    'pipe:1',
  ], buffer, signal);
  if (stdout.length === 0) throw new Error('裁剪结果为空');
  return stdout;
}

async function renderImagePreview(buffer, ffmpegPath, maxEdge, mimeType, signal) {
  const { stdout } = await runBinary(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', 'pipe:0',
    '-vf', `scale='min(${maxEdge},iw)':-2`,
    '-frames:v', '1',
    '-f', 'image2pipe',
    ...codecArgsFor(mimeType),
    'pipe:1',
  ], buffer, signal);
  const prefix = mimeType === 'image/jpeg' ? 'data:image/jpeg;base64,' : 'data:image/png;base64,';
  return prefix + stdout.toString('base64');
}

function pageItems(page) {
  if (Array.isArray(page)) return page;
  if (page && Array.isArray(page.items)) return page.items;
  return [];
}

async function listAllImages(scoped) {
  const result = [];
  const seen = new Set();
  for (let offset = 0; ; offset += PAGE_LIMIT) {
    const page = await scoped.assets.list({ recursive: true, limit: PAGE_LIMIT, offset });
    const items = pageItems(page);
    for (const asset of items) {
      if (seen.has(asset.id)) continue;
      seen.add(asset.id);
      if (asset.mediaType === 'image' && SUPPORTED_EXTENSIONS.has(extensionOf(asset))) result.push(asset);
    }
    if (items.length === 0) break;
    if (page && typeof page.hasMore === 'boolean') {
      if (!page.hasMore) break;
    } else if (items.length < PAGE_LIMIT) {
      break;
    }
  }
  return result;
}

async function listByIDs(scoped, assetIds) {
  const result = [];
  for (let offset = 0; offset < assetIds.length; offset += PAGE_LIMIT) {
    const batch = assetIds.slice(offset, offset + PAGE_LIMIT);
    const page = await scoped.assets.list({ assetIds: batch, limit: PAGE_LIMIT });
    result.push(...pageItems(page));
  }
  return result;
}

async function mapWithConcurrency(items, limit, worker, signal) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      if (signal && signal.aborted) throw new Error('cancelled');
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function analyzeAsset(scoped, asset, options, binaries, signal) {
  const name = String(asset.name || asset.relativeFilePath || asset.id || '未知图片');
  const ext = extensionOf(asset);
  if (options['include-linked'] === false && asset.locationKind === 'linked') {
    return { skipped: { name, reason: '链接资产' } };
  }
  if (SUPPORTED_EXTENSIONS.has(ext) === false) {
    return { skipped: { name, reason: '格式不支持' } };
  }
  const outputMime = JPEG_EXTENSIONS.has(ext) ? 'image/jpeg' : 'image/png';
  const byteSize = Number(asset.byteSize) || 0;
  if (byteSize > options['max-image-bytes'] * 1024 * 1024) {
    return { skipped: { name, reason: '超过体积上限' } };
  }
  const content = await scoped.assets.readContent(asset.id);
  if (content.truncated) {
    return { skipped: { name, reason: '内容被截断' } };
  }
  const buffer = Buffer.from(content.dataBase64, 'base64');
  if (signal && signal.aborted) throw new Error('cancelled');

  const { width, height, frames } = await probeDimensions(buffer, binaries.ffprobePath, signal);
  if (options['skip-animated'] && (ext === 'gif' || (Number.isFinite(frames) && frames > 1))) {
    return { skipped: { name, reason: '动图已跳过' } };
  }

  const scale = width * height > MAX_DECODE_PIXELS
    ? 2048 / Math.max(width, height)
    : 1;
  const sampleWidth = scale < 1 ? Math.max(1, Math.round(width * scale)) : width;
  const sampleHeight = scale < 1 ? Math.max(1, Math.round(height * scale)) : height;
  const rgba = await decodeRgba(
    buffer,
    binaries.ffmpegPath,
    scale < 1 ? sampleWidth : 0,
    scale < 1 ? sampleHeight : 0,
    signal,
  );
  if (rgba.length < sampleWidth * sampleHeight * 4) {
    throw new Error('图片解码结果不完整');
  }

  const bounds = findContentBounds(rgba, sampleWidth, sampleHeight, options);
  if (!bounds) {
    return { skipped: { name, reason: '全空白图片' } };
  }

  const padding = options.padding;
  const x = Math.max(0, Math.floor(bounds.minX / scale) - padding);
  const y = Math.max(0, Math.floor(bounds.minY / scale) - padding);
  const right = Math.min(width, Math.ceil((bounds.maxX + 1) / scale) + padding);
  const bottom = Math.min(height, Math.ceil((bounds.maxY + 1) / scale) + padding);
  const cropWidth = right - x;
  const cropHeight = bottom - y;
  if (cropWidth <= 0 || cropHeight <= 0) {
    return { skipped: { name, reason: '全空白图片' } };
  }
  if (x === 0 && y === 0 && cropWidth === width && cropHeight === height) {
    return { skipped: { name, reason: '无多余边缘' } };
  }

  const region = { x, y, width: cropWidth, height: cropHeight };
  const cropped = await cropImage(buffer, binaries.ffmpegPath, region, outputMime, signal);
  const afterThumb = await renderImagePreview(cropped, binaries.ffmpegPath, 360, outputMime, signal);
  const dataPrefix = outputMime === 'image/jpeg' ? 'data:image/jpeg;base64,' : 'data:image/png;base64,';
  const afterLarge = cropped.length <= ORIGINAL_PREVIEW_MAX_BYTES
    ? dataPrefix + cropped.toString('base64')
    : await renderImagePreview(cropped, binaries.ffmpegPath, 1400, outputMime, signal);

  return {
    match: {
      assetId: asset.id,
      name,
      originalWidth: width,
      originalHeight: height,
      width: cropWidth,
      height: cropHeight,
      x,
      y,
      removedPercent: Math.round((1 - (cropWidth * cropHeight) / (width * height)) * 1000) / 10,
      beforeBytes: byteSize,
      afterBytes: cropped.length,
      revisionId: content.revisionId || asset.currentRevisionId || '',
      croppedBase64: cropped.toString('base64'),
      outputMime,
      afterThumb,
      afterLarge,
    },
  };
}

async function analyzeAssets(scoped, assets, options, binaries, signal, reportProgress) {
  const matches = [];
  const skipped = [];
  let done = 0;
  let lastReport = 0;

  await mapWithConcurrency(assets, options.workers, async (asset) => {
    try {
      const result = await analyzeAsset(scoped, asset, options, binaries, signal);
      if (result.match) matches.push(result.match);
      else skipped.push(result.skipped);
    } catch (error) {
      if (isCancelled(signal, error)) throw error;
      const name = String(asset.name || asset.relativeFilePath || asset.id || '未知图片');
      skipped.push({ name, reason: errorMessage(error) });
    } finally {
      done += 1;
      const now = Date.now();
      if (reportProgress && (now - lastReport > 200 || done === assets.length)) {
        lastReport = now;
        await reportProgress(done, assets.length);
      }
    }
  }, signal);

  matches.sort((a, b) => b.removedPercent - a.removedPercent || a.name.localeCompare(b.name));
  return { matches, skipped, analyzed: assets.length };
}

function buildPreviewPayload(analysis, options) {
  const payloadItems = [];
  let bytesUsed = 0;
  let truncated = false;
  for (const [index, match] of analysis.matches.entries()) {
    const previewItem = {
      assetId: match.assetId,
      name: match.name,
      originalWidth: match.originalWidth,
      originalHeight: match.originalHeight,
      width: match.width,
      height: match.height,
      x: match.x,
      y: match.y,
      removedPercent: match.removedPercent,
      beforeBytes: match.beforeBytes,
      afterBytes: match.afterBytes,
      afterThumb: match.afterThumb,
      afterLarge: match.afterLarge,
    };
    const bytes = Buffer.byteLength(JSON.stringify(previewItem), 'utf8');
    if (index >= MAX_PREVIEW_ITEMS || bytesUsed + bytes > MAX_PREVIEW_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    bytesUsed += bytes;
    payloadItems.push(previewItem);
  }
  return {
    version: 1,
    summary: {
      analyzed: analysis.analyzed,
      skipped: analysis.skipped.length,
      matched: analysis.matches.length,
    },
    options: {
      'border-mode': options['border-mode'],
      'alpha-threshold': options['alpha-threshold'],
      'white-threshold': options['white-threshold'],
      padding: options.padding,
    },
    truncated,
    items: payloadItems,
  };
}

async function confirmPreview(scoped, payload, signal, serpent) {
  if (signal && signal.aborted) throw new Error('cancelled');
  try {
    const result = await scoped.ui.openDialog({
      dialogId: PREVIEW_DIALOG_ID,
      payload,
    });
    return result || null;
  } catch (error) {
    if (isCancelled(signal, error)) throw error;
    await serpent.ui.notify({
      severity: 'error',
      title: '边缘裁剪预览',
      message: `预览打开失败：${errorMessage(error)}，已取消，未修改任何图片。`,
    });
    return null;
  }
}

async function applyTrim(scoped, matches, signal, reportProgress) {
  let replaced = 0;
  const failures = [];
  await mapWithConcurrency(matches, 2, async (item) => {
    if (signal && signal.aborted) throw new Error('cancelled');
    try {
      await scoped.assets.replaceContent(item.assetId, item.croppedBase64, {
        ...(item.revisionId ? { expectedRevisionId: item.revisionId } : {}),
        mimeHint: item.outputMime || 'image/png',
      });
      replaced += 1;
    } catch (error) {
      if (isCancelled(signal, error)) throw error;
      failures.push({ name: item.name, reason: errorMessage(error) });
    } finally {
      if (reportProgress) await reportProgress(replaced + failures.length, matches.length);
    }
  }, signal);
  return { replaced, failures };
}

function assertLibrary(serpent, context) {
  const invocation = context && context.invocation ? context.invocation : context;
  const libraryId = (invocation && (invocation.libraryId || invocation.targetLibraryId))
    || (context && context.targetLibraryId)
    || null;
  if (!libraryId || libraryId === '__serpent_global_runtime__') return null;
  return libraryId;
}

async function enqueueTrim(serpent, libraryId, payload) {
  await serpent.forLibrary(libraryId).jobs.enqueue({
    handlerId: 'trim',
    payload: { ...payload, libraryId },
    recoveryStrategy: 'idempotent',
  });
}

function registerCommand(serpent, id, handler) {
  serpent.commands.register(id, async (commandContext) => {
    try {
      await handler(commandContext);
    } catch (error) {
      await serpent.ui.notify({
        severity: 'error',
        title: '裁剪边缘',
        message: `操作失败：${errorMessage(error)}`,
      });
    }
  });
}

exports.setup = async function setup(context) {
  const serpent = context.serpent || context;

  context.subscriptions?.add(() => {
    for (const child of activeChildren) child.kill('SIGKILL');
    activeChildren.clear();
  });
  context.signal?.addEventListener('abort', () => {
    for (const child of activeChildren) child.kill('SIGKILL');
    activeChildren.clear();
  });

  registerCommand(serpent, 'trim-selection', async (commandContext) => {
    const libraryId = assertLibrary(serpent, commandContext);
    if (!libraryId) {
      await serpent.ui.notify({ severity: 'warning', title: '裁剪边缘', message: '请先打开一个资源库。' });
      return;
    }
    const invocation = commandContext.invocation || commandContext;
    const selected = pageItems(invocation.selection && invocation.selection.assets);
    const images = selected
      .filter((asset) => asset.mediaType === 'image' && SUPPORTED_EXTENSIONS.has(extensionOf(asset)))
      .map((asset) => ({
        id: asset.id,
        name: asset.name,
        relativeFilePath: asset.relativeFilePath,
        mediaType: asset.mediaType,
        byteSize: asset.byteSize,
        locationKind: asset.locationKind,
      }));
    if (images.length === 0) {
      await serpent.ui.notify({ severity: 'info', title: '裁剪边缘', message: '请选中 PNG、JPEG、WebP 等常见图片。' });
      return;
    }
    await enqueueTrim(serpent, libraryId, { mode: 'selection', assets: images });
  });

  registerCommand(serpent, 'trim-library', async (commandContext) => {
    const libraryId = assertLibrary(serpent, commandContext);
    if (!libraryId) {
      await serpent.ui.notify({ severity: 'warning', title: '裁剪边缘', message: '请先打开一个资源库。' });
      return;
    }
    const options = await loadOptions(serpent, {});
    const config = await serpent.ui.openDialog({
      title: '扫描多余边缘',
      width: 'medium',
      submitLabel: '开始扫描',
      render(ui) {
        const borderMode = ui.state(options['border-mode']);
        const threshold = ui.state(options['alpha-threshold']);
        const whiteThreshold = ui.state(options['white-threshold']);
        const padding = ui.state(options.padding);
        const includeLinked = ui.state(options['include-linked']);
        const skipAnimated = ui.state(options['skip-animated']);
        return ui.column(
          ui.heading('扫描设置'),
          ui.note('扫描整个资源库，检测并裁剪上下左右的多余透明边框或白边。默认先检测透明边，未发现时自动改扫白边；覆盖前会弹出对比预览。'),
          ui.select({
            id: 'border-mode',
            label: '边缘检测模式',
            value: borderMode.get(),
            options: [
              { value: 'transparent', label: '仅透明边' },
              { value: 'white', label: '仅白边' },
              { value: 'both', label: '透明边 + 白边' },
            ],
            onChange: borderMode.set,
          }),
          ui.slider({
            id: 'alpha-threshold',
            label: '透明判定阈值（0 表示仅完全透明）',
            value: threshold.get(),
            min: 0,
            max: 255,
            step: 1,
            onChange: threshold.set,
          }),
          ui.slider({
            id: 'white-threshold',
            label: '白边容差（0 表示仅纯白）',
            value: whiteThreshold.get(),
            min: 0,
            max: 255,
            step: 1,
            onChange: whiteThreshold.set,
          }),
          ui.slider({
            id: 'padding',
            label: '保留边距（像素）',
            value: padding.get(),
            min: 0,
            max: 32,
            step: 1,
            onChange: padding.set,
          }),
          ui.toggle({
            id: 'include-linked',
            label: '包含链接资产',
            value: includeLinked.get(),
            onChange: includeLinked.set,
          }),
          ui.toggle({
            id: 'skip-animated',
            label: '跳过动图',
            value: skipAnimated.get(),
            onChange: skipAnimated.set,
          }),
        );
      },
    });
    if (config === null || config === undefined) return;
    await enqueueTrim(serpent, libraryId, {
      mode: 'library',
      options: {
        'border-mode': config['border-mode'],
        'alpha-threshold': config['alpha-threshold'],
        'white-threshold': config['white-threshold'],
        padding: config.padding,
        'include-linked': config['include-linked'],
        'skip-animated': config['skip-animated'],
      },
    });
  });

  serpent.jobs.registerHandler('trim', async (payload, job, signal) => {
    try {
      await runTrimJob(serpent, payload, job, signal);
    } catch (error) {
      if (isCancelled(signal, error)) throw error;
      await serpent.ui.notify({
        severity: 'error',
        title: '裁剪边缘',
        message: `任务失败：${errorMessage(error)}`,
      });
      throw error;
    }
  });
};

async function runTrimJob(serpent, payload, job, signal) {
  const libraryId = (payload && payload.libraryId) || (job && job.targetLibraryId);
  if (!libraryId) throw new Error('缺少目标资源库');
  const scoped = serpent.forLibrary(libraryId);
  const options = await loadOptions(serpent, payload && payload.options);
  const report = (completed, total, phase, message) => scoped.jobs.reportProgress({
    jobId: job.jobId,
    completed,
    total,
    phase,
    message,
  });

  const binaries = await loadBinaries(serpent);
  const assets = payload.mode === 'selection'
    ? (Array.isArray(payload.assets) ? payload.assets : await listByIDs(scoped, payload.assetIds || []))
    : await listAllImages(scoped);

  if (assets.length === 0) {
    await serpent.ui.notify({ severity: 'info', title: '裁剪边缘', message: '没有可分析的图片。' });
    return;
  }

  let completed = 0;
  let total = assets.length;
  let analysis = await analyzeAssets(
    scoped,
    assets,
    options,
    binaries,
    signal,
    (done) => report(done, total, 'analyzing', '正在检测多余边缘'),
  );
  completed = total;
  if (signal && signal.aborted) throw new Error('cancelled');

  if (analysis.matches.length === 0 && options['border-mode'] === 'transparent') {
    const fallback = await loadOptions(serpent, { ...options, 'border-mode': 'white' });
    total = assets.length * 2;
    analysis = await analyzeAssets(
      scoped,
      assets,
      fallback,
      binaries,
      signal,
      (done) => report(completed + done, total, 'analyzing', '未发现透明边，正在检测白边'),
    );
    completed = total;
    Object.assign(options, fallback);
    if (signal && signal.aborted) throw new Error('cancelled');
  }

  if (analysis.matches.length === 0) {
    await report(completed, total, 'done', '未发现多余边缘');
    await serpent.ui.notify({
      severity: 'info',
      title: '裁剪边缘',
      message: `已分析 ${analysis.analyzed} 张图片，未发现多余透明边或白边。`,
    });
    return;
  }

  let targets = [];
  for (;;) {
    const previewPayload = buildPreviewPayload(analysis, options);
    const result = await confirmPreview(scoped, previewPayload, signal, serpent);
    if (result && result.retry) {
      const nextOptions = await loadOptions(serpent, {
        ...options,
        ...result.retry,
      });
      if (signal && signal.aborted) throw new Error('cancelled');
      completed = 0;
      total = assets.length;
      analysis = await analyzeAssets(
        scoped,
        assets,
        nextOptions,
        binaries,
        signal,
        (done) => report(done, total, 'analyzing', '正在按新参数重新检测'),
      );
      completed = total;
      Object.assign(options, nextOptions);
      if (analysis.matches.length === 0) {
        await report(completed, total, 'done', '未发现多余边缘');
        await serpent.ui.notify({
          severity: 'info',
          title: '裁剪边缘',
          message: '按新参数重新检测后，未发现多余边缘框。',
        });
        return;
      }
      continue;
    }
    if (!result || result.confirmed !== true) {
      await report(completed, total, 'done', '已取消');
      await serpent.ui.notify({ severity: 'info', title: '裁剪边缘', message: '已取消，未修改任何图片。' });
      return;
    }
    const selectedIds = Array.isArray(result.selectedIds) ? new Set(result.selectedIds) : null;
    targets = selectedIds
      ? analysis.matches.filter((item) => selectedIds.has(item.assetId))
      : analysis.matches;
    if (targets.length === 0) {
      await report(completed, total, 'done', '已取消');
      await serpent.ui.notify({ severity: 'info', title: '裁剪边缘', message: '未勾选任何图片，未修改任何图片。' });
      return;
    }
    break;
  }

  const writeTotal = targets.length;
  await report(completed, completed + writeTotal, 'writing', '正在写回裁剪结果');
  const { replaced, failures } = await applyTrim(
    scoped,
    targets,
    signal,
    (done) => report(completed + done, completed + writeTotal, 'writing', `正在写回裁剪结果（${done}/${writeTotal}）`),
  );
  await report(completed + replaced + failures.length, completed + writeTotal, 'done', '裁剪完成');
  const failNote = failures.length > 0 ? `，${failures.length} 张写入失败` : '';
  await serpent.ui.notify({
    severity: failures.length > 0 ? 'warning' : 'info',
    title: '裁剪边缘',
    message: `已原地裁剪 ${replaced} 张图片${failNote}。`,
  });
}

exports.dispose = async function dispose() {
  for (const child of activeChildren) child.kill('SIGKILL');
  activeChildren.clear();
};
