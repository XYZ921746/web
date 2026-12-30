// 情景演绎（Live2D 舞台）：剧情界面的全屏舞台，只负责界面与表现（口型、表情/动作/情绪驱动）。
// 依赖 manifest.after = ['live2d-models']（缺它会被拒绝加载）；[操作:] 的剥离与分归宿主 web/js/agent-tags.js，本插件经 ElainaTags.registerOperationHandler 只追加水印/静音。
function initLive2DCore(host) {
  'use strict';

  // 前置资源插件每次经 host.require 动态取 api：前置被重载后不会拿到失效引用。
  function modelsApi() {
    try {
      const r = typeof host.require === 'function' ? host.require('live2d-models') : null;
      return (r && r.ok && r.api) ? r.api : null;
    } catch (e) { return null; }
  }

  // 舞台自己的偏好走 host.storage：布尔与数字按原生类型写入，读取兼容已有的 '1'/'0' 字符串。
  const L2D_PREFIX = 'galgame.live2d.';
  const LS = {
    getItem(k) { try { const v = host.storage.get(k, null); return v === undefined ? null : v; } catch (e) { return null; } },
    setItem(k, v) { try { host.storage.set(k, v); return true; } catch (e) { return false; } },
    removeItem(k) { try { host.storage.remove(k); } catch (e) { /* 忽略 */ } },
    get length() { try { return host.storage.keys().length; } catch (e) { return 0; } },
    key(i) { try { return host.storage.keys()[i] ?? null; } catch (e) { return null; } },
  };
  function boolVal(v, dflt) {
    if (v === true || v === '1' || v === 1) return true;
    if (v === false || v === '0' || v === 0) return false;
    return dflt;
  }

  // 把 live2d.* 键迁到 galgame.live2d.*：只迁新键不存在的，避免覆盖用户已改的设置；源键保留以便回滚。
  function migrateL2dStorage() {
    try {
      const legacy = [];
      for (let i = 0; i < LS.length; i++) {
        const k = LS.key(i);
        if (k && k.indexOf('live2d.') === 0) legacy.push(k);
      }
      for (const k of legacy) {
        const next = L2D_PREFIX + k.slice('live2d.'.length);
        const val = LS.getItem(k);
        if (LS.getItem(next) === null && val !== null) LS.setItem(next, val);
      }
    } catch (e) { /* 存储不可用时从默认设置起步，不影响舞台打开 */ }
  }
  migrateL2dStorage();

  let app = null;
  let model = null;
  let container = null;
  let isOpen = false;
  let speaking = false;
  let mouthEnergy = 1; // 情绪驱动的说话嘴型幅度（激动大/平静小）
  let rafRunning = false;
  let renderRafId = null;
  let currentExpression = null;
  let modelsList = [];
  // 当前模型在舞台未打开时也要记住，重启后不能总跳回列表第一个。
  let selectedModel = (function () {
    const v = LS.getItem(L2D_PREFIX + 'selectedModel');
    return typeof v === 'string' ? v.trim() : (v != null ? String(v) : '');
  })();
  let currentModelExps = [];   // 当前模型可用表情文件名（.exp3.json，供 AI 决策）
  let currentModelMotions = []; // 当前模型可用动作文件名（.motion3.json，供 AI 决策）
  // 清单是否已从服务端拿到（区分"未知"与"确定为空"，见 resolveExpressionFile）
  let modelAssetListKnown = false;
  // 模型尺寸/位置状态（图片网格式拖拽调整）：sx/sy 绝对缩放倍数，cx/cy 中心屏幕位置比例（0~1）
  let resizeState = { sx: 1, sy: 1, cx: 0.5, cy: 0.5 };
  let legacyScaleHint = null;
  let needsInitScale = false; // 首次使用：按高度 65% 自适应
  // 水印开关（通用探测：模型 exp 目录含"水印"的表情，如 悠小喵「水印开关」Param85=1）
  let watermarkExp = null;   // 探测到的水印开关表情文件名（如 水印开关.exp3.json）
  let watermarkParamId = null; // 该表情设置的参数 Id（如 Param85）
  let watermarkValue = 1;    // 该表情设置的参数值（隐藏水印的值，默认 1）
  let watermarkOn = false;   // 当前水印是否已隐藏
  let watermarkKeyHandler = null; // 键盘监听引用（open/close 挂载/卸载）
  // 鼠标追踪（模型头部/眼睛跟随鼠标）
  let mouseTarget = { x: 0, y: 0 };
  let mouseCurrent = { x: 0, y: 0 };
  let mouseTrackRaf = null;
  let mouseMoveHandler = null;
  // 语音音量（VAD）：真实 TTS 音量驱动嘴型（null = 用正弦波模拟）
  let voiceEnergy = null;

  function resizeStorageKey() { return selectedModel ? L2D_PREFIX + 'resize.' + selectedModel : L2D_PREFIX + 'resize'; }

  function sanitizeResize(o) {
    const s = {};
    // 只做宽范围防垃圾值，精确钳制在 applyModelSize 里按屏幕/模型动态计算
    s.sx = isFinite(o.sx) && o.sx > 0 ? Math.min(1e6, Math.max(1e-4, o.sx)) : 1;
    s.sy = isFinite(o.sy) && o.sy > 0 ? Math.min(1e6, Math.max(1e-4, o.sy)) : s.sx;
    s.cx = isFinite(o.cx) ? Math.min(1, Math.max(0, o.cx)) : 0.5;
    s.cy = isFinite(o.cy) ? Math.min(1, Math.max(0, o.cy)) : 0.5;
    return s;
  }

  function parseStoredResize(raw) {
    if (!raw) return null;
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (o && typeof o === 'object' && isFinite(o.sx) && o.sx > 0) ? sanitizeResize(o) : null;
  }

  function loadResizeState() {
    // 先看当前模型的专属记忆，否则回退全局设置
    if (selectedModel) {
      try {
        const r = parseStoredResize(LS.getItem(L2D_PREFIX + 'resize.' + selectedModel));
        if (r) return r;
      } catch { /* ignore */ }
    }
    try {
      const r = parseStoredResize(LS.getItem(L2D_PREFIX + 'resize'));
      if (r) return r;
    } catch { /* ignore */ }
    try {
      const old = Number(LS.getItem(L2D_PREFIX + 'scale'));
      if (isFinite(old) && old > 0) {
        legacyScaleHint = Math.min(1.2, Math.max(0.2, old));
        return { sx: 1, sy: 1, cx: 0.5, cy: 0.5 };
      }
    } catch { /* ignore */ }
    needsInitScale = true;
    return { sx: 1, sy: 1, cx: 0.5, cy: 0.5 };
  }

  function saveResizeState() {
    LS.setItem(resizeStorageKey(), { sx: resizeState.sx, sy: resizeState.sy, cx: resizeState.cx, cy: resizeState.cy });
  }

  // 模型在 scale=1 时的自然包围盒（模型单位，高度约 1~2）
  function modelUnitBounds() {
    try {
      const b = model.getLocalBounds();
      if (b.width > 0 && b.height > 0 && isFinite(b.width) && isFinite(b.height)) return { w: b.width, h: b.height };
    } catch { /* ignore */ }
    try {
      const im = model.internalModel;
      if (im && isFinite(im.width) && im.width > 0 && isFinite(im.height) && im.height > 0) return { w: im.width, h: im.height };
    } catch { /* ignore */ }
    return null;
  }

  // 动态钳制：渲染高度限制在屏幕高的 2%~600%
  function clampScale(v) {
    if (!isFinite(v) || v <= 0) return 0.01;
    let min = 0.01, max = 100;
    if (model && app && app.screen.height > 0) {
      const u = modelUnitBounds();
      if (u && u.h > 0) {
        min = (0.02 * app.screen.height) / u.h;
        max = (6 * app.screen.height) / u.h;
      }
    }
    return Math.min(max, Math.max(min, v));
  }

  const EXPRESSION_MAP = {
    happy: '星星眼', sad: '哭哭', blush: '脸红', dizzy: '晕晕眼', angry: '黑脸',
    think: '前倾', smile: '常规', cry: '流泪', shy: '扶脸', phone: '看手机',
    note: '记笔记', fly: '飞头',
  };
  const MOTION_MAP = { wave: '常规', bow: '前倾' };

  // 情绪系统：情绪 → 表情 + 嘴型幅度 + 触发词/emoji；[情绪:xxx] 显式驱动，无标签时按触发词自动推断
  const EMOTION_MAP = {
    happy: { exp: 'happy', energy: 1.2, keys: ['开心', '高兴', '哈哈', '太好了', '太棒了', '真棒', '真开心', '喜欢', '笑死', '不错嘛', '好耶', '开心', '😄', '😆', '🥳', '😊', '🎉'] },
    sad: { exp: 'sad', energy: 0.65, keys: ['难过', '伤心', '呜呜', '想哭', '悲伤', '遗憾', '不开心', '好难过', '失落', '😢', '😭', '💔'] },
    angry: { exp: 'angry', energy: 1.35, keys: ['生气', '愤怒', '哼', '讨厌', '可恶', '气死', '真气人', '烦死了', '😡', '😠', '💢'] },
    shy: { exp: 'blush', energy: 0.85, keys: ['害羞', '脸红', '不好意思', '讨厌啦', '别这样', '难为情', '😳', '🥰'] },
    surprised: { exp: 'dizzy', energy: 1.4, keys: ['惊讶', '震惊', '哇', '居然', '不会吧', '天哪', '真的假的', '😮', '😱', '🤯'] },
    cry: { exp: 'cry', energy: 0.55, keys: ['委屈', '哭唧唧', '泪流', '哇哇哭'] },
    think: { exp: 'think', energy: 0.8, keys: ['思考', '想想', '让我想想', '嗯…', '嗯...', '让我想想', '🤔'] },
    dizzy: { exp: 'dizzy', energy: 0.7, keys: ['晕', '头晕', '天旋地转', '😵'] },
    calm: { exp: 'smile', energy: 1.0, keys: ['平静', '嗯嗯', '好的', '没事', '放心', '😌'] },
  };

  function buildUI() {
    const layer = document.createElement('div');
    layer.id = 'live2d-call-host';
    layer.innerHTML = `
      <div id="live2d-stage" class="live2d-stage">
        <!-- 右上角只留退出。语音输入在下方聊天框那一行（麦克风就在输入框旁边）。 -->
        <button id="live2d-exit-btn" class="live2d-exit-btn" type="button" title="退出情景演绎" aria-label="退出情景演绎">✕</button>
        <div id="live2d-canvas-wrap" class="live2d-canvas-wrap">
          <canvas id="live2d-canvas"></canvas>
          <!-- 立绘模式：同一个舞台里只放立绘，气泡位置、打字机、输入行全部复用 -->
          <div id="ggL2dPortrait" class="live2d-portrait">
            <img id="ggL2dPortraitImg" alt="伊蕾娜">
            <div id="ggL2dPortraitEmpty" class="live2d-portrait-empty">切换到「图片立绘」并启用「伊蕾娜立绘与情绪」后，这里会显示立绘</div>
          </div>
          <div id="live2d-bubble-wrap" class="live2d-bubble-wrap">
            <div id="live2d-gg-dialog" class="live2d-gg-dialog">
              <div id="live2d-gg-name">伊蕾娜</div>
              <div id="live2d-gg-text" class="gg-stext"></div>
              <div id="live2d-gg-input-row" class="gg-srow">
                <input id="live2d-gg-input" type="text" placeholder="和伊蕾娜说点什么…（回车发送）" autocomplete="off">
                <button id="live2d-mic-btn" class="gg-mic-btn" type="button" title="语音输入：点一下开始说话" aria-label="语音输入">🎤</button>
                <button id="live2d-gg-send" type="button" title="发送">➤</button>
              </div>
            </div>
          </div>
          <div class="live2d-name-tag" id="live2d-name-tag">情景演绎中</div>
          <div class="live2d-follow-hint" id="live2d-follow-hint" title="点击开启鼠标跟随">鼠标跟随已关闭 · 点此开启</div>
          <div id="live2d-resize-box" class="live2d-resize-box" title="拖动移动 · 拖手柄调整大小">
            <div class="live2d-handle" data-dir="nw"></div>
            <div class="live2d-handle" data-dir="n"></div>
            <div class="live2d-handle" data-dir="ne"></div>
            <div class="live2d-handle" data-dir="e"></div>
            <div class="live2d-handle" data-dir="se"></div>
            <div class="live2d-handle" data-dir="s"></div>
            <div class="live2d-handle" data-dir="sw"></div>
            <div class="live2d-handle" data-dir="w"></div>
          </div>
        </div>
        <div class="live2d-bottombar">
          <button id="live2d-adjust-toggle" class="live2d-adjust-btn" title="显示/隐藏模型调整框">📐</button>
        </div>
      </div>
    `;
    // 舞台样式全部在 style.css（manifest.styles 托管），随插件停用自动失效，这里不再注入 <style>。
    container = layer;
    document.body.appendChild(layer);

    const exitBtn = layer.querySelector('#live2d-exit-btn');
    if (exitBtn) exitBtn.addEventListener('click', close);

    // 语音输入：识别结果由宿主直接发出（与主界面同一链路）；voice-state 监听由 open/close 管理。
    const micBtn = layer.querySelector('#live2d-mic-btn');
    if (micBtn) {
      micBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        try {
          if (typeof host.dictate === 'function') host.dictate();
        } catch (e) { host.error('语音输入不可用', e); }
        // 后续状态变化由 voice-state 事件驱动刷新，点击后只需立即对齐一次。
        syncMicBtn();
      });
      syncMicBtn();
    }
    const nameTag = layer.querySelector('#live2d-name-tag');
    if (nameTag) nameTag.addEventListener('click', () => {
      if (!getSelectedModelInfo()) openModelsSettingsHost();
    });
    const adjustBtn = layer.querySelector('#live2d-adjust-toggle');
    if (adjustBtn) adjustBtn.addEventListener('click', toggleAdjustBox);
    // 气泡输入行回车发送；发送走 host.sendUserMessage，与主界面共用同一份对话数据。
    const sendBtn = layer.querySelector('#live2d-gg-send');
    const inputEl = layer.querySelector('#live2d-gg-input');
    if (sendBtn) sendBtn.addEventListener('click', (ev) => { ev.stopPropagation(); sendBubbleText(); });
    if (inputEl) {
      inputEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ev.stopPropagation(); sendBubbleText(); }
      });
      inputEl.addEventListener('click', (ev) => ev.stopPropagation());
    }
    // 「鼠标跟随已关闭」提示：点击直接开启，避免用户误以为是模型不支持
    const followHint = layer.querySelector('#live2d-follow-hint');
    if (followHint) followHint.addEventListener('click', () => setMouseFollow(true));
    // 鼠标追踪监听器在 ensureMouseTracking 挂载（每次 open 确保在位，close 移除）

    // 调整框拖拽：手柄缩放 / 框内移动
    const box = layer.querySelector('#live2d-resize-box');
    if (box && typeof box.querySelectorAll === 'function') {
      box.querySelectorAll('.live2d-handle').forEach(h => {
        h.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          startDrag(e, 'resize', h.dataset.dir);
        });
      });
      box.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        startDrag(e, 'move', '');
      });
      box.addEventListener('pointermove', (e) => {
        if (!dragState) return;
        e.preventDefault();
        moveDrag(e);
      });
      const endDragHandler = () => endDrag();
      box.addEventListener('pointerup', endDragHandler);
      box.addEventListener('pointercancel', endDragHandler);
      box.addEventListener('lostpointercapture', endDragHandler);
    }
  }

  function syncMicBtn() {
    const micBtn = document.getElementById('live2d-mic-btn');
    if (!micBtn) return;
    let configured = false;
    try { configured = typeof host.dictationConfigured === 'function' && host.dictationConfigured(); } catch (e) { configured = false; }
    micBtn.style.display = configured ? '' : 'none';
    let st = 'idle';
    try { st = typeof host.dictationState === 'function' ? String(host.dictationState()) : 'idle'; } catch (e) { st = 'idle'; }
    const listening = st === 'listening' || st === 'paused';
    micBtn.classList.toggle('is-listening', listening);
    micBtn.textContent = listening ? '⏹' : '🎤';
    micBtn.title = listening ? '结束并发送' : '语音输入：点一下开始说话';
  }

  function onVoiceStateChange() {
    if (isOpen) syncMicBtn();
  }

  function openModelsSettingsHost() {
    try {
      if (typeof host.hasSettings === 'function' && typeof host.openSettings === 'function'
          && host.hasSettings('live2d-models')) {
        if (host.openSettings('live2d-models') !== false) return;
      }
    } catch (e) { /* 走下方引导提示 */ }
    host.alert('请到「设置 → 插件」启用「Live2D 引擎与模型」，再点它卡片上的齿轮上传或管理模型。', '管理模型');
  }

  // 模型选中兜底只在这一处：已存选择仍在列表里就不动，否则落到第一个并写回存储。
  function ensureSelectedModel() {
    if (selectedModel && modelsList.some((m) => m && m.name === selectedModel)) return selectedModel;
    selectedModel = modelsList.length && modelsList[0] ? modelsList[0].name : '';
    if (selectedModel) LS.setItem(L2D_PREFIX + 'selectedModel', selectedModel);
    return selectedModel;
  }

  // 模型目录改名后同步按模型名存的尺寸/水印键（新键已存在时不覆盖值，只清掉旧键），并更新选中的模型名。
  function migrateRenamePair(oldName, newName) {
    const from = String(oldName || '').trim();
    const to = String(newName || '').trim();
    if (!from || !to || from === to) return;
    for (const suffix of ['resize.', 'wm.']) {
      const oldKey = L2D_PREFIX + suffix + from;
      const newKey = L2D_PREFIX + suffix + to;
      const v = LS.getItem(oldKey);
      if (v === null) continue;
      if (LS.getItem(newKey) !== null || LS.setItem(newKey, v)) LS.removeItem(oldKey);
    }
    if (selectedModel === from) {
      selectedModel = to;
      LS.setItem(L2D_PREFIX + 'selectedModel', to);
    }
  }

  function migrateModelRenames() {
    const api = modelsApi();
    if (!api || typeof api.takeRenames !== 'function') return;
    let renames = [];
    try { renames = api.takeRenames() || []; } catch (e) { return; }
    if (!Array.isArray(renames)) return;
    for (const item of renames) {
      if (item && item.from && item.to) migrateRenamePair(item.from, item.to);
    }
  }

  let modelListInflight = null;
  function refreshModelList() {
    if (modelListInflight) return modelListInflight;
    const p = (async () => {
      // 等原生壳首次启动把内置模型复制到数据目录结束，避免把尚在播种的内置模型判成不存在。
      if (window.__nativeSeedPromise) {
        try { await window.__nativeSeedPromise; } catch { /* 播种失败不影响用户自己上传的模型 */ }
      }
      migrateModelRenames();
      const api = modelsApi();
      if (api && typeof api.list === 'function') {
        try {
          const arr = await api.list();
          modelsList = (Array.isArray(arr) ? arr : [])
            .map((m) => (typeof m === 'string' ? { name: m } : m))
            .filter((m) => m && m.name);
        } catch (err) {
          host.warn('获取模型列表失败：' + ((err && err.message) || err));
        }
      }
      ensureSelectedModel();
      return modelsList;
    })().then(
      (v) => { if (modelListInflight === p) modelListInflight = null; return v; },
      (e) => { if (modelListInflight === p) modelListInflight = null; throw e; }
    );
    modelListInflight = p;
    return p;
  }

  function getSelectedModelInfo() {
    return modelsList.find(m => m && m.name === selectedModel) || null;
  }

  function getModelList() {
    return modelsList.map((m) => (typeof m === 'string' ? m : (m && m.name) || '')).filter(Boolean);
  }

  async function applyRenamedModel(oldName, newName) {
    migrateRenamePair(oldName, newName);
    await refreshModelList();
  }

  // 模型文件 URL 统一由 live2d-models 计算：bundled 模型与原生数据目录的路径规则只有资源包自己知道。
  function modelFileUrl(name, rel) {
    const api = modelsApi();
    if (!api || typeof api.assetUrl !== 'function') return '';
    const entry = modelsList.find((m) => m && m.name === name);
    const bundled = Boolean(entry && entry.bundled);
    return api.assetUrl(name, String(rel || ''), bundled);
  }

  // 水印开关：探测 exp 文件名含"水印/watermark"的表情，由 [操作:隐藏水印/显示水印] 控制；免费模型常用它隐藏内置水印部件。
  async function detectWatermark(info) {
    watermarkExp = null;
    watermarkParamId = null;
    watermarkValue = 1;
    watermarkOn = false;
    if (!info || !Array.isArray(info.exps) || !info.exps.length) return;
    const hit = info.exps.find(f => /水印|watermark|wm开关|water_mark/i.test(f));
    if (!hit) return;
    watermarkExp = hit;
    // 读取表情内容，拿到它设置的参数 Id 与隐藏值（用于直接驱动参数，比 expression 播放更可靠）
    try {
      const expUrl = modelFileUrl(selectedModel, hit);
      const res = await fetch(expUrl);
      const json = await res.json();
      const p = json && Array.isArray(json.Parameters) ? json.Parameters[0] : null;
      if (p && p.Id) {
        watermarkParamId = p.Id;
        if (p.Value != null) watermarkValue = p.Value;
      }
    } catch { /* ignore */ }
    // 恢复上次记忆：该模型之前隐藏过水印（AI 触发后记忆，下次打开自动恢复隐藏）
    if (boolVal(LS.getItem(L2D_PREFIX + 'wm.' + selectedModel), false)) {
      watermarkOn = true;
      if (model) applyWatermark();
    }
  }

  // 按当前 watermarkOn 状态直接驱动参数（setParameterValueById 比 expression 播放更可靠）
  function applyWatermark() {
    if (!model || !watermarkExp) return;
    try {
      const coreModel = model.internalModel?.coreModel;
      if (watermarkParamId && coreModel && typeof coreModel.setParameterValueById === 'function') {
        coreModel.setParameterValueById(watermarkParamId, watermarkOn ? watermarkValue : 0);
        return;
      }
      // 兜底：无参数信息时用表情播放
      if (watermarkOn) {
        void model.expression(modelFileUrl(selectedModel, watermarkExp));
      } else {
        void model.expression();
      }
    } catch (err) {
      console.warn('[Live2D] 水印开关应用失败:', err);
    }
  }

  async function toggleWatermark() {
    if (!model || !watermarkExp) return;
    watermarkOn = !watermarkOn;
    applyWatermark();
    LS.setItem(L2D_PREFIX + 'wm.' + selectedModel, watermarkOn);
  }

  function onWatermarkKeyDown(e) {
    if (!isOpen || !watermarkExp) return;
    if (e.key === '1' || e.key === '0' || e.code === 'Digit1' || e.code === 'Digit0' || e.code === 'Numpad1' || e.code === 'Numpad0') {
      e.preventDefault();
      void toggleWatermark();
    }
  }

  // 模型调整框（通话界面，开关按钮控制）
  let dragState = null; // 当前拖拽：{mode:'move'|'resize', dir, px, py, sx0, sy0, cx0, cy0, dist0}
  let adjustBoxVisible = false;

  function toggleAdjustBox() {
    adjustBoxVisible = !adjustBoxVisible;
    const box = document.getElementById('live2d-resize-box');
    const btn = document.getElementById('live2d-adjust-toggle');
    if (btn) btn.classList.toggle('active', adjustBoxVisible);
    if (box) box.classList.toggle('show', adjustBoxVisible);
    if (adjustBoxVisible) updateResizeBox();
  }

  // canvas 内部分辨率 → CSS 像素的缩放因子：PIXI 世界坐标是内部像素，与 CSS 尺寸不一致时直接用会偏移。
  function canvasPixelScale() {
    const canvas = document.getElementById('live2d-canvas');
    if (canvas && canvas.width > 0 && canvas.clientWidth > 0) {
      return canvas.clientWidth / canvas.width;
    }
    return 1;
  }

  function updateResizeBox() {
    const box = document.getElementById('live2d-resize-box');
    if (!box || !box.classList.contains('show')) return;
    if (!model || !app) return;
    let b;
    try { b = model.getBounds(); } catch { return; }
    if (!isFinite(b.x) || !isFinite(b.y) || !isFinite(b.width) || !isFinite(b.height) || b.width <= 0 || b.height <= 0) return;
    const k = canvasPixelScale();
    box.style.left = (b.x * k) + 'px';
    box.style.top = (b.y * k) + 'px';
    box.style.width = (b.width * k) + 'px';
    box.style.height = (b.height * k) + 'px';
  }

  function resizeCenter() {
    // 模型中心：resizeState 是 canvas 内部像素比例，鼠标事件是 CSS 像素，必须统一否则拖拽会偏。
    const k = canvasPixelScale();
    return { x: resizeState.cx * app.screen.width * k, y: resizeState.cy * app.screen.height * k };
  }

  function startDrag(e, mode, dir) {
    if (!model || !app) return;
    dragState = {
      mode, dir,
      px: e.clientX, py: e.clientY,
      sx0: resizeState.sx, sy0: resizeState.sy,
      cx0: resizeState.cx, cy0: resizeState.cy,
    };
    const c = resizeCenter();
    dragState.dist0 = Math.max(1, Math.hypot(e.clientX - c.x, e.clientY - c.y));
    const box = document.getElementById('live2d-resize-box');
    if (box) box.classList.add('resizing');
    try { (e.target || box).setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function moveDrag(e) {
    if (!dragState || !model || !app) return;
    const st = dragState;
    const c = resizeCenter();
    if (st.mode === 'move') {
      const dx = (e.clientX - st.px) / app.screen.width;
      const dy = (e.clientY - st.py) / app.screen.height;
      resizeState.cx = Math.min(1, Math.max(0, st.cx0 + dx));
      resizeState.cy = Math.min(1, Math.max(0, st.cy0 + dy));
    } else {
      const dir = st.dir;
      const hasX = dir.indexOf('e') >= 0 || dir.indexOf('w') >= 0;
      const hasY = dir.indexOf('n') >= 0 || dir.indexOf('s') >= 0;
      const free = e.shiftKey; // Shift = 自由拉伸（角手柄）
      if (hasX && hasY && !free) {
        // 等比缩放：以拖拽起点到模型中心距离为基准，sx/sy 按同一比例变化
        const k = Math.max(0.01, Math.hypot(e.clientX - c.x, e.clientY - c.y) / st.dist0);
        resizeState.sx = clampScale(st.sx0 * k);
        resizeState.sy = clampScale(st.sy0 * k);
      } else {
        // 单轴拉伸（边手柄）或 Shift 自由拉伸（角手柄）
        if (hasX) {
          const baseX = Math.max(1, Math.abs(st.px - c.x));
          const curX = Math.max(1, Math.abs(e.clientX - c.x));
          resizeState.sx = clampScale(st.sx0 * (curX / baseX));
        }
        if (hasY) {
          const baseY = Math.max(1, Math.abs(st.py - c.y));
          const curY = Math.max(1, Math.abs(e.clientY - c.y));
          resizeState.sy = clampScale(st.sy0 * (curY / baseY));
        }
      }
    }
    applyModelSize();
    updateResizeBox();
  }

  function endDrag() {
    if (!dragState) return;
    dragState = null;
    const box = document.getElementById('live2d-resize-box');
    if (box) box.classList.remove('resizing');
    saveResizeState();
  }

  // ensureEngine() 内部已按依赖顺序注入 Cubism Core / PIXI / display 并去重并发调用，等它完成再核对导出即可。
  async function waitForLive2D() {
    const api = modelsApi();
    if (!api || typeof api.ensureEngine !== 'function') {
      throw new Error('「Live2D 引擎与模型」未就绪');
    }
    const ok = await api.ensureEngine();
    if (ok === false || !(window.PIXI && window.PIXI.live2d && window.PIXI.live2d.Live2DModel)) {
      throw new Error('Live2D 引擎不可用（PIXI.live2d 未就绪）');
    }
    return true;
  }

  let openSeq = 0;

  async function open() {
    if (isOpen) return;
    const seq = ++openSeq;
    // 立绘模式不需要引擎：先判断模式再等引擎，没装引擎插件也能直接看立绘与对话框。
    const needEngine = sceneMode !== 'portrait';
    if (needEngine) {
      try {
        await waitForLive2D();
      } catch (err) {
        if (seq !== openSeq) return;
        // 引擎起不来不该让整个舞台打不开：说清楚，并降级到立绘模式（用户至少还能看到角色与对话框）。
        console.error('[Live2D] PIXI.live2d 不可用:', window.PIXI ? Object.keys(window.PIXI) : 'PIXI 未加载');
        host.warn('Live2D 引擎未能加载，本次改用图片立绘：' + (err && err.message ? err.message : err));
        sceneMode = 'portrait';
        LS.setItem(SCENE_MODE_KEY, 'portrait');
      }
    }
    if (seq !== openSeq) return;
    isOpen = true;
    if (!container) buildUI();
    container = document.getElementById('live2d-call-host') || container;
    if (!container) { isOpen = false; return; }
    container.classList.add('open');
    // 只在舞台打开期间监听宿主语音状态事件，关闭与停用时都会摘掉。
    if (typeof window.removeEventListener === 'function') window.removeEventListener('voice-state', onVoiceStateChange);
    if (typeof window.addEventListener === 'function') window.addEventListener('voice-state', onVoiceStateChange);
    syncMicBtn();
    ensureMouseTracking();   // 每次打开都确保监听器在位（close 会移除）
    syncFollowHint();
    applySceneMode();
    syncBubble(true);
    if (bubblePoll) clearInterval(bubblePoll);
    bubblePoll = setInterval(() => { if (isOpen) syncBubble(false); }, 700);

    applyBackground();
    if (sceneMode === 'portrait') return;

    if (!app) {
      const canvas = document.getElementById('live2d-canvas');
      const wrap = document.getElementById('live2d-canvas-wrap');
      // 尺寸取 stage：立绘模式下画布容器隐藏，拿它当 resizeTo 会量到 0×0，渲染器变成 1×1。
      const sizeTo = document.getElementById('live2d-stage') || wrap;
      app = new window.PIXI.Application({
        view: canvas,
        autoStart: true,
        resizeTo: sizeTo,
        background: 0x0b0e14,
        antialias: true,
      });
    }
    try { app?.ticker?.start?.(); } catch { /* ignore */ }
    applyBackground();
    await refreshModelList();
    if (seq !== openSeq || !isOpen) return;
    if (modelsList.length) await loadModel();
    else {
      const tag = document.getElementById('live2d-name-tag');
      if (tag) tag.textContent = '还没有模型：请到「设置 → 插件 → Live2D 引擎与模型」齿轮里上传模型（点此打开）';
    }
    if (seq !== openSeq || !isOpen) return;
    if (!watermarkKeyHandler && typeof window.addEventListener === 'function') {
      watermarkKeyHandler = onWatermarkKeyDown;
      window.addEventListener('keydown', watermarkKeyHandler);
    }
  }

  // 鼠标跟随开关（默认开启）
  let mouseFollowEnabled = (function () {
    try { return boolVal(LS.getItem(L2D_PREFIX + 'mouseFollow'), true); } catch { return true; }
  })();

  // 鼠标跟随幅度：滑块 10 = 1.0 倍，上限 100 = 10 倍；头部幅度被模型参数量程锁死，×1.0 以上靠身体跟随补足（见 bodyK）。
  const MOUSE_SCALE_MAX = 100;   // 倍率上限（=10 倍幅度）
  const MOUSE_SCALE_BASE = 10;   // 滑块满格 = 1.0 倍
  const BODY_GAIN_SPAN = 2;      // 倍率从 ×1.0 到 ×3.0 期间，身体跟随从 0 加到满量程
  let mouseFollowScale = (function () {
    try {
      const raw = LS.getItem(L2D_PREFIX + 'mouseFollowScale');
      if (raw === null) return MOUSE_SCALE_BASE; // 未配置时保持 1.0 倍幅度
      const v = Number(raw);
      return Number.isFinite(v) ? Math.max(0, Math.min(MOUSE_SCALE_MAX, Math.round(v))) : MOUSE_SCALE_BASE;
    } catch { return MOUSE_SCALE_BASE; }
  })();

  // 把头部/眼球/身体参数复位到中位（关闭跟随、幅度归零、关闭通话三处共用）
  function resetFollowParams() {
    const cm = model?.internalModel?.coreModel;
    if (!cm || typeof cm.setParameterValueById !== 'function') return;
    for (const slot of ['headX', 'headY', 'eyeBallX', 'eyeBallY', 'bodyX', 'bodyY']) {
      for (const pid of resolveParamIds(slot)) {
        try { cm.setParameterValueById(pid, 0); } catch { /* ignore */ }
      }
    }
  }

  // 读参数量程上限（绝对值）：驱动幅度不能超过它，否则 Cubism 静默截断，用户以为调了没反应。
  // 带缓存：mouseTrackTick 每 33ms 调一次，而 getParameterIndex 是线性查找。
  function paramAbsMax(cm, pid) {
    if (paramAbsMaxCache.has(pid)) return paramAbsMaxCache.get(pid);
    let v = 0;
    try {
      const idx = cm.getParameterIndex(pid);
      if (idx >= 0) v = Math.max(Math.abs(cm.getParameterMinimumValue(idx)), Math.abs(cm.getParameterMaximumValue(idx)));
    } catch { /* ignore */ }
    paramAbsMaxCache.set(pid, v);
    return v;
  }

  // 该模型上"头部还能不能再放大"：基础值 20 相对量程上限还剩多少余量。
  // 两个内置模型的转头参数都是 ±30 → ×1.0 就用掉 2/3，×1.5 之后到顶。
  function headSaturateK(cm) {
    let maxAbs = 0;
    for (const pid of resolveParamIds('headX')) maxAbs = Math.max(maxAbs, paramAbsMax(cm, pid));
    if (!maxAbs) return Infinity;      // 读不到量程就不限制（Cubism 自己会截断）
    return maxAbs / 20;                // ×N 的 N
  }

  function setMouseFollowScale(level) {
    const n = Number(level);
    mouseFollowScale = Number.isFinite(n)
      ? Math.max(0, Math.min(MOUSE_SCALE_MAX, Math.round(n)))
      : MOUSE_SCALE_BASE;
    LS.setItem(L2D_PREFIX + 'mouseFollowScale', mouseFollowScale);
    // 幅度调到 0 等于"不跟随"，模型应立即回正，而不是停在上一帧歪着的角度
    if (mouseFollowScale === 0) {
      mouseTarget = { x: 0, y: 0 };
      mouseCurrent = { x: 0, y: 0 };
      resetFollowParams();
    } else {
      // 立刻按新倍率重算一帧：mouseTrackTick 稳定后会 clearInterval，只改倍率时没人重算。
      applyFollowDrive();
    }
    return mouseFollowScale;
  }

  function setMouseFollow(on) {
    mouseFollowEnabled = Boolean(on);
    LS.setItem(L2D_PREFIX + 'mouseFollow', mouseFollowEnabled);
    if (!mouseFollowEnabled) {
      // 关闭时把目标与当前值都归零，并把模型的角度参数复位，避免停在歪着的位置
      mouseTarget = { x: 0, y: 0 };
      mouseCurrent = { x: 0, y: 0 };
      resetFollowParams();
    }
    syncFollowHint();
  }

  // 通话界面上提示"鼠标跟随已关闭"（关闭时模型不动，容易被误认为模型不支持跟随）
  function syncFollowHint() {
    const hint = document.getElementById('live2d-follow-hint');
    if (!hint) return;
    hint.classList.toggle('on', isOpen && !mouseFollowEnabled);
  }

  // 挂载鼠标追踪监听器（幂等）：必须每次 open() 调用，close() 会移除而 buildUI() 只执行一次。
  function ensureMouseTracking() {
    if (mouseMoveHandler) return;
    const stageEl = document.getElementById('live2d-stage');
    if (!stageEl) return;
    mouseMoveHandler = (e) => {
      if (!mouseFollowEnabled) return; // 设置里关掉了鼠标跟随
      if (dragState) return;           // 正在拖拽调整框时不要跟着转头
      const rect = stageEl.getBoundingClientRect();
      const w = rect.width || window.innerWidth || 1;
      const h = rect.height || window.innerHeight || 1;
      if (!w || !h) return;
      const nx = (e.clientX - rect.left) / w;
      const ny = (e.clientY - rect.top) / h;
      mouseTarget.x = Math.max(-1, Math.min(1, (nx - 0.5) * 2));
      mouseTarget.y = Math.max(-1, Math.min(1, (0.5 - ny) * 2));
      if (!mouseTrackRaf) mouseTrackRaf = setInterval(mouseTrackTick, 33);
    };
    // 监听整个通话层（不是只有画布）：鼠标移到顶栏/底栏附近时也能继续跟随
    stageEl.addEventListener('pointermove', mouseMoveHandler);
  }

  // 按当前倍率把 mouseCurrent 写进模型参数：mouseTrackTick 稳定后会停表，只改倍率时没人重算。
  function applyFollowDrive() {
    const coreModel = model?.internalModel?.coreModel;
    if (!coreModel || typeof coreModel.setParameterValueById !== 'function') return;
    // 幅度倍率：1 = 原始幅度（×1.0）。模型对参数的敏感度天生不同，靠这个系数拉平。
    const k = mouseFollowScale / MOUSE_SCALE_BASE;
    const x = mouseCurrent.x * k;
    const y = mouseCurrent.y * k;
    // 转头：驱动所有真实存在的角度参数（作者可能绑在 X1/Y1 上，只写标准名会没反应），数值由 Cubism 按量程截断。
    for (const pid of resolveParamIds('headX')) coreModel.setParameterValueById(pid, x * 20);
    for (const pid of resolveParamIds('headY')) coreModel.setParameterValueById(pid, y * 16);
    // 眼球量程只有 ±1：基准取 0.8 避免一动就贴边，倍率按平方根缓动让低倍率也灵敏。
    const eyeK = Math.sqrt(Math.max(k, 0));
    for (const pid of resolveParamIds('eyeBallX')) coreModel.setParameterValueById(pid, x * 0.8 * eyeK);
    for (const pid of resolveParamIds('eyeBallY')) coreModel.setParameterValueById(pid, y * 0.8 * eyeK);
    // 身体跟随：×1.0 时为 0，×3.0 到达身体参数的量程上限；头部到顶后由它继续补足幅度。
    const bodyK = Math.max(0, Math.min(1, (k - 1) / BODY_GAIN_SPAN));
    for (const pid of resolveParamIds('bodyX')) {
      const maxAbs = paramAbsMax(coreModel, pid) || 10;
      coreModel.setParameterValueById(pid, mouseCurrent.x * maxAbs * bodyK);
    }
    for (const pid of resolveParamIds('bodyY')) {
      const maxAbs = paramAbsMax(coreModel, pid) || 10;
      coreModel.setParameterValueById(pid, mouseCurrent.y * maxAbs * bodyK);
    }
  }

  // 鼠标追踪：平滑插值并驱动头部/眼球/身体参数（setInterval 驱动，兼容各种环境）
  function mouseTrackTick() {
    mouseCurrent.x += (mouseTarget.x - mouseCurrent.x) * 0.14;
    mouseCurrent.y += (mouseTarget.y - mouseCurrent.y) * 0.14;
    applyFollowDrive();
    const settled = Math.abs(mouseTarget.x - mouseCurrent.x) < 0.002 && Math.abs(mouseTarget.y - mouseCurrent.y) < 0.002;
    if (settled && mouseTrackRaf) { clearInterval(mouseTrackRaf); mouseTrackRaf = null; }
  }

  function close() {
    isOpen = false;
    openSeq++;
    speaking = false;
    if (bubblePoll) { clearInterval(bubblePoll); bubblePoll = null; }
    if (bubbleTyping) { clearInterval(bubbleTyping.timer); bubbleTyping = null; }
    if (renderRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(renderRafId);
    renderRafId = null;
    rafRunning = false;
    if (typeof window.removeEventListener === 'function') window.removeEventListener('voice-state', onVoiceStateChange);
    // 退出舞台时把还没念完的语音停掉 —— 否则界面关了声音还在响
    try { if (typeof host.stopSpeech === 'function') host.stopSpeech(); } catch (e) { /* 忽略 */ }
    // 正在录音的话也停掉：界面都没了，麦克风不该还开着
    try {
      if (typeof host.dictationState === 'function') {
        const st = String(host.dictationState() || 'idle');
        if (st === 'listening' || st === 'paused') host.dictate('stop');
      }
    } catch (e) { /* 忽略 */ }
    speakStartedAt = 0;
    mouthEnergy = 1;
    voiceEnergy = null; // 必须复位：否则下次通话会沿用上一轮残留的真实音量，嘴型一开始就是张着的
    currentExpParams = [];
    if (container) container.classList.remove('open');
    adjustBoxVisible = false;
    dragState = null;
    const box = document.getElementById('live2d-resize-box');
    if (box) box.classList.remove('show', 'resizing');
    const btn = document.getElementById('live2d-adjust-toggle');
    if (btn) btn.classList.remove('active');
    if (watermarkKeyHandler) {
      if (typeof window.removeEventListener === 'function') window.removeEventListener('keydown', watermarkKeyHandler);
      watermarkKeyHandler = null;
    }
    if (mouseMoveHandler) {
      const stageEl = document.getElementById('live2d-stage');
      stageEl?.removeEventListener('pointermove', mouseMoveHandler);
      mouseMoveHandler = null;
    }
    syncFollowHint();
    if (mouseTrackRaf) { clearInterval(mouseTrackRaf); mouseTrackRaf = null; }
    // 停掉 PIXI 的 ticker：隐藏时没必要继续每帧渲染，open() 会重新 start
    try { app?.ticker?.stop?.(); } catch { /* ignore */ }
    mouseTarget = { x: 0, y: 0 };
    mouseCurrent = { x: 0, y: 0 };
    if (model) {
      // 复位同样按"该模型真实存在的角度参数"来，避免残留把头转着
      try { resetFollowParams(); } catch { /* ignore */ }
      try { model.internalModel?.coreModel?.setParameterValueById?.('ParamMouthOpenY', 0); } catch { /* ignore */ }
    }
  }

  // 并发保护：切换/删除/open() 可能同时触发加载，无守卫时后完成的会覆盖 model，被覆盖的实例已 addChild 却没人 destroy，双模型叠加 + 显存泄漏。
  let modelLoadSeq = 0;

  async function loadModel() {
    if (!app || !selectedModel) return;
    const seq = ++modelLoadSeq;
    const tag = document.getElementById('live2d-name-tag');
    const info = getSelectedModelInfo();
    const modelName = selectedModel;
    const stale = () => seq !== modelLoadSeq || !isOpen; // 期间又来了新的加载请求，或舞台已关闭
    modelAssetListKnown = false;              // 换模型期间清单未知，先按未知处理
    try {
      if (!info || !info.modelJson) {
        if (tag) tag.textContent = '未在模型中找到 .model3.json';
        return;
      }
      const modelJsonPath = modelFileUrl(modelName, info.modelJson);
      if (model) { try { app.stage.removeChild(model); model.destroy?.(); } catch { /* ignore */ } model = null; }
      if (PIXI.live2d?.cubism4Ready) await PIXI.live2d.cubism4Ready;
      const created = await PIXI.live2d.Live2DModel.from(modelJsonPath, { autoInteract: false });
      if (stale()) { try { created.destroy?.(); } catch { /* ignore */ } return; }
      model = created;
      // 尽早记录当前模型可用表情/动作（供 AI 决策 + 语义映射兜底），避免后续步骤异常时丢失
      currentModelExps = Array.isArray(info.exps) ? info.exps.slice() : [];
      currentModelMotions = Array.isArray(info.motions) ? info.motions.slice() : [];
      modelAssetListKnown = true; // 清单已拿到：哪怕是空的，也能确定"这个模型没有表情文件"
      // 读取该模型的真实参数表（情绪参数按语义槽解析成真实参数名，换模型必须重算）
      refreshModelParamIds();
      // 尽早探测水印开关并恢复上次状态（不依赖 addChild 等后续步骤）
      await detectWatermark(info);
      if (stale()) return;
      // 确保 renderer 与容器尺寸一致（resizeTo 在首帧才生效）
      const wrap = document.getElementById('live2d-canvas-wrap');
      if (wrap && wrap.clientWidth > 0 && wrap.clientHeight > 0) {
        app.renderer.resize(wrap.clientWidth, wrap.clientHeight);
      }
      model.anchor.set(0.5, 0.5);
      resizeState = loadResizeState();
      if (legacyScaleHint != null || needsInitScale) {
        const u = modelUnitBounds();
        if (u && u.h > 0) {
          const s = clampScale((app.screen.height * (legacyScaleHint != null ? legacyScaleHint : 0.65)) / u.h);
          resizeState.sx = s;
          resizeState.sy = s;
          legacyScaleHint = null;
          needsInitScale = false;
          saveResizeState();
        }
      }
      applyModelSize();
      app.stage.addChild(model);
      if (tag) tag.textContent = modelName;
      updateResizeBox();
      startRenderLoop();
      // 模型加载完成后再同步提示词：currentModelExps / watermarkExp 到这一步才填好，更早会注入"没有可用表情"的指南。
      syncLive2DPromptHint();
      console.log('[Live2D] 模型加载成功:', modelName, modelJsonPath);
    } catch (err) {
      if (stale()) return;
      console.error('[Live2D] 模型加载失败:', err);
      if (tag) tag.textContent = '模型加载失败：' + (err.message || err);
    }
  }

  function applyModelSize() {
    if (!model || !app) return;
    resizeState.sx = clampScale(resizeState.sx);
    resizeState.sy = clampScale(resizeState.sy);
    model.scale.set(resizeState.sx, resizeState.sy);
    model.position.set(resizeState.cx * app.screen.width, resizeState.cy * app.screen.height);
  }

  // 背景值会写进 CSS background，来源包括 AI 的 [背景:xxx]：不校验可借 url() 外联（隐私泄漏/追踪信标），
  // 或用 ; } 闭合声明注入样式。只放行 data: 图片、本服务相对路径、渐变、纯色。
  function sanitizeBackground(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    // data: 图片要先判：;base64 自带分号，白名单字符集限定 base64 字母表，本身不含可注入字符。
    if (/^url\(\s*["']?data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+["']?\s*\)$/i.test(s)) return s;
    if (/[;{}]|expression\s*\(|javascript:|@import|<\/|\\/i.test(s)) return '';
    if (/^url\(\s*["']?\/?[\w./\-%\u4e00-\u9fa5]+["']?\s*\)$/i.test(s)) return s;
    if (/^linear-gradient\([^();{}]*\)$/i.test(s)) return s;
    if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
    if (/^rgba?\([\d\s.,%]+\)$/i.test(s)) return s;
    console.warn('[Live2D] 已忽略不受支持的背景值:', s.slice(0, 120));
    return '';
  }

  let bgStyle = (function () {
    try { return sanitizeBackground(LS.getItem(L2D_PREFIX + 'bg') || ''); } catch { return ''; }
  })();

  function applyBackground() {
    const stage = document.getElementById('live2d-stage');
    if (!stage) return;
    if (bgStyle.startsWith('url(') || bgStyle.startsWith('data:') || bgStyle.startsWith('linear-gradient') || bgStyle.startsWith('#') || bgStyle.startsWith('rgb')) {
      // 图片或渐变/纯色背景：画布透明，背景由 CSS 显示
      stage.style.background = bgStyle;
      stage.style.backgroundSize = 'cover';
      stage.style.backgroundPosition = 'center';
      if (app) app.renderer.background = 0x000000, app.renderer.backgroundAlpha = 0;
    } else {
      stage.style.background = 'linear-gradient(135deg,#0f2027,#203a43,#2c5364)';
      stage.style.backgroundSize = '';
      if (app) app.renderer.background = 0x0b0e14, app.renderer.backgroundAlpha = 1;
    }
  }

  function startRenderLoop() {
    if (rafRunning || !model || !isOpen) return;
    rafRunning = true;
    const tick = () => {
      if (!isOpen || !model) { rafRunning = false; renderRafId = null; return; }
      // 保持 canvas 内部分辨率与容器 CSS 尺寸一致（避免拉伸）；量 stage 而非 canvas-wrap，立绘模式下后者是 0×0。
      const wrap = document.getElementById('live2d-stage') || document.getElementById('live2d-canvas-wrap');
      if (wrap && wrap.clientWidth > 0 && wrap.clientHeight > 0 &&
          (wrap.clientWidth !== app.screen.width || wrap.clientHeight !== app.screen.height)) {
        app.renderer.resize(wrap.clientWidth, wrap.clientHeight);
        applyModelSize();
      }
      // 不调 app.ticker.update()：autoStart 下的 ticker 已含 renderer.render，手动 update 会每帧重复渲染整棵场景。
      if (speaking) updateMouth();
      if (!dragState) updateResizeBox();
      renderRafId = requestAnimationFrame(tick);
    };
    renderRafId = requestAnimationFrame(tick);
  }

  function updateMouth() {
    let wave;
    if (voiceEnergy != null) {
      // 真实语音音量驱动（VAD）：音量 + 微抖动模拟自然说话节奏
      wave = (0.12 + 0.88 * voiceEnergy) * mouthEnergy + 0.06 * Math.sin(performance.now() / 45);
    } else {
      // 无真实音量时用正弦波模拟
      wave = (0.35 + 0.65 * Math.abs(Math.sin(performance.now() / 120))) * mouthEnergy;
    }
    const value = Math.min(1, Math.max(0.08, wave));
    try {
      model.internalModel?.coreModel?.setParameterValueById?.('ParamMouthOpenY', value);
    } catch { /* ignore */ }
  }

  function startMouth() {
    speaking = true;
  }

  function stopMouth() {
    speaking = false;
    mouthEnergy = 1;
    voiceEnergy = null;
    if (model) {
      try { model.internalModel?.coreModel?.setParameterValueById?.('ParamMouthOpenY', 0); } catch { /* ignore */ }
    }
  }

  // pixi-live2d-display 的 model.expression() 在本库版本下参数不生效，故直接读 exp3.json 的 Parameters 驱动 coreModel。

  // 表情/动作同义词组：AI 输出的情绪词与模型实际文件名是近义词时也能匹配（跨模型自适应）
  const EXP_SYNONYM_GROUPS = [
    ['开心', '高兴', '喜悦', '快乐', '微笑', '笑', 'happy', 'smile', 'laugh'],
    ['难过', '伤心', '悲伤', '沮丧', '哭', 'sad', 'cry'],
    ['生气', '愤怒', '怒', '恼火', 'angry'],
    ['害羞', '脸红', '羞涩', 'blush', 'shy'],
    ['惊讶', '震惊', '吃惊', '吓', 'surprised', 'dizzy'],
    ['思考', '思索', '想', 'think'],
    ['平静', '常规', '默认', '普通', 'calm', 'normal', 'idle'],
    ['晕', '眩晕', 'dizzy'],
    ['委屈', '泪', 'cry'],
    ['挥手', '招', 'wave'],
    ['鞠躬', 'bow'],
  ];

  // 表情/动作名会拼进 URL：encodeURIComponent 不编码 '.'，`[表情:../../x]` 必须在这里挡掉（Android 走本地文件系统，没有 Web 端的隐藏文件规则兜底）。
  function sanitizeAssetName(name) {
    const s = String(name || '').trim();
    if (!s) return '';
    if (s.includes('/') || s.includes('\\') || s.includes('..') || s.startsWith('.')) return '';
    return s;
  }

  // 在 exps/motions 里模糊匹配（子串 → 同义词组），要求长度 >= 2 以免单字符乱命中；比较看文件名、返回完整路径供拼 URL。
  function fuzzyMatchFileName(target, files, ext) {
    const t = String(target || '').trim();
    if (t.length < 2) return null;
    const strip = (f) => f.replace(new RegExp('\\.' + ext + '\\.json$', 'i'), '');
    const baseNameOf = (f) => strip(f).split('/').pop();
    const usable = (base) => base.length >= 2;
    const hit1 = files.find(f => {
      const base = baseNameOf(f);
      return usable(base) && (base.includes(t) || t.includes(base));
    });
    if (hit1) return strip(hit1);
    const group = EXP_SYNONYM_GROUPS.find(g => g.some(w => t.includes(w) || w.includes(t)));
    if (group) {
      const hit2 = files.find(f => {
        const base = baseNameOf(f);
        return usable(base) && group.some(w => base.includes(w) || w.includes(base));
      });
      if (hit2) return strip(hit2);
    }
    return null;
  }

  // 把 AI 给的名称解析成模型实际存在的表情文件名（无扩展名）：语义映射键 → 精确文件名 → 模糊/同义词匹配 → 原样。
  function resolveExpressionFile(name) {
    const raw = sanitizeAssetName(String(name || '').trim().replace(/\.(exp3|motion3)\.json$/i, ''));
    if (!raw) return '';
    const mapped = EXPRESSION_MAP[raw] || raw;
    if (!currentModelExps.length) {
      // 清单已知却为空 → 这个模型没有任何表情文件，别再发注定 404 的请求
      if (modelAssetListKnown) {
        console.warn('[Live2D] 当前模型没有表情文件，表情标签已忽略:', raw);
        return '';
      }
      return mapped; // 清单未知时不作判断
    }
    // 先按整条相对路径比，再按文件名比；返回相对路径（去扩展名）供调用方拼 URL，只返回文件名会让子目录里的文件拼错。
    const byPath = currentModelExps.find(f => f.replace(/\.exp3\.json$/i, '') === mapped);
    if (byPath) return byPath.replace(/\.exp3\.json$/i, '');
    const byBase = currentModelExps.find(f => f.split('/').pop().replace(/\.exp3\.json$/i, '') === mapped);
    if (byBase) return byBase.replace(/\.exp3\.json$/i, '');
    const fuzzy = fuzzyMatchFileName(mapped, currentModelExps, 'exp3');
    if (fuzzy) return fuzzy;
    // 明确匹配不到 → 返回空串让调用方跳过，不要再去 fetch 一个必然 404 的路径
    console.warn('[Live2D] 当前模型没有可用的表情文件:', raw, '（映射为', mapped + '）');
    return '';
  }

  function resolveMotionFile(name) {
    const raw = sanitizeAssetName(String(name || '').trim().replace(/\.(exp3|motion3)\.json$/i, ''));
    if (!raw) return '';
    const mapped = MOTION_MAP[raw] || raw;
    if (!currentModelMotions.length) {
      if (modelAssetListKnown) {
        console.warn('[Live2D] 当前模型没有动作文件，动作标签已忽略:', raw);
        return '';
      }
      return mapped; // 动作列表未知时不作判断
    }
    const byPath = currentModelMotions.find(f => f.replace(/\.motion3\.json$/i, '') === mapped);
    if (byPath) return byPath.replace(/\.motion3\.json$/i, '');
    const byBase = currentModelMotions.find(f => f.split('/').pop().replace(/\.motion3\.json$/i, '') === mapped);
    if (byBase) return byBase.replace(/\.motion3\.json$/i, '');
    const fuzzy = fuzzyMatchFileName(mapped, currentModelMotions, 'motion3');
    if (fuzzy) return fuzzy;
    console.warn('[Live2D] 当前模型没有可用的动作文件:', raw, '（映射为', mapped + '）');
    return '';
  }

  let currentExpParams = []; // 当前表情驱动的参数 [{id, prev}]，切换时先复位避免叠加

  // 复位上一次表情设置的参数（恢复应用前原值）
  function resetExpressionParams(coreModel) {
    if (!coreModel || !currentExpParams.length) return;
    for (const p of currentExpParams) {
      try {
        coreModel.setParameterValueById(p.id, p.prev !== undefined ? p.prev : 0);
      } catch { /* ignore */ }
    }
    currentExpParams = [];
  }

  // 表情切换的并发保护：调用即发即忘且内部含 await，连续两次回复会交错，用自增序号保证只有最后一次生效。
  let expressionSeq = 0;

  async function setExpression(name) {
    const target = model;
    if (!target) return false;
    const seq = ++expressionSeq;
    const modelName = selectedModel;
    const raw = String(name || '').trim().replace(/\.(exp3|motion3)\.json$/i, '');
    // 复位表情：[表情:default] / [表情:常规] / [表情:reset] → 恢复所有参数
    if (/^(default|none|reset|clear|常规|默认|正常)$/i.test(raw)) {
      if (seq !== expressionSeq) return false;
      resetExpressionParams(target.internalModel?.coreModel);
      currentExpression = null;
      console.log('[Live2D] 表情已复位');
      return true;
    }
    const expName = resolveExpressionFile(raw);
    if (!expName) {
      // 没有匹配的表情文件：复位上一个表情的参数，避免"换了情绪但脸还停在上一张"
      if (seq !== expressionSeq) return false;
      resetExpressionParams(target.internalModel?.coreModel);
      currentExpression = null;
      return false;
    }
    try {
      const url = modelFileUrl(modelName, expName + '.exp3.json');
      const res = await fetch(url);
      if (seq !== expressionSeq) return false; // 已有更新的表情请求，丢弃这次结果
      if (res.ok) {
        const json = await res.json();
        if (seq !== expressionSeq) return false;
        const params = json && Array.isArray(json.Parameters) ? json.Parameters : null;
        const coreModel = target.internalModel?.coreModel;
        if (params && params.length && coreModel && typeof coreModel.setParameterValueById === 'function') {
          // 关键：先复位上一个表情的参数，再应用新表情，避免参数叠加导致"切换不成功"
          resetExpressionParams(coreModel);
          const applied = [];
          for (const p of params) {
            const pid = p?.Id;
            if (!pid) continue;
            const value = Number(p.Value ?? 0);
            const blend = String(p.Blend || 'Overwrite');
            const cur = typeof coreModel.getParameterValueById === 'function' ? Number(coreModel.getParameterValueById(pid) || 0) : 0;
            let next;
            if (blend === 'Multiply') next = cur * value;
            else if (blend === 'Add') next = cur + value;
            else next = value;
            coreModel.setParameterValueById(pid, Math.max(-1, Math.min(1, next)));
            applied.push({ id: pid, prev: cur });
          }
          currentExpParams = applied;
          currentExpression = raw;
          console.log('[Live2D] 表情:', expName, '(直接驱动参数)');
          return true;
        }
      }
      // 兜底：无参数信息或 coreModel 不可用时退回库的 expression
      await target.expression(url);
      if (seq !== expressionSeq) return false;
      currentExpression = raw;
      return true;
    } catch (err) {
      console.warn('[Live2D] 表情触发失败:', expName, err);
      return false;
    }
  }

  async function playMotion(name) {
    const target = model;
    if (!target) return;
    const motionName = resolveMotionFile(name);
    if (!motionName) return;
    const modelName = selectedModel;
    try {
      await target.motion(modelFileUrl(modelName, motionName + '.motion3.json'));
      if (model !== target) return; // 期间换了模型，这次动作结果作废
      console.log('[Live2D] 动作:', motionName);
    } catch (err) {
      console.warn('[Live2D] 动作触发失败:', motionName, err);
    }
  }

  function cycleExpression() {
    const keys = Object.keys(EXPRESSION_MAP);
    const idx = keys.indexOf(currentExpression);
    const next = keys[(idx + 1) % keys.length];
    void setExpression(next);
  }

  // 情绪系统：LLM 通过 [情绪:xxx] 或触发词驱动。Cubism 对不存在的参数名不报错（写入可读回但画面不变），
  // 因此一律先取模型真实参数表，按语义槽解析真实参数名，解析不到就跳过并告警，绝不硬写。
  let currentModelParamIds = new Set();
  const resolvedParamListCache = new Map();
  const paramAbsMaxCache = new Map();   // 参数名 → 量程上限（绝对值），换模型时清空

  // 语义槽 → 候选参数名（按优先级）。smile 把 ParamMouthForm 排在眼睛笑意之前：嘴型是"笑"最直接的线索，不少模型只绑了它。
  const PARAM_CANDIDATES = {
    smile: ['ParamSmile', 'ParamMouthForm', 'ParamEyeLSmile', 'ParamEyeRSmile'],
    cheek: ['ParamCheek', 'ParamCheekPuff'],
    browL: ['ParamBrowL', 'ParamBrowLY', 'ParamBrowLForm'],
    browR: ['ParamBrowR', 'ParamBrowRY', 'ParamBrowRForm'],
    eyeL: ['ParamEyeLOpening', 'ParamEyeLOpen'],
    eyeR: ['ParamEyeROpening', 'ParamEyeROpen'],
    mouth: ['ParamMouthOpenY', 'ParamMouthOpen'],
    // 转头：很多模型把标准名留空、真绑定在 X1/Y1 上，故驱动所有存在的候选；不收 X2/Y2，其可能是整体位移/旋转，语义不可靠。
    headX: ['ParamAngleX', 'ParamAngleX1'],
    headY: ['ParamAngleY', 'ParamAngleY1'],
    eyeBallX: ['ParamEyeBallX'],
    eyeBallY: ['ParamEyeBallY'],
    // 身体角度：只在头部到量程上限后介入（转头参数约 ±30，×1.5 即到顶），用来继续放大倍率效果。
    bodyX: ['ParamBodyAngleX', 'ParamBodyAngleX1'],
    bodyY: ['ParamBodyAngleY', 'ParamBodyAngleY1'],
  };
  // 兜底关键字（精确候选名都没命中时，按语义在参数表里模糊找）
  const PARAM_KEYWORDS = {
    smile: /smile/i, cheek: /cheek/i,
    browL: /^parambrowl/i, browR: /^parambrowr/i,
    eyeL: /^parameyel.*open/i, eyeR: /^parameyer.*open/i,
    mouth: /^parammouth.*open/i,
    headX: /^paramanglex/i, headY: /^paramangley/i,
    eyeBallX: /^parameyeballx/i, eyeBallY: /^parameybally/i,
    bodyX: /^parambodyanglex/i, bodyY: /^parambodyangley/i,
  };
  // 需要"驱动所有存在的候选"的槽（模型可能把同一动作拆到多个参数上）
  const MULTI_PARAM_SLOTS = new Set(['headX', 'headY', 'eyeBallX', 'eyeBallY', 'bodyX', 'bodyY']);

  // 读取当前模型真实参数表（换模型后必须重算）
  function refreshModelParamIds() {
    currentModelParamIds = new Set();
    resolvedParamListCache.clear();
    paramAbsMaxCache.clear();   // 换了模型，量程缓存必须作废
    try {
      const core = model?.internalModel?.coreModel;
      if (!core) return;
      if (Array.isArray(core._parameterIds)) {
        for (const id of core._parameterIds) currentModelParamIds.add(String(id));
      } else if (core._parameterIds && core._parameterIds._ptr) {
        // Cubism 的 csmVector 内部是 _ptr 数组
        for (const id of Array.prototype.slice.call(core._parameterIds._ptr)) currentModelParamIds.add(String(id));
      } else if (typeof core.getParameterCount === 'function' && typeof core.getParameterId === 'function') {
        for (let i = 0; i < core.getParameterCount(); i++) {
          const id = core.getParameterId(i);
          if (id) currentModelParamIds.add(String(id));
        }
      }
    } catch { /* ignore */ }
    console.log('[Live2D] 模型参数表:', currentModelParamIds.size, '个');
  }

  // 把语义槽解析成该模型真实存在的参数名列表；解析不到返回 []（调用方跳过，绝不硬写）
  function resolveParamIds(slot) {
    if (resolvedParamListCache.has(slot)) return resolvedParamListCache.get(slot);
    let list = [];
    if (currentModelParamIds.size) {
      const cands = PARAM_CANDIDATES[slot] || [];
      const hit = cands.filter(id => currentModelParamIds.has(id));
      list = MULTI_PARAM_SLOTS.has(slot) ? hit : hit.slice(0, 1);
      if (!list.length) {
        const kw = PARAM_KEYWORDS[slot];
        if (kw) {
          for (const id of currentModelParamIds) { if (kw.test(id)) { list = [id]; break; } }
        }
      }
    }
    resolvedParamListCache.set(slot, list);
    return list;
  }

  // 单值槽：取第一个（表情/情绪参数组用）
  function resolveParamId(slot) { return resolveParamIds(slot)[0] || ''; }

  // FACS 简化：情绪 → 语义参数槽（不写死参数名，由 resolveParamId 落地到真实参数）
  const EMOTION_PARAM_SETS = {
    happy: { smile: 0.9, eyeL: 1.15, eyeR: 1.15, cheek: 0.6 },
    sad: { browL: -0.35, browR: -0.35, eyeL: 0.45, eyeR: 0.45, mouth: 0.2 },
    angry: { browL: -0.9, browR: -0.9, eyeL: 0.75, eyeR: 0.75, mouth: 0.4 },
    shy: { cheek: 0.9, smile: 0.5, eyeL: 0.6, eyeR: 0.6 },
    surprised: { browL: 0.6, browR: 0.6, eyeL: 1.5, eyeR: 1.5, mouth: 0.8 },
    cry: { browL: -0.6, browR: -0.6, eyeL: 0.5, eyeR: 0.5, mouth: 0.3 },
    think: { browL: 0.5, browR: -0.5, eyeL: 0.6, eyeR: 0.6 },
    dizzy: { eyeL: 0.3, eyeR: 0.3, mouth: 0.5 },
    calm: { smile: 0.3 },
  };

  // 把情绪参数组叠加到当前模型（在 exp 表情应用完成后再调用，避免被复位清掉）
  function applyEmotionParams(emotionKey) {
    const set = EMOTION_PARAM_SETS[emotionKey];
    if (!set) return;
    const cm = model?.internalModel?.coreModel;
    if (!cm || typeof cm.setParameterValueById !== 'function') return;
    const applied = [];
    const missing = [];
    for (const [slot, val] of Object.entries(set)) {
      const pid = resolveParamId(slot);
      if (!pid) { missing.push(slot); continue; }
      const prev = typeof cm.getParameterValueById === 'function' ? Number(cm.getParameterValueById(pid) || 0) : 0;
      try { cm.setParameterValueById(pid, Math.max(-1, Math.min(1.5, Number(val)))); } catch { continue; }
      applied.push({ id: pid, prev });
    }
    if (applied.length) currentExpParams.push(...applied);
    if (missing.length) console.warn('[Live2D] 该模型没有这些情绪参数槽，已跳过：', missing.join(', '));
  }

  // 把情绪/表情词解析成内部情绪键（happy/sad/…）；[情绪:] 与立绘 [表情:] 两处共用，免得同义词表写两遍。
  function resolveEmotionKey(name) {
    const input = String(name || '').trim();
    if (!input) return null;
    const lower = input.toLowerCase();
    if (EMOTION_MAP[lower]) return { key: lower, emo: EMOTION_MAP[lower] };
    for (const [k, v] of Object.entries(EMOTION_MAP)) {
      if (k === input || v.exp === input || v.keys.some(w => w === input)) return { key: k, emo: v };
    }
    return null;
  }

  function driveEmotion(name) {
    const hit = resolveEmotionKey(name);
    if (!hit) {
      console.warn('[Live2D] 未知情绪:', name);
      return false;
    }
    mouthEnergy = hit.emo.energy;
    // 立绘模式：情绪直接换立绘图，不碰模型（模型根本没加载）
    if (sceneMode === 'portrait') {
      applyPortraitEmotion(hit.key);
      return true;
    }
    // 参数组按「情绪键」查（happy/sad/…），不能按 exp 文件名键查：surprised 的 exp 是 dizzy、calm 的 exp 是 smile，会错套或查不到。
    void setExpression(hit.emo.exp).then(() => applyEmotionParams(hit.key));
    console.log('[Live2D] 情绪:', name, '→', hit.key, '(exp:', hit.emo.exp + ')', 'energy', hit.emo.energy);
    return true;
  }

  // 自动情绪推断：文本含触发词/emoji 时推断情绪（无显式标签时兜底）
  function inferEmotionFromText(text) {
    if (!text) return null;
    const t = String(text);
    for (const [key, v] of Object.entries(EMOTION_MAP)) {
      for (const w of v.keys) {
        if (t.includes(w)) return key;
      }
    }
    return null;
  }

  // 位置标签：[位置:left|center|right|上|中|下] —— 临时移动，不覆盖用户记忆
  function setModelPositionByTag(v) {
    const val = String(v || '').trim();
    if (val === 'left' || val === '左') resizeState.cx = 0.25;
    else if (val === 'right' || val === '右') resizeState.cx = 0.75;
    else if (val === 'center' || val === '中' || val === '中间') resizeState.cx = 0.5;
    else if (val === 'top' || val === '上') resizeState.cy = 0.25;
    else if (val === 'bottom' || val === '下') resizeState.cy = 0.85;
    else return;
    applyModelSize();
  }

  // 大小标签：[大小:大|小|特大|特小|65%] —— 临时缩放，不覆盖用户记忆
  function setModelSizeByTag(v) {
    const val = String(v || '').trim();
    let factor = null;
    if (val === '特大' || val === 'huge') factor = 1.5;
    else if (val === '大' || val === 'big' || val === 'large') factor = 1.2;
    else if (val === '小' || val === 'small') factor = 0.8;
    else if (val === '特小' || val === 'tiny') factor = 0.6;
    else if (/^\d+(\.\d+)?%$/.test(val)) {
      const u = modelUnitBounds();
      if (u && u.h > 0 && app) {
        const target = clampScale((parseFloat(val) / 100) * app.screen.height / u.h);
        factor = target / resizeState.sx;
      }
    }
    if (factor) {
      resizeState.sx = clampScale(resizeState.sx * factor);
      resizeState.sy = clampScale(resizeState.sy * factor);
      applyModelSize();
    }
  }

  // 背景预设名 → 值（供 [背景:xxx] 标签）：[背景:雪夜] 这类场景名会先经场景背景资源包匹配（见 resolveBackgroundValue）。
  const BG_PRESETS = {
    '深蓝': 'linear-gradient(135deg,#0f2027,#203a43,#2c5364)',
    '蓝紫': 'linear-gradient(135deg,#2b5876,#4e4376)',
    '星空': 'linear-gradient(135deg,#0f0c29,#302b63,#24243e)',
    '紫罗兰': 'linear-gradient(135deg,#8e2de2,#4a00e0)',
    '红蓝': 'linear-gradient(135deg,#fc466b,#3f5efb)',
    '深黑': '#0b0e14',
    '墨蓝': '#1a1a2e',
    '深紫': '#533483',
    '玫红': '#e94560',
    '青绿': '#0e8388',
  };

  // 背景接口每次经 host.require 动态取，不读全局 ElainaSceneBackgrounds：前置插件重载后全局对象可能换实例。
  function sceneBgApi() {
    try {
      const r = typeof host.require === 'function' ? host.require('scene-backgrounds') : null;
      return (r && r.ok && r.api) ? r.api : null;
    } catch (e) { return null; }
  }

  // 把 [背景:xxx] 解析成 CSS：先问场景背景资源包（AI 说"雪夜"期待的是那张图），认不出再落预设色；资源包不在也能用纯色。
  function resolveBackgroundValue(name) {
    const key = String(name || '').trim();
    if (!key) return '';
    const sb = sceneBgApi();
    if (sb && typeof sb.pick === 'function') {
      try {
        const hit = sb.pick(key);
        if (hit && hit.url) return 'url(' + hit.url + ')';
      } catch (e) { /* 资源包出错不该影响换背景 */ }
    }
    return BG_PRESETS[key] || key;
  }

  // 舞台背景可用的名字（提示词与设置页共用）：预设色与场景图（来自 scene-backgrounds）；返回名字而非 CSS。
  function listBackgroundNames() {
    const scenes = [];
    const sb = sceneBgApi();
    if (sb && typeof sb.list === 'function') {
      try {
        for (const s of (sb.list() || [])) {
          const label = s && (s.label || s.file);
          if (label) scenes.push(label);
        }
      } catch (e) { /* 资源包不在就没图可选 */ }
    }
    return { presets: Object.keys(BG_PRESETS), scenes };
  }

  // 水印/静音两个操作只有本插件能执行，在插件启用期间挂进宿主操作分发链，停用时必须退订干净。
  let tagHandlersActive = false;
  let tagHandlerDisposers = [];
  function startTagHandlers() {
    if (tagHandlersActive) return;
    if (!window.ElainaTags || typeof window.ElainaTags.registerOperationHandler !== 'function') {
      console.warn('[Live2D] ElainaTags 不可用，水印/静音操作将无法通过标签触发');
      return;
    }
    const un1 = window.ElainaTags.registerOperationHandler(
      (v) => /隐藏水印|去掉水印|水印隐藏|去水印/.test(v) || /显示水印|恢复水印|水印显示/.test(v),
      (v) => {
        if (/隐藏水印|去掉水印|水印隐藏|去水印/.test(v)) { if (!watermarkOn) void toggleWatermark(); return; }
        if (watermarkOn) void toggleWatermark();
      }
    );
    const un2 = window.ElainaTags.registerOperationHandler(
      (v) => (/静音|静音AI/.test(v) && !/取消|解除/.test(v)) || /取消静音|解除静音|打开声音|恢复声音/.test(v),
      (v) => {
        if (/取消静音|解除静音|打开声音|恢复声音/.test(v)) { if (aiVoiceMuted) toggleMute(); return; }
        if (!aiVoiceMuted) toggleMute();
      }
    );
    tagHandlerDisposers = [un1, un2].filter((f) => typeof f === 'function');
    tagHandlersActive = true;
  }
  function stopTagHandlers() {
    tagHandlersActive = false;
    const list = tagHandlerDisposers;
    tagHandlerDisposers = [];
    for (const fn of list) {
      try { fn(); } catch (e) { /* 忽略 */ }
    }
  }

  // 表现类标签的说明书由本插件经 host.setPromptHint 注入（唯一耦合点；停用插件时自动摘除，见 mods.js 的
  // ensurePromptHintContribution），提示词随模型变化（表情/动作清单、有无水印），模型加载/切换后须重新同步。
  const LIVE2D_PRESENTATION_GUIDE = `# Agent Skill：Live2D 表现与状态控制
你在与用户进行角色扮演互动时，应当根据当前情景和情绪，在回复中自然使用以下标签来驱动角色的 Live2D 表情与动作（这些标签会被系统识别并执行，不会显示给用户，禁止在标签外使用方括号）：

【情绪标签（最常用，请优先使用）】[情绪:开心] / [情绪:难过] / [情绪:生气] / [情绪:害羞] / [情绪:惊讶] / [情绪:委屈] / [情绪:思考] / [情绪:平静] —— 触发对应表情与说话语气。
【表情标签】[表情:happy] / [表情:sad] / [表情:angry] / [表情:blush] / [表情:cry] / [表情:smile] / [表情:think] / [表情:shy] / [表情:dizzy] —— 直接指定表情。
【动作标签】[动作:wave]（挥手）/ [动作:bow]（鞠躬）。
【状态标签】[位置:left|center|right|上|下] —— 移动角色位置；[大小:大|小|特大|特小|65%] —— 调整角色大小。
【背景标签】[背景:深蓝|蓝紫|星空|紫罗兰|红蓝|深黑|墨蓝|深紫|玫红|青绿] —— 切换舞台背景。
【静音与水印】[操作:静音] / [操作:取消静音] / [操作:隐藏水印] / [操作:显示水印]

【使用要求】情绪标签是角色扮演表达的核心部分：每条回复都应根据内容带 1 个情绪或表情标签（内容完全中性时除外）；当情绪发生变化时（如从开心转为难过、从平静转为惊讶），务必切换到对应的情绪/表情标签，让角色的表情跟随情景变化；标签放在回复开头或情绪表达处，一条回复最多 2 个。`;

  // 把清单里的相对路径剥成 AI 认识的名字（同名去重）；提示词注入与对外查询共用同一份逻辑，避免走样。
  function l2dExpressionNames(list, ext) {
    const out = [];
    for (const f of list) {
      const base = String(f).split('/').pop().replace(new RegExp('\\.' + ext + '\\.json$', 'i'), '');
      if (base && !out.includes(base)) out.push(base);
    }
    return out;
  }

  /** 当前模型的可用表现名字清单（表情 / 动作） */
  function l2dModelCapNames() {
    return {
      exps: l2dExpressionNames(currentModelExps, 'exp3'),
      motions: l2dExpressionNames(currentModelMotions, 'motion3'),
    };
  }

  // 组装并同步本插件要注入的 system 提示词：静态表现指南 + 当前模型真实可用的表情/动作文件名
  // + 仅当带水印开关时追加水印提示。必须在模型加载完成后调用，否则注入的是"没有可用表情"的指南。
  let sessionL2dHintProvider = null;
  function syncLive2DPromptHint() {
    try {
      const parts = [LIVE2D_PRESENTATION_GUIDE];
      const caps = l2dModelCapNames();
      if (caps.exps.length || caps.motions.length) {
        const lines = [];
        if (caps.exps.length) lines.push('可用表情（文件名）：' + caps.exps.join('、'));
        if (caps.motions.length) lines.push('可用动作（文件名）：' + caps.motions.join('、'));
        parts.push(`# 当前 Live2D 模型的可用表现（随模型变化，请根据情景从中选择最合适的）
${lines.join('\n')}
用法：用 [表情:文件名] 或 [动作:文件名] 标签直接选用上面的文件名（例如 [表情:${caps.exps[0] || '常规'}]）。每条回复带 1 个表情标签表达当前情绪；情绪变化时切换表情（系统会自动复位上一个表情，直接给新文件名即可）。若上面列表为空或都不合适，可用 [情绪:开心|难过|生气|害羞|惊讶|委屈|思考|平静] 由系统自动匹配。`);
      }
      if (watermarkExp) {
        parts.push('当前 Live2D 模型带有作者水印（模型内置水印开关）。请在开场白或合适的时机用 [操作:隐藏水印] 隐藏水印（标签不会显示给用户）；若用户明确要求查看原始水印，再用 [操作:显示水印]。');
      }
      // 背景：把"能说什么"直接列出来（两类名字），AI 才不会编不存在的场景。
      const bgs = listBackgroundNames();
      parts.push('# 舞台背景（[背景:名字]，立绘与模型两种呈现都生效）\n'
        + '预设色：' + bgs.presets.join('、') + '\n'
        + (bgs.scenes.length ? '场景图：' + bgs.scenes.join('、') + '\n' : '场景图：当前没有安装「场景背景图」\n')
        + '用法：在回复里写 [背景:深蓝] 或 [背景:雪夜]；只换背景时也放在回复末尾，标签不会显示给用户。');
      // 当前呈现方式：告诉 AI 哪些标签在这种情况下有效，避免在立绘模式下写动作/位置。
      parts.push(sceneMode === 'portrait'
        ? '# 当前呈现：图片立绘\n[情绪:…] 与 [表情:…] 都会切换立绘；[动作:] / [位置:] / [大小:] 在立绘模式下不适用，不要用。'
        : '# 当前呈现：Live2D 模型\n[情绪:] / [表情:] / [动作:] / [位置:] / [大小:] 都可用。');
      // 由 galgame 的 syncSceneHint 统一注入：同一插件两次 setPromptHint 是覆盖不是拼接，这里只交出材料。
      sessionL2dHintProvider = () => parts.join('\n\n');
      // 表现材料变了要通知 index.js 重新合成并注入宿主提示词（只写变量宿主不会自动重取）。
      if (typeof GalgameBridge.refreshPromptHint === 'function') {
        try { GalgameBridge.refreshPromptHint(); } catch (e) { /* 忽略 */ }
      }
    } catch (e) {
      // 提示词注入失败不该影响通话本身 —— 顶多 AI 少知道几个标签名
      host.warn('同步表现提示词失败', e);
    }
  }

  // 取同类标签里最后一个：全局正则遍历，不漏处理，也避免同类标签重复触发请求造成并发竞态。
  function lastTagValue(text, name) {
    const re = new RegExp('\\[' + name + '[:：]\\s*([^\\]]+)\\]', 'g');
    let v = null, m;
    while ((m = re.exec(text)) !== null) v = m[1].trim();
    return v;
  }

  // 只驱动表现（表情/动作/情绪/位置/大小/背景）；不碰 [操作:] 标签，剥离与分归宿主 ElainaTags。
  function drivePresentation(text) {
    if (!text) return;
    const t = String(text);

    const expName = lastTagValue(t, '表情');
    if (expName) {
      // 立绘模式没有 exp3 文件：把表情名按同一套同义词表映射成立绘情绪，使 [表情:happy] 与 [情绪:开心] 等价。
      if (sceneMode === 'portrait') {
        const hit = resolveEmotionKey(expName);
        if (hit) applyPortraitEmotion(hit.key);
      } else {
        void setExpression(expName);
      }
    }
    const motionName = lastTagValue(t, '动作');
    if (motionName) void playMotion(motionName);

    // 显式情绪优先；不得提前 return（会跳过 [位置]/[大小]/[背景]），只把"跳过自动推断"交给这个标志。
    const emoName = lastTagValue(t, '情绪');
    const explicitEmotion = emoName ? (driveEmotion(emoName) !== false) : false;

    const pos = lastTagValue(t, '位置');
    if (pos) setModelPositionByTag(pos);
    const size = lastTagValue(t, '大小');
    if (size) setModelSizeByTag(size);
    const bg = lastTagValue(t, '背景');
    if (bg) {
      // 先问场景背景资源包（真图优先），认不出才回落到预设色 —— 见 resolveBackgroundValue
      const value = resolveBackgroundValue(bg);
      if (value) setBackground(value);
    }

    // 没有显式表情、也没有识别成功的显式情绪时，才按触发词自动推断
    if (!expName && !explicitEmotion) {
      const inferred = inferEmotionFromText(t);
      if (inferred) driveEmotion(inferred);
    }
  }

  function playRandomMotion() {
    const keys = Object.keys(MOTION_MAP);
    const next = keys[Math.floor(Math.random() * keys.length)];
    void playMotion(next);
  }

  let aiVoiceMuted = false;
  function toggleMute() {
    aiVoiceMuted = !aiVoiceMuted;
    if (aiVoiceMuted) {
      // 静音 AI 声音：停止嘴动
      stopMouth();
    }
  }

  // 舞台内的对话框（打字机 + 发送）：气泡与剧情界面同一份数据（host.getMessages），两边说的话互相可见。
  let bubbleTyping = null;   // { timer, full }
  let bubbleLastKey = '';
  let bubblePoll = null;
  /** 已经念过的那条消息 id（避免轮询把它重复念一遍） */
  let lastSpokenMessageId = '';
  // 朗读默认开、不可关：是否出声由有没有配 TTS 决定（见 speakBubble 的 configured 判断）。
  const speechEnabled = true;   // 只读；开关与否由"有没有配 TTS"决定
  let speakStartedAt = 0;
  /** 打字机开关（设置页可关；关掉就是整段直接出现） */
  let typewriterOn = (function () {
    try { return boolVal(LS.getItem(L2D_PREFIX + 'typewriter'), true); } catch { return true; }
  })();

  function bubbleEls() {
    const wrap = document.getElementById('live2d-bubble-wrap');
    return {
      text: wrap ? wrap.querySelector('#live2d-gg-text') : null,
      name: wrap ? wrap.querySelector('#live2d-gg-name') : null,
    };
  }

  /** 打字机：长文本只做"逐字出现"的观感，速度固定，不按字数拖时间 */
  function typeBubble(text) {
    const { text: el } = bubbleEls();
    if (!el) return;
    if (bubbleTyping) { clearInterval(bubbleTyping.timer); bubbleTyping = null; }
    const full = String(text || '');
    if (!typewriterOn || !full) { el.textContent = full; el.classList.remove('typing'); return; }
    // 长了就分块出字（每 16ms 一批），否则一段几百字要等十几秒
    const step = Math.max(1, Math.ceil(full.length / 140));
    let shown = 0;
    el.textContent = '';
    el.classList.add('typing');
    bubbleTyping = {
      full,
      get shown() { return shown; },
      timer: setInterval(() => {
        shown = Math.min(full.length, shown + step);
        el.textContent = full.slice(0, shown);
        if (shown >= full.length) {
          clearInterval(bubbleTyping.timer);
          bubbleTyping = null;
          el.classList.remove('typing');
        }
      }, 16),
    };
  }

  // <scene> 是剧情层内部指令：气泡正文与朗读稿都不能让它漏出来（含输出被截断的未闭合尾部）。
  function cleanBubbleText(text) {
    return String(text == null ? '' : text)
      .replace(/<scene>[\s\S]*?<\/scene>/gi, '')
      .replace(/<scene>[\s\S]*$/i, '')
      .trim();
  }

  /** 气泡显示最新一条可见消息（与剧情界面同一筛选规则） */
  function syncBubble(force) {
    const msgs = (host.getMessages() || []).filter((m) => m && m.text && m.role !== 'system' && m.hidden !== true);
    const last = msgs[msgs.length - 1];
    const key = last ? (last.id + ':' + String(last.text).length) : '';
    if (!force && key === bubbleLastKey) return;
    bubbleLastKey = key;
    const { name } = bubbleEls();
    if (!last) return;
    if (name) name.textContent = last.role === 'user' ? '你' : '伊蕾娜';
    typeBubble(cleanBubbleText(last.text));
    // AI 新回复 → 朗读（与主界面同一条 TTS 链路）：不念用户的话，首次打开不重念历史（force 跳过）。
    if (last.role !== 'user' && !force && last.id !== lastSpokenMessageId) {
      speakBubble(last);
    }
  }

  // 朗读走 host.speak 而非自己发 TTS 请求（供应商、鉴权、朗读稿都在宿主设置里）；未配置时静默跳过。
  function speakBubble(msg) {
    if (typeof host.speak !== 'function') return;
    const text = cleanBubbleText(msg && msg.text);
    if (!text) return;
    let configured = false;
    try { configured = typeof host.speechConfigured === 'function' && host.speechConfigured(); } catch (e) { configured = false; }
    if (!configured) return;
    const id = String((msg && msg.id) || '');
    if (!id) return;
    lastSpokenMessageId = id;
    try {
      Promise.resolve(host.speak(text, {
        messageId: id,
        onStart() { speakStartedAt = Date.now(); },
        onEnd() { speakStartedAt = 0; },
      })).catch(() => { /* 念不出来不该在界面上留噪音，文字已经在气泡里 */ });
    } catch (e) { /* 同上 */ }
  }

  function sendBubbleText() {
    const input = document.getElementById('live2d-gg-input');
    if (!input) return false;
    const t = String(input.value || '').trim();
    if (!t) return false;
    input.value = '';
    try {
      host.sendUserMessage(t);
      return true;
    } catch (e) {
      host.error('发送失败', e);
      input.value = t;
      return false;
    }
  }

  // 立绘 / Live2D 双模式：两者共用同一个舞台、气泡与输入行，切换只换呈现物（portrait 用 elaina-avatar）。
  const SCENE_MODE_KEY = L2D_PREFIX + 'sceneMode';
  let sceneMode = 'live2d';
  try {
    const m = LS.getItem(SCENE_MODE_KEY);
    if (m === 'portrait' || m === 'live2d') sceneMode = m;
  } catch { /* ignore */ }

  function avatarApi() {
    try {
      const r = typeof host.require === 'function' ? host.require('elaina-avatar') : null;
      return (r && r.ok && r.api && typeof r.api.src === 'function') ? r.api : null;
    } catch (e) { return null; }
  }

  /** 立绘模式下按情绪换图；立绘包不在就显示说明，而不是留一块空白 */
  function applyPortraitEmotion(emoKey) {
    const img = document.getElementById('ggL2dPortraitImg');
    const empty = document.getElementById('ggL2dPortraitEmpty');
    if (!img) return;
    const api = avatarApi();
    const list = api ? api.EMOTIONS : [];
    const key = list.indexOf(emoKey) >= 0 ? emoKey : 'calm';
    const src = api ? api.src(key) : '';
    if (!src) {
      img.style.display = 'none';
      if (empty) empty.style.display = '';
      return;
    }
    if (empty) empty.style.display = 'none';
    img.style.display = '';
    if (img.getAttribute('src') === src) return;
    img.setAttribute('src', src);
    img.classList.remove('emo-swap');
    void img.offsetWidth;
    img.classList.add('emo-swap');
  }

  /** 把当前立绘 / 模型那套界面切到指定模式（不动存储：设置页改完再调 setSceneMode） */
  function applySceneMode() {
    const hostEl = document.getElementById('live2d-call-host');
    const portrait = document.getElementById('ggL2dPortrait');
    const adjust = document.getElementById('live2d-adjust-toggle');
    const tag = document.getElementById('live2d-name-tag');
    const isPortrait = sceneMode === 'portrait';
    if (hostEl) hostEl.classList.toggle('portrait', isPortrait);
    // 只藏 canvas 本身（立绘层住在 wrap 里，藏容器会把立绘一起藏掉）；规则在 CSS：#live2d-call-host.portrait #live2d-canvas。
    if (portrait) portrait.classList.toggle('on', isPortrait);
    // 「调整」只对 Live2D 有意义（立绘走自适应构图）
    if (adjust) adjust.style.display = isPortrait ? 'none' : '';
    if (tag) tag.textContent = isPortrait ? '图片立绘' : (selectedModel || '情景演绎中');
    if (isPortrait) {
      // 立绘模式下没有 canvas 盖着，背景由 stage 的 CSS 背景承担
      applyBackground();
      applyPortraitEmotion(currentEmotionName());
      try { app?.ticker?.stop?.(); } catch { /* ignore */ }
    } else if (isOpen && app) {
      // 切回模型：如果之前一次都没加载成功（只是被隐藏），这里补一次
      if (!model) void loadModel();
      applyBackground();
      startRenderLoop();
    }
  }

  /** 最近一条 AI 回复里的情绪标签（立绘模式下用来选图） */
  function currentEmotionName() {
    return lastTagValue(String((host.getMessages() || []).slice(-1)[0]?.text || ''), '情绪') || 'calm';
  }

  // 设置页调用；打开中会立刻生效。
  function setSceneMode(mode) {
    const next = mode === 'portrait' ? 'portrait' : 'live2d';
    sceneMode = next;
    try { LS.setItem(SCENE_MODE_KEY, next); } catch { /* ignore */ }
    applySceneMode();
    // 提示词里写了「当前呈现」，切换后要立刻重算，否则 AI 会按上一个模式给动作/位置标签。
    syncLive2DPromptHint();
    return next;
  }

  function getSceneMode() { return sceneMode; }

  function setBackground(v) {
    const safe = sanitizeBackground(v);
    bgStyle = safe;
    LS.setItem(L2D_PREFIX + 'bg', safe);
    applyBackground();
  }

  // 真实语音音量 → 嘴型（VAD 简化）：0~1 音量；传 null/0 恢复正弦波并停嘴
  function setVoiceEnergy(level) {
    if (level == null || Number(level) < 0.015) {
      voiceEnergy = null;
      if (speaking) stopMouth();
      return;
    }
    if (!isOpen) return;
    voiceEnergy = Math.min(1.5, Number(level));
    if (!speaking && !aiVoiceMuted) startMouth();
  }

  const stageApi = {
    open, close,
    setBackground,
    getBackground() { return bgStyle; },

    /** 当前选中的模型名（空串 = 还没选/都不可用） */
    getSelectedModel() { return selectedModel; },
    /** 切换当前模型并持久化：舞台开着立刻重载，没开只记住选择。 */
    setSelectedModel(name) {
      const n = String(name || '').trim();
      if (!n) return false;
      const changed = n !== selectedModel;
      selectedModel = n;
      LS.setItem(L2D_PREFIX + 'selectedModel', n);
      if (changed && isOpen) void loadModel();
      return true;
    },
    /** 异步刷新模型清单并返回最新名字数组；同步名字查询用 getModelList() */
    async refreshModelList() {
      await refreshModelList();
      return getModelList();
    },
    // 供设置页在重命名模型后刷新，并同步按模型名存的设置
    applyRenamedModel,
    toggleMute,
    setExpression,
    playMotion,
    driveEmotion,
    toggleAdjustBox,
    isMouseFollow() { return mouseFollowEnabled; },
    getMouseFollowScaleMax() { return MOUSE_SCALE_MAX; },
    getFollowAmpInfo() {
      const cm = model?.internalModel?.coreModel;
      if (!cm) return { loaded: false };
      const sat = headSaturateK(cm);
      return {
        loaded: true,
        headSaturateAt: Number.isFinite(sat) ? Math.round(sat * 10) / 10 : null,
        bodyParamCount: resolveParamIds('bodyX').length + resolveParamIds('bodyY').length,
      };
    },
    speakStart() { if (aiVoiceMuted) return; startMouth(); },
    speakEnd() { stopMouth(); },
    isVoiceMuted() { return aiVoiceMuted; },
    getAvailableExpressions() { return l2dModelCapNames(); },
    hasWatermark() { return Boolean(watermarkExp); },

    stripTags(text) {
      return window.ElainaTags ? window.ElainaTags.strip(text) : String(text || '');
    },
    drive(text) {
      if (window.ElainaTags) window.ElainaTags.drive(text);
    },
    drivePresentation,
    /** 当前表现指南提示词；由 galgame 的 syncSceneHint 取走拼成一段注入。 */
    promptHintText() {
      return typeof sessionL2dHintProvider === 'function' ? sessionL2dHintProvider() : '';
    },

    isOpen() { return isOpen; },
    getSceneMode,
    setSceneMode,
    listBackgrounds() { return listBackgroundNames(); },
    setBackgroundByName(name) {
      const value = resolveBackgroundValue(name);
      if (!value) return false;
      const safe = sanitizeBackground(value);
      if (!safe) return false;
      setBackground(safe);
      return true;
    },
    listEmotions() { return Object.keys(EMOTION_MAP); },
    setEmotion(name) { return driveEmotion(name); },
    speechConfigured() {
      try { return typeof host.speechConfigured === 'function' && host.speechConfigured(); } catch (e) { return false; }
    },
    speakLatest() {
      const msgs = (host.getMessages() || []).filter((m) => m && m.text && m.role !== 'user' && m.hidden !== true);
      const last = msgs[msgs.length - 1];
      if (!last) return false;
      speakBubble(last);
      return true;
    },
    dictationConfigured() {
      try { return typeof host.dictationConfigured === 'function' && host.dictationConfigured(); } catch (e) { return false; }
    },
    dictate(action) {
      try { return typeof host.dictate === 'function' ? host.dictate(action) : false; } catch (e) { return false; }
    },
    dictationState() {
      try { return typeof host.dictationState === 'function' ? String(host.dictationState()) : 'idle'; } catch (e) { return 'idle'; }
    },
    sendMessage(text) {
      const t = String(text == null ? '' : text).trim();
      if (!t) return false;
      try { host.sendUserMessage(t); return true; } catch (e) { return false; }
    },
    // 纯同步返回当前缓存的模型名清单，不在读取时触发网络请求。
    getModelList,
    getMouseFollow() { return !!mouseFollowEnabled; },
    setMouseFollow,
    getMouseFollowScale() { return mouseFollowScale; },
    setMouseFollowScale,
    resetModelView() {
      LS.removeItem(resizeStorageKey());
      needsInitScale = true;
      if (isOpen && model) void loadModel();
      return true;
    },
    getTypewriter() { return typewriterOn; },
    setTypewriter(on) {
      typewriterOn = !!on;
      LS.setItem(L2D_PREFIX + 'typewriter', typewriterOn);
    },
    setVoiceEnergy,
  };
  GalgameBridge.stage = stageApi;

  // 服务只注册一次：宿主在服务表按 modId 存取，停用且非 ready 时 findService 自动返回 null。
  host.service('live2d', stageApi);

  // 语音音量走 host.on：订阅由 mod 系统登记为贡献，停用自动摘掉、启用自动挂回（只在这里注册一次）。
  host.on('voice-energy', (level) => {
    try { setVoiceEnergy(level); } catch (e) { /* 忽略 */ }
  });

  let coreRunning = false;
  function startCore() {
    if (coreRunning) return;
    coreRunning = true;
    startTagHandlers();
    syncLive2DPromptHint();
    void refreshModelList().catch(() => { /* 清单暂不可得时不阻塞插件启用 */ });
  }

  function stopCore() {
    coreRunning = false;
    modelLoadSeq++;
    expressionSeq++;
    stopTagHandlers();
    close();
  }

  syncLive2DPromptHint();

  host.log('已就绪（引擎与模型来自 live2d-models）');
  return { stageApi, start: startCore, stop: stopCore };
}

// 暴露给 register.js（经典脚本共享全局作用域，不 export）
GalgameBridge.initLive2DCore = initLive2DCore;
