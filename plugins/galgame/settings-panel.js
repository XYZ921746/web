// 情景演绎设置面板（角色呈现 / Live2D / 背景 / 对话框）。包成 init(host, root)：面板 HTML 被点开时才插入 DOM，
// 顶层执行会拿到 null。舞台操作走 GalgameBridge.stage 局部引用，偏好直接以原生布尔/数字写进 host.storage。
function initLive2DSettingsPanel(host, root) {
    'use strict';

    const scope = root || document;
    const P = 'galgame.live2d.';
    const LS = {
        getItem(k) { try { return host.storage.get(k, null); } catch (e) { return null; } },
        setItem(k, v) { try { host.storage.set(k, v); return true; } catch (e) { return false; } },
        removeItem(k) { try { host.storage.remove(k); } catch (e) { /* 忽略 */ } },
    };
    const get = (k, d) => {
        const v = LS.getItem(P + k);
        return v === null || v === undefined ? d : v;
    };
    const set = (k, v) => LS.setItem(P + k, v);
    const boolVal = (v, dflt) => {
        if (v === true || v === '1' || v === 1) return true;
        if (v === false || v === '0' || v === 0) return false;
        return dflt;
    };
    const call = () => (typeof GalgameBridge !== 'undefined' && GalgameBridge.stage) ? GalgameBridge.stage : null;
    const q = (sel) => (scope && typeof scope.querySelector === 'function') ? scope.querySelector(sel) : null;
    const qAll = (sel) => (scope && typeof scope.querySelectorAll === 'function')
        ? Array.prototype.slice.call(scope.querySelectorAll(sel)) : [];
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    const MODE_HINT = {
        live2d: '当前用 Live2D 模型。切到「图片立绘」后不会加载引擎，低配设备更省电。',
        portrait: '当前用图片立绘：按 AI 回复里的情绪标签换图，不依赖 Live2D 模型文件。',
    };

    function markMode(mode) {
        qAll('[data-scene-mode]').forEach((btn) => {
            const on = btn.getAttribute('data-scene-mode') === mode;
            btn.classList.toggle('is-on', on);
            btn.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        const hint = q('#gsModeHint');
        if (hint) hint.textContent = MODE_HINT[mode] || '';
        const live2dSec = q('#gsSecLive2D');
        if (live2dSec) live2dSec.classList.toggle('is-dim', mode !== 'live2d');
    }

    qAll('[data-scene-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const mode = btn.getAttribute('data-scene-mode');
            const api = call();
            if (api && typeof api.setSceneMode === 'function') api.setSceneMode(mode);
            else set('sceneMode', mode);
            markMode(mode);
        });
    });

    function renderModels() {
        const box = q('#gsModelList');
        if (!box || box.isConnected === false) return;
        const empty = q('#gsModelEmpty');
        const api = call();
        const list = (api && typeof api.getModelList === 'function') ? (api.getModelList() || []) : [];
        const current = (api && typeof api.getSelectedModel === 'function') ? api.getSelectedModel() : '';
        if (empty) empty.classList.toggle('hidden', list.length > 0);
        box.innerHTML = list.map((m) => {
            const name = typeof m === 'string' ? m : (m && m.name) || '';
            const on = name === current;
            return '<button type="button" class="gs-model' + (on ? ' is-on' : '') + '" data-model="' + esc(name) + '">'
                + '<span class="gs-model-name">' + esc(name) + '</span>'
                + (on ? '<span class="gs-model-badge">使用中</span>' : '')
                + '</button>';
        }).join('');
        if (typeof box.querySelectorAll !== 'function') return;
        box.querySelectorAll('[data-model]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const name = btn.getAttribute('data-model');
                const a = call();
                if (a && typeof a.setSelectedModel === 'function') a.setSelectedModel(name);
                else set('selectedModel', name);
                renderModels();
            });
        });
    }

    // 并发共用一个请求：首开面板时 render 与 onOpen 紧邻触发，不会重复拉两次清单。
    let modelsInflight = null;
    function refreshModelsAsync() {
        const a = call();
        if (!a || typeof a.refreshModelList !== 'function') return Promise.resolve();
        if (modelsInflight) return modelsInflight;
        const p = Promise.resolve()
            .then(() => a.refreshModelList())
            .then(
                () => { if (modelsInflight === p) modelsInflight = null; renderModels(); },
                () => { if (modelsInflight === p) modelsInflight = null; renderModels(); }
            );
        modelsInflight = p;
        return p;
    }

    function openModelsSettings() {
        try {
            if (typeof host.hasSettings === 'function' && typeof host.openSettings === 'function'
                && host.hasSettings('live2d-models')) {
                if (host.openSettings('live2d-models') !== false) return;
            }
        } catch (e) { /* 走下方引导提示 */ }
        host.alert('暂时打不开「Live2D 引擎与模型」的设置。\n\n'
            + '请到「设置 → 插件」确认「Live2D 引擎与模型」已启用，然后点它卡片上的齿轮，在弹出的窗口里上传或管理模型。', '管理模型');
    }

    const manage = q('#gsManageModels');
    if (manage) manage.addEventListener('click', openModelsSettings);
    const emptyManage = q('#gsEmptyManageModels');
    if (emptyManage) emptyManage.addEventListener('click', openModelsSettings);

    const follow = q('#gsMouseFollow');
    if (follow) follow.addEventListener('change', () => {
        const a = call();
        if (a && typeof a.setMouseFollow === 'function') a.setMouseFollow(follow.checked);
        else set('mouseFollow', !!follow.checked);
    });
    const scale = q('#gsMouseScale');
    const scaleVal = q('#gsMouseScaleVal');
    const scaleText = (v) => '×' + (Number(v) / 10).toFixed(1);
    if (scale) scale.addEventListener('input', () => {
        if (scaleVal) scaleVal.textContent = scaleText(scale.value);
        const a = call();
        if (a && typeof a.setMouseFollowScale === 'function') a.setMouseFollowScale(Number(scale.value));
        else set('mouseFollowScale', Number(scale.value));
    });
    const reset = q('#gsResetModel');
    if (reset) reset.addEventListener('click', () => {
        const a = call();
        if (a && typeof a.resetModelView === 'function') { a.resetModelView(); return; }
        LS.removeItem(P + 'resize');
        host.alert('模型的大小与位置会在下次打开情景演绎时重新自适应。', '已重置');
    });

    function syncControls() {
        const a = call();
        const mode = (a && typeof a.getSceneMode === 'function')
            ? a.getSceneMode() : (get('sceneMode', 'live2d') === 'portrait' ? 'portrait' : 'live2d');
        markMode(mode);
        if (follow) {
            follow.checked = (a && typeof a.getMouseFollow === 'function')
                ? !!a.getMouseFollow() : boolVal(get('mouseFollow', true), true);
        }
        if (scale) {
            const cur = (a && typeof a.getMouseFollowScale === 'function')
                ? Number(a.getMouseFollowScale()) : Number(get('mouseFollowScale', 10));
            scale.value = String(Number.isFinite(cur) ? Math.max(0, Math.min(10, Math.round(cur))) : 10);
            if (scaleVal) scaleVal.textContent = scaleText(scale.value);
        }
        const tw = q('#gsTypewriter');
        if (tw) tw.checked = (a && typeof a.getTypewriter === 'function')
            ? !!a.getTypewriter() : boolVal(get('typewriter', true), true);
    }

    // 自定义背景先等比缩放到最长边 ≤ 1920 再存 JPEG：原图 base64 容易顶破 host.storage 的 1MB 上限导致写入被拒。
    function compressBackgroundFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('图片文件读取失败'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => reject(new Error('图片解码失败，格式可能不受支持'));
                img.onload = () => {
                    try {
                        const w0 = Number(img.naturalWidth || img.width) || 0;
                        const h0 = Number(img.naturalHeight || img.height) || 0;
                        if (!w0 || !h0) { reject(new Error('读不到图片尺寸')); return; }
                        const k = Math.min(1, 1920 / Math.max(w0, h0));
                        const w = Math.max(1, Math.round(w0 * k));
                        const h = Math.max(1, Math.round(h0 * k));
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) { reject(new Error('当前环境不支持画布压缩')); return; }
                        ctx.fillStyle = '#0b0e14';
                        ctx.fillRect(0, 0, w, h);
                        ctx.drawImage(img, 0, 0, w, h);
                        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                        if (!dataUrl || dataUrl.indexOf('data:image/jpeg') !== 0) {
                            reject(new Error('图片压缩导出失败'));
                            return;
                        }
                        resolve(dataUrl);
                    } catch (e) { reject(e); }
                };
                img.src = String(reader.result || '');
            };
            reader.readAsDataURL(file);
        });
    }

    const bgInput = q('#gsBgImage');
    const bgClear = q('#gsBgClear');
    if (bgInput) {
        bgInput.addEventListener('change', () => {
            const file = bgInput.files && bgInput.files[0];
            if (!file) return;
            if (!/^image\//.test(file.type)) {
                host.alert('请选择图片文件。', '背景');
                try { bgInput.value = ''; } catch (e) { /* 忽略 */ }
                return;
            }
            compressBackgroundFile(file).then((dataUrl) => {
                const b64 = dataUrl.split(',')[1] || '';
                if (b64.length > 900 * 1024) {
                    host.alert('这张背景图压缩后仍超过约 900 KB，存入插件存储可能被拒绝。\n\n请换一张尺寸或体积更小的图片。', '背景图过大');
                    return;
                }
                const value = 'url("' + dataUrl + '")';
                if (!LS.setItem(P + 'bg', value)) {
                    host.alert('背景图没能保存到插件存储（存储空间不足或被拒绝写入）。\n\n可以先点「清除」释放旧背景，或换一张更小的图片。', '背景保存失败');
                    return;
                }
                const a = call();
                if (a && typeof a.setBackground === 'function') a.setBackground(value);
            }).catch((err) => {
                host.alert('背景图片处理失败：' + ((err && err.message) || err) + '\n\n请换一张常见格式的图片重试。', '背景');
            }).then(() => {
                try { bgInput.value = ''; } catch (e) { /* 忽略 */ }
            });
        });
    }
    if (bgClear) {
        bgClear.addEventListener('click', () => {
            LS.removeItem(P + 'bg');
            const a = call();
            if (a && typeof a.setBackground === 'function') a.setBackground('');
        });
    }

    (function renderScenes() {
        const wrap = q('#gsBgScenesWrap');
        const grid = q('#gsBgScenes');
        if (!wrap || !grid) return;
        const sb = (typeof host.require === 'function') ? host.require('scene-backgrounds') : null;
        const api = (sb && sb.ok && sb.api) ? sb.api : null;
        if (!api || typeof api.list !== 'function') return;
        let raw = [];
        try { raw = api.list() || []; } catch (e) { raw = []; }
        if (!raw.length) return;
        wrap.classList.remove('hidden');
        grid.innerHTML = raw.map((s) => {
            const file = (s && s.file) || '';
            const label = (s && s.label) || file;
            const url = (s && s.url) || (typeof api.url === 'function' ? api.url(file) : '');
            return '<button type="button" class="gs-scene" data-scene="' + esc(file) + '" title="' + esc(label) + '">'
                + (url ? '<img src="' + esc(url) + '" alt="" loading="lazy">' : '')
                + '<span>' + esc(label) + '</span></button>';
        }).join('');
        grid.querySelectorAll('[data-scene]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const file = btn.getAttribute('data-scene');
                const url = typeof api.url === 'function' ? api.url(file) : '';
                if (!url) return;
                const value = 'url("' + url + '")';
                LS.setItem(P + 'bg', value);
                const a = call();
                if (a && typeof a.setBackground === 'function') a.setBackground(value);
            });
        });
    })();

    const tw = q('#gsTypewriter');
    if (tw) {
        tw.addEventListener('change', () => {
            set('typewriter', !!tw.checked);
            const a = call();
            if (a && typeof a.setTypewriter === 'function') a.setTypewriter(!!tw.checked);
        });
    }

    const test = q('#gsTest');
    if (test) test.addEventListener('click', () => {
        const a = call();
        if (a && typeof a.open === 'function') { a.open(); return; }
        host.alert('情景演绎还没装配好（舞台组件没起来）。刷新页面后再试。', '情景演绎');
    });

    syncControls();
    renderModels();
    refreshModelsAsync();

    // settings.modal 只在首次渲染调 render，之后每次开窗走 onOpen → 这里同步一次控件与模型清单。
    GalgameBridge.refreshSettingsPanel = function () {
        if (!scope || scope.isConnected === false) return;
        syncControls();
        renderModels();
        refreshModelsAsync();
    };
}

GalgameBridge.initSettingsPanel = initLive2DSettingsPanel;
