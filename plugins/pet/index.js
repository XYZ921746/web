// 桌宠（mod）：悬浮立绘 + 聊天气泡 + 输入条，AI 回复自动切表情并支持语音输入与语音朗读。
// 形态：应用内悬浮浮层、浏览器 Document Picture-in-Picture 置顶小窗、桌面壳原生透明置顶窗（host.desktopWindow）。
// 立绘与情绪经 host.require('elaina-avatar') 获取；发消息、语音识别（host.dictate）与朗读（host.speak）复用宿主链路。
(function () {
    'use strict';

    const MOD_ID = 'pet';
    const SCREENSHOT_TIMEOUT_MS = 25000;

    window.ElainaMods.register(MOD_ID, function (host) {
        function get(k, d) {
            try { return host.storage.get(k, d); } catch (e) { return d; }
        }
        function set(k, v) {
            try { host.storage.set(k, v); } catch (e) { /* 忽略 */ }
        }
        function toBool(v, fallback) {
            if (typeof v === 'boolean') return v;
            if (typeof v === 'number') return v !== 0;
            if (typeof v === 'string') {
                const s = v.trim().toLowerCase();
                if (s === '1' || s === 'true') return true;
                if (s === '0' || s === 'false') return false;
            }
            return fallback;
        }
        function isTtsEnabled() { return toBool(get('petTts', true), true); }
        function isProactive() { return toBool(get('proactive', false), false); }
        function isRestricted() { return toBool(get('proactiveRestricted', false), false); }
        // 主动搭话间隔纯随机：普通 5–30 分钟，限制模式 60–180 分钟。
        const PROACTIVE_RANGE_NORMAL = [5 * 60, 30 * 60];
        const PROACTIVE_RANGE_RESTRICTED = [60 * 60, 180 * 60];
        function proactiveDelaySec() {
            const range = isRestricted() ? PROACTIVE_RANGE_RESTRICTED : PROACTIVE_RANGE_NORMAL;
            return Math.round(range[0] + Math.random() * (range[1] - range[0]));
        }

        function conversationSummaries() {
            try {
                return typeof host.listConversations === 'function' ? host.listConversations() : [];
            } catch (e) { return []; }
        }
        function boundConversationId() { return String(get('boundConversationId', '') || ''); }
        function boundConversationInfo() {
            const id = boundConversationId();
            if (!id) return null;
            return conversationSummaries().find((c) => c.id === id) || null;
        }
        /** 绑定对话仍在就优先它；被删掉时自动回落到主界面当前对话。 */
        function effectiveConversationId() {
            const bound = boundConversationInfo();
            if (bound) return String(bound.id || '');
            if (boundConversationId()) {
                set('boundConversationId', '');
                paintBindBtn();
            }
            try {
                const cur = host.getConversation();
                return cur ? String(cur.id || '') : '';
            } catch (e) { return ''; }
        }
        function petMessages() {
            const id = effectiveConversationId();
            if (!id) return [];
            try {
                if (typeof host.getMessagesFor === 'function') return host.getMessagesFor(id);
                const cur = host.getConversation();
                return cur && String(cur.id || '') === id ? host.getMessages() : [];
            } catch (e) { return []; }
        }
        function setBoundConversation(id) {
            const target = String(id || '');
            let next = '';
            if (target) {
                const hit = conversationSummaries().find((c) => c.id === target);
                next = hit ? target : '';
            }
            const changed = boundConversationId() !== next;
            set('boundConversationId', next);
            if (changed) {
                if (bubbleEl) bubbleEl.innerHTML = '';
                lastMsgKey = '';
                lastMsgKeyInit = false;
                const info = next ? conversationSummaries().find((c) => c.id === next) : null;
                addBubble(next ? '已绑定到「' + ((info && info.title) || next) + '」' : '已恢复跟随当前对话', 'ai');
            }
            paintBindBtn();
            pushSettingsToDesk();
            refreshSettingsPanel();
        }
        function bindCurrentConversation() {
            try {
                const cur = host.getConversation();
                if (!cur) {
                    addBubble('还没有对话可以绑定', 'ai');
                    return false;
                }
                setBoundConversation(cur.id);
                return true;
            } catch (e) {
                addBubble('绑定对话失败：' + String((e && e.message) || e), 'ai');
                return false;
            }
        }

        let root = null, avatarEl = null, bubbleEl = null, inputEl = null, micEl = null, proBtnEl = null, bindBtnEl = null;
        let emoTimer = null, pollTimer = null, proactiveTimer = null;
        let dragState = null, lastMsgKey = '', curEmotion = 'calm';
        let enabled = false;
        let proactiveBusy = false, shotAbort = null;
        let settingsSync = null;
        let voiceListenerOn = false;
        // Live2D：模型来自 live2d-models 插件；viewer 只属于应用内浮层，原生透明窗由叠加页自己渲染。
        let live2dViewer = null, live2dLoadSeq = 0, live2dWarned = false;
        let live2dControls = null;
        let live2dModelsCache = { at: 0, list: null, pending: null };
        let live2dModelUrlCache = null;   // { name, url } 最近一次解析成功的模型 JSON 地址

        // pipWin 指向置顶小窗 window；returningToPage 区分「主动收回应用内浮层」与「用户直接关掉小窗」。
        const pipSupported = Boolean(window.documentPictureInPicture
            && typeof documentPictureInPicture.requestWindow === 'function');
        let pipWin = null;
        let returningToPage = false;

        // 桌面壳原生透明置顶窗：主页面与桌宠页同源，经 BroadcastChannel 同步立绘、气泡与设置。
        const CH_NAME = 'elaina-pet';
        let deskChan = null;
        let nativePet = false;
        let offNativeClosed = null;

        // 立绘与情绪统一取自 elaina-avatar 注册表实例，不依赖对方挂在 window 上的名字。
        function avatarApi() {
            try {
                const r = host.require('elaina-avatar');
                return (r && r.ok && r.api) ? r.api : null;
            } catch (e) { return null; }
        }
        function avatarSrc(key) {
            const api = avatarApi();
            if (!api || typeof api.src !== 'function') return '';
            try { return api.src(key) || ''; } catch (e) { return ''; }
        }
        function emotionFrom(text) {
            const api = avatarApi();
            if (api && typeof api.fromText === 'function') {
                try { return api.fromText(text); } catch (e) { /* 回落 */ }
            }
            return null;
        }
        /** 情绪键 → 绝对立绘 URL（透明桌宠页与主页面不同文档，必须给绝对地址）。 */
        function emotionMap() {
            const api = avatarApi();
            const keys = (api && Array.isArray(api.EMOTIONS) && api.EMOTIONS.length) ? api.EMOTIONS : ['calm'];
            const out = {};
            for (const k of keys) {
                try {
                    const rel = avatarSrc(k);
                    if (rel) out[k] = new URL(rel, location.href).href;
                } catch (e) { /* 单键失败不拖累其余 */ }
            }
            return out;
        }
        function nativeAvailable() {
            const dw = host.desktopWindow;
            try { return Boolean(dw && typeof dw.available === 'function' && dw.available()); }
            catch (e) { return false; }
        }

        // Live2D 模型由 live2d-models 插件管理；插件缺席时桌宠退回静态立绘，不把引擎当硬依赖。
        function live2dApi() {
            try {
                const r = host.require('live2d-models');
                return (r && r.ok && r.api) ? r.api : null;
            } catch (e) { return null; }
        }
        function isLive2dEnabled() { return toBool(get('petLive2d', false), false); }
        function live2dModelName() { return String(get('petLive2dModel', '') || ''); }
        function absoluteUrl(url) {
            const s = String(url || '');
            if (!s) return '';
            try { return new URL(s, location.href).href; } catch (e) { return s; }
        }
        function shortError(e) {
            return String((e && e.message) || e || '未知错误').slice(0, 80);
        }
        // 模型列表按需拉取并短期缓存：设置面板与浮层可能在很短时间内连续请求同一次列表。
        function live2dModels(force) {
            const api = live2dApi();
            if (!api || typeof api.list !== 'function') return Promise.resolve([]);
            const now = Date.now();
            if (!force && live2dModelsCache.list && now - live2dModelsCache.at < 30000) {
                return Promise.resolve(live2dModelsCache.list);
            }
            if (!force && live2dModelsCache.pending) return live2dModelsCache.pending;
            const p = Promise.resolve()
                .then(() => api.list())
                .then((list) => {
                    live2dModelsCache = { at: Date.now(), list: Array.isArray(list) ? list : [], pending: null };
                    return live2dModelsCache.list;
                })
                .catch(() => {
                    live2dModelsCache.pending = null;
                    return live2dModelsCache.list || [];
                });
            live2dModelsCache.pending = p;
            return p;
        }
        function live2dModelUrl(models) {
            const api = live2dApi();
            if (!api || typeof api.assetUrl !== 'function') return '';
            const name = live2dModelName();
            const hit = (models || []).find((m) => m && m.name === name && m.modelJson);
            if (!hit) return '';
            const url = absoluteUrl(api.assetUrl(hit.name, hit.modelJson, hit.bundled));
            if (url) live2dModelUrlCache = { name, url };
            return url;
        }
        function live2dPayload() {
            const name = live2dModelName();
            const enabledNow = isLive2dEnabled() && Boolean(live2dApi());
            const cached = live2dModelUrlCache;
            const api = live2dApi();
            return {
                enabled: enabledNow,
                modelName: name,
                modelJsonUrl: (enabledNow && cached && cached.name === name) ? cached.url : '',
                engineBase: (api && typeof api.vendorBase === 'function') ? api.vendorBase() : '/live2d/vendor/',
            };
        }
        function live2dMissingHint(models) {
            if (!live2dApi()) return '没有检测到 Live2D 引擎插件（live2d-models），请先安装并启用它';
            const name = live2dModelName();
            if (!name) return '还没有选择 Live2D 模型，请在桌宠设置里选一个';
            const exists = (models || []).some((m) => m && m.name === name);
            return exists
                ? '模型「' + name + '」缺少 model3.json，无法用于桌宠'
                : '找不到模型「' + name + '」，请在桌宠设置里重新选择';
        }
        function setLive2dVisible(on) {
            if (!root) return;
            const wrap = root.querySelector('.pet-avatar-wrap');
            if (!wrap) return;
            wrap.classList.toggle('pet-live2d-on', Boolean(on));
            const layer = wrap.querySelector('.pet-live2d');
            if (layer) layer.classList.toggle('show', Boolean(on));
        }
        function destroyLive2dViewer() {
            if (!live2dViewer) { setLive2dVisible(false); return; }
            try { live2dViewer.destroy(); } catch (e) { /* 忽略 */ }
            live2dViewer = null;
            setLive2dVisible(false);
        }
        function pushLive2dToDesk() {
            if (!nativePet || !deskChan) return;
            try { deskChan.postMessage({ type: 'live2d', live2d: live2dPayload() }); } catch (e) { /* 忽略 */ }
        }
        /** 按存储里的启用状态与模型选择重建浮层 Live2D；原生透明窗只下发配置，由叠加页自己渲染。 */
        async function applyLive2d() {
            const seq = ++live2dLoadSeq;
            if (!enabled || !root) return;
            const api = live2dApi();
            const want = isLive2dEnabled() && Boolean(api) && Boolean(live2dModelName());
            if (nativePet) {
                destroyLive2dViewer();
                if (want) {
                    const models = await live2dModels();
                    if (seq !== live2dLoadSeq || !enabled) return;
                    live2dModelUrl(models);
                }
                pushLive2dToDesk();
                refreshLive2dControls();
                return;
            }
            if (!want) {
                destroyLive2dViewer();
                refreshLive2dControls();
                return;
            }
            const models = await live2dModels();
            if (seq !== live2dLoadSeq || !enabled) return;
            const url = live2dModelUrl(models);
            if (!url) {
                destroyLive2dViewer();
                if (isLive2dEnabled()) addBubble(live2dMissingHint(models), 'ai');
                refreshLive2dControls();
                return;
            }
            const lib = window.PetLive2DView;
            if (!lib || typeof lib.create !== 'function') {
                destroyLive2dViewer();
                if (!live2dWarned) {
                    live2dWarned = true;
                    addBubble('Live2D 渲染脚本没有加载成功，请重新加载插件后再试', 'ai');
                }
                refreshLive2dControls();
                return;
            }
            destroyLive2dViewer();
            const wrap = root.querySelector('.pet-avatar-wrap');
            const container = wrap && wrap.querySelector('.pet-live2d');
            if (!container) return;
            const viewer = lib.create({
                container,
                engineBase: (api && typeof api.vendorBase === 'function') ? api.vendorBase() : '/live2d/vendor/',
                modelJsonUrl: url,
                onError: (e) => host.warn('Live2D 渲染失败：' + shortError(e)),
            });
            live2dViewer = viewer;
            try {
                await viewer.load();
            } catch (e) {
                if (seq !== live2dLoadSeq) return;
                destroyLive2dViewer();
                if (!live2dWarned) {
                    live2dWarned = true;
                    addBubble('Live2D 模型没加载起来，先用立绘陪你（' + shortError(e) + '）', 'ai');
                }
                refreshLive2dControls();
                return;
            }
            if (seq !== live2dLoadSeq || !enabled || live2dViewer !== viewer) {
                try { viewer.destroy(); } catch (e) { /* 忽略 */ }
                if (live2dViewer === viewer) live2dViewer = null;
                return;
            }
            setLive2dVisible(true);
            viewer.attachPointer(pipWin ? pipWin.document : window);
            refreshLive2dControls();
            pushLive2dToDesk();
        }
        function refreshLive2dControls() {
            const c = live2dControls;
            if (!c) return;
            const api = live2dApi();
            const haveApi = Boolean(api);
            const list = (live2dModelsCache.list || []).filter((m) => m && m.modelJson);
            if (c.cb) {
                c.cb.checked = isLive2dEnabled();
                c.cb.disabled = !haveApi;
            }
            if (c.sel) {
                const sig = list.map((m) => m.name).join('||');
                if (c.sel.dataset.sig !== sig) {
                    c.sel.innerHTML = '<option value="">请选择模型</option>'
                        + list.map((m) => '<option value="' + escapeAttr(m.name) + '">' + escapeAttr(m.name) + '</option>').join('');
                    c.sel.dataset.sig = sig;
                }
                c.sel.value = live2dModelName();
                c.sel.disabled = !haveApi || !isLive2dEnabled() || !list.length;
            }
            if (c.tip) {
                if (!haveApi) c.tip.textContent = '没有检测到 Live2D 引擎插件（live2d-models）：安装并启用后即可用模型替换立绘。';
                else if (!list.length) c.tip.textContent = '还没有可用的 Live2D 模型，请到 live2d-models 插件卡片里上传模型。';
                else if (live2dViewer && isLive2dEnabled()) c.tip.textContent = '桌宠正在用 Live2D 模型显示；模型管理在 live2d-models 插件里。';
                else c.tip.textContent = '开启后用 Live2D 模型替换静态立绘；模型管理在 live2d-models 插件里。';
            }
        }
        // 桌宠表情是短暂反应：停留 holdMs 后回到平静（calm）。
        function setEmotion(key, holdMs) {
            const k0 = key == null ? 'calm' : key;
            const api = avatarApi();
            const list = (api && Array.isArray(api.EMOTIONS)) ? api.EMOTIONS : ['calm'];
            const k = list.indexOf(k0) >= 0 ? k0 : 'calm';
            curEmotion = k;
            if (nativePet && deskChan) {
                try { deskChan.postMessage({ type: 'emotion', key: k }); } catch (e) { /* 忽略 */ }
            }
            if (avatarEl) {
                const src = avatarSrc(k);
                if (src && avatarEl.getAttribute('src') !== src) {
                    avatarEl.setAttribute('src', src);
                    avatarEl.classList.remove('emo-swap');
                    void avatarEl.offsetWidth;
                    avatarEl.classList.add('emo-swap');
                }
            }
            if (emoTimer) { clearTimeout(emoTimer); emoTimer = null; }
            if (enabled && k !== 'calm') {
                emoTimer = setTimeout(() => {
                    emoTimer = null;
                    if (enabled) setEmotion('calm');
                }, holdMs || 4200);
            }
        }

        function escapeAttr(text) {
            return String(text == null ? '' : text)
                .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
                .replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }

        // 宿主正文清洗不剥 <scene> 舞台标签：桌宠气泡与朗读前都要去掉成对及未闭合的 <scene> 段。
        function cleanVisibleText(text) {
            return String(text == null ? '' : text)
                .replace(/<scene\b[^>]*>[\s\S]*?<\/scene\s*>/gi, '')
                .replace(/<scene\b[^>]*>[\s\S]*$/gi, '')
                .trim();
        }

        function build() {
            if (root) return;
            root = document.createElement('div');
            root.id = 'petLayer';
            root.style.cssText = 'display:none;right:18px;bottom:18px;';
            root.innerHTML =
                '<div id="petDrag">'
                  + '<span id="petDragHint">⠿ 按住拖动</span>'
                  + '<span class="pet-top-btns">'
                  // 桌面入口只在具备系统级置顶能力时渲染（桌面壳透明窗或浏览器 PiP）。
                  + ((pipSupported || nativeAvailable())
                      ? '<button id="petDesktop" class="pet-top-btn" type="button" title="浮到桌面（透明桌宠 / 置顶小窗）">🖥 桌面</button>'
                      : '')
                  + (typeof host.listConversations === 'function' && typeof host.getMessagesFor === 'function'
                      ? '<button id="petBind" class="pet-top-btn" type="button" title="绑定当前对话：桌宠的聊天与主动搭话只从这段对话取上下文">📌 绑定</button>'
                      : '')
                  + '<button id="petProactive" class="pet-top-btn" type="button" title="主动搭话：纯随机间隔看看你在忙什么，AI 会结合上下文决定要不要开口">主动搭话</button>'
                  + '</span>'
                + '</div>'
                + '<div id="petCard">'
                  + '<div id="petBubbles"></div>'
                  + '<div class="pet-avatar-wrap"><img id="petAvatar" src="' + avatarSrc('calm') + '" alt="伊蕾娜"><div class="pet-live2d"></div></div>'
                  + '<div class="pet-input-row">'
                    + '<button id="petMic" type="button" title="语音输入（Alt+V）">🎤</button>'
                    + '<input id="petInput" type="text" placeholder="和伊蕾娜说点什么…" autocomplete="off">'
                    + '<button id="petSend" type="button" title="发送">➤</button>'
                    + '<button id="petClose" type="button" title="收起桌宠">✕</button>'
                  + '</div>'
                + '</div>';

            document.body.appendChild(root);
            avatarEl = root.querySelector('#petAvatar');
            bubbleEl = root.querySelector('#petBubbles');
            inputEl = root.querySelector('#petInput');
            micEl = root.querySelector('#petMic');
            proBtnEl = root.querySelector('#petProactive');
            bindBtnEl = root.querySelector('#petBind');

            const dragBar = root.querySelector('#petDrag');
            if (dragBar) {
                dragBar.addEventListener('pointerdown', (ev) => {
                    // 桌面小窗由系统窗口边框拖动；浮层自绘拖拽的边界按主窗口尺寸计算，在小窗里会算错。
                    if (root.classList.contains('pet-desktop')) return;
                    if (ev.target && ev.target.closest && ev.target.closest('button')) return;
                    const r = root.getBoundingClientRect();
                    dragState = { dx: ev.clientX - r.left, dy: ev.clientY - r.top };
                    try { dragBar.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
                });
                dragBar.addEventListener('pointermove', (ev) => {
                    if (!dragState) return;
                    const x = Math.max(0, Math.min(window.innerWidth - 80, ev.clientX - dragState.dx));
                    const y = Math.max(0, Math.min(window.innerHeight - 60, ev.clientY - dragState.dy));
                    root.style.left = x + 'px';
                    root.style.top = y + 'px';
                    root.style.right = 'auto';
                    root.style.bottom = 'auto';
                });
                const endDrag = () => {
                    if (!dragState) return;
                    dragState = null;
                    set('pos', root.style.left + ',' + root.style.top);
                };
                dragBar.addEventListener('pointerup', endDrag);
                dragBar.addEventListener('pointercancel', endDrag);
            }

            const closeBtn = root.querySelector('#petClose');
            if (closeBtn) closeBtn.addEventListener('click', () => collapseAndSyncOff());
            const deskBtn = root.querySelector('#petDesktop');
            if (deskBtn) {
                deskBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (nativePet) {
                        try { host.desktopWindow.close(MOD_ID); } catch (e) { /* 忽略 */ }
                    } else if (pipWin) {
                        backToPage();
                    } else if (!openNative()) {
                        void toDesktop({ fromClick: true });
                    }
                });
            }
            if (micEl) micEl.addEventListener('click', startVoice);
            const sendBtn = root.querySelector('#petSend');
            if (sendBtn) sendBtn.addEventListener('click', send);
            if (inputEl) {
                inputEl.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') { ev.stopPropagation(); send(); }
                });
                inputEl.addEventListener('click', (ev) => ev.stopPropagation());
            }

            if (proBtnEl) {
                proBtnEl.addEventListener('click', async (ev) => {
                    ev.stopPropagation();
                    const next = !isProactive();
                    if (!next) {
                        setProactive(false, false);
                        addBubble('那我就不打扰你了', 'ai');
                        return;
                    }
                    paintProactiveBtn();
                    const r = await setProactive(true, true);
                    if (r && (r.skipped === 'no-screenshot' || r.skipped === 'needs-restart')) {
                        // 截不了屏时 proactiveOnce 已给出具体原因；若用户中途没再手动关掉则同步关闭开关。
                        if (isProactive()) setProactive(false, false);
                        return;
                    }
                    if (r && (r.skipped === 'no-conversation' || r.skipped === 'aborted')) return;
                    if (r && r.skipped === 'busy') {
                        addBubble('正在准备搭话，请稍等～', 'ai');
                        return;
                    }
                    if (r && (r.skipped === 'ai-silent' || r.skipped === 'empty')) return;
                    if (!isProactive()) return;
                    if (r && r.sent) addBubble('好呀，我会时不时看看你的屏幕，有事就叫你～', 'ai');
                    else if (!r || r.sent !== true) addBubble('发送失败了，可能对话已经不在了', 'ai');
                });
            }
            if (bindBtnEl) {
                bindBtnEl.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    bindCurrentConversation();
                });
            }
            paintProactiveBtn();
            paintBindBtn();
            paintVoiceButton();

            const p = String(get('pos', '') || '').split(',');
            if (p.length === 2) {
                const left = p[0].trim(), top = p[1].trim();
                if (/^\d+(\.\d+)?px$/.test(left) && /^\d+(\.\d+)?px$/.test(top)) {
                    root.style.left = left;
                    root.style.top = top;
                    root.style.right = 'auto';
                    root.style.bottom = 'auto';
                }
            }
        }

        function addBubble(text, who) {
            const cleaned = cleanVisibleText(text);
            if (!cleaned || !bubbleEl) return null;
            const mine = who === 'me';
            const div = document.createElement('div');
            div.className = 'pet-bubble ' + (mine ? 'me' : 'ai');
            const speak = document.createElement('div');
            speak.className = 'pet-bubble-who';
            speak.textContent = mine ? '你' : '伊蕾娜';
            const msg = document.createElement('div');
            msg.className = 'pet-bubble-text';
            msg.textContent = cleaned;
            div.appendChild(speak);
            div.appendChild(msg);
            bubbleEl.appendChild(div);
            bubbleEl.scrollTop = bubbleEl.scrollHeight;
            while (bubbleEl.children.length > 12) bubbleEl.removeChild(bubbleEl.firstChild);
            // 透明桌宠页只显示 AI 的话（用户自己的话在主输入框已有反馈）
            if (nativePet && deskChan && !mine) {
                try { deskChan.postMessage({ type: 'bubble', text: cleaned }); } catch (e) { /* 忽略 */ }
            }
            return msg;
        }

        let lastMsgKeyInit = false;

        function msgKey(m) { return m ? (String(m.id || '') + ':' + (m.text || '').length) : ''; }

        // 主动搭话发给模型的截图指令以它开头：不把内部提示词铺进气泡区。
        function isProactivePrompt(m) {
            return Boolean(m && m.imageDataUrl && String(m.text || '').indexOf('（系统提示：下面这张图') === 0);
        }

        function syncFromState() {
            const msgs = petMessages().filter((m) => m && m.text && m.role !== 'system');
            if (!msgs.length) return;
            const last = msgs[msgs.length - 1];
            const key = msgKey(last);
            if (lastMsgKeyInit && key === lastMsgKey) return;
            lastMsgKey = key;
            lastMsgKeyInit = true;
            const cleaned = cleanVisibleText(last.text);
            if (!isProactivePrompt(last) && cleaned) {
                addBubble(cleaned, last.role === 'user' ? 'me' : 'ai');
            }
            if (last.role !== 'user') {
                setEmotion(emotionFrom(cleaned || last.text));
                if (cleaned && isTtsEnabled() && typeof host.speak === 'function') {
                    try {
                        const p = host.speak(cleaned, { messageId: String(last.id || '') });
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                    } catch (e) { /* 未配置 TTS 等情况静默 */ }
                }
            } else {
                setEmotion('calm');
            }
        }

        // 主动搭话：抓屏在服务端 server.mjs（PowerShell 抓主屏），前端经 /api/pet/screenshot 取用。
        // 服务端路由只在应用启动时注册，未生效返回 404，与「没有服务端」分开提示。
        async function captureScreen() {
            const ctrl = new AbortController();
            shotAbort = ctrl;
            const timer = setTimeout(() => {
                try { ctrl.abort(); } catch (e) { /* 忽略 */ }
            }, SCREENSHOT_TIMEOUT_MS);
            try {
                const res = await fetch('/api/pet/screenshot', { method: 'POST', signal: ctrl.signal });
                if (res.status === 404) return { error: 'needs-restart' };
                const j = await res.json().catch(() => null);
                return (j && j.ok && j.image)
                    ? { image: j.image }
                    : { error: 'failed', message: (j && j.message) ? String(j.message) : '' };
            } catch (e) {
                if (e && e.name === 'AbortError') return { error: enabled ? 'timeout' : 'aborted' };
                return { error: 'offline' };
            } finally {
                clearTimeout(timer);
                if (shotAbort === ctrl) shotAbort = null;
            }
        }

        function shotErrorText(code, detail) {
            if (code === 'needs-restart') return '截屏接口还没生效：请重启一次应用（服务端接口只在启动时注册）';
            if (code === 'timeout') return '截屏超时了：抓取屏幕画面等待超过 25 秒，请稍后再试';
            if (code === 'failed' && detail) return '截屏失败：' + String(detail).slice(0, 140);
            return '截屏失败：需要电脑版服务端在运行（Windows PowerShell 抓屏）';
        }

        function isSilentProactiveReply(text) {
            const raw = cleanVisibleText(text).trim();
            if (!raw) return true;
            if (/[\[【]\s*(不搭话|不说话|沉默|skip|no[_\s-]?speak|silent|no[_\s-]?reply)\s*[\]】]/i.test(raw)) return true;
            const compact = raw.replace(/[\s，。！？、,.!?~～"'“”‘’（）()【】\[\]]+/g, '');
            return /^(不搭话|不说话|沉默|skip|nospeak|silent|noreply)$/i.test(compact);
        }

        async function proactiveOnce() {
            if (proactiveBusy) return { sent: false, skipped: 'busy' };
            proactiveBusy = true;
            try {
                const shot = await captureScreen();
                if (shot.error === 'aborted') return { sent: false, skipped: 'aborted' };
                if (shot.error) {
                    addBubble(shotErrorText(shot.error, shot.message), 'ai');
                    return {
                        sent: false,
                        skipped: shot.error === 'needs-restart' ? 'needs-restart' : 'no-screenshot',
                        reason: shotErrorText(shot.error, shot.message),
                    };
                }
                const conversationId = effectiveConversationId();
                if (!conversationId) {
                    const text = '还没有对话呢，先开一个对话我才能跟你说话～';
                    addBubble(text, 'ai');
                    return { sent: false, skipped: 'no-conversation', reason: text };
                }
                if (typeof host.generateProactiveMessage !== 'function' || typeof host.appendProactiveMessage !== 'function') {
                    const text = '当前应用的内置网页资源需要更新，缺少主动搭话接口；请更新应用后重试';
                    addBubble(text, 'ai');
                    return { sent: false, skipped: 'unsupported', reason: text };
                }
                const prompt = [
                    '（系统提示：这是一次由桌宠定时触发的主动搭话检查，不是用户发来的消息，不会出现在聊天记录里。',
                    '请先结合你们最近的对话上下文判断此刻是否适合主动开口：如果你们正在冷战、闹别扭、用户刚说过不想被打扰，',
                    '或你觉得现在不该说话，就只回复 [不搭话]，不要输出其它内容。',
                    '如果适合搭话，请以伊蕾娜的身份，看看下面这张用户电脑屏幕的随机截图，就画面里看到的内容自然地搭一句话，',
                    '像瞟到屏幕随口点评。不要逐条描述画面、不要提「系统提示」「截图」「主动搭话」这类字眼，',
                    '也不要每句都用固定口头禅或复制上一条回复的开场口吻。一句话，口语化，30 字以内。）',
                ].join('\n');
                const reply = await host.generateProactiveMessage(prompt, { imageDataUrl: shot.image, conversationId });
                if (isSilentProactiveReply(reply)) {
                    host.log('这次不搭话：AI 根据上下文选择沉默');
                    return { sent: false, skipped: 'ai-silent', reason: '伊蕾娜看了看上下文，决定这次不搭话。' };
                }
                const appended = host.appendProactiveMessage(reply, { conversationId });
                if (!appended) {
                    const text = '发送失败：主动搭话没能写进当前对话（对话可能已失效）';
                    addBubble(text, 'ai');
                    return { sent: false, skipped: 'send-failed', reason: text };
                }
                return { sent: true };
            } catch (e) {
                const text = '主动搭话出错：' + String((e && e.message) || e);
                addBubble(text, 'ai');
                return { sent: false, skipped: 'error', reason: text };
            } finally {
                proactiveBusy = false;
            }
        }

        function scheduleNextProactive() {
            if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
            if (!enabled || !isProactive()) return;
            const delaySec = proactiveDelaySec();
            proactiveTimer = setTimeout(async () => {
                proactiveTimer = null;
                // 收起状态不搭话也不续排；原生透明窗模式下应用内浮层是隐藏的，在场判据须计入 nativePet。
                if (!enabled || !(nativePet || (root && root.style.display !== 'none'))) return;
                try { await proactiveOnce(); } catch (e) { /* 单次失败不影响下一次 */ }
                if (enabled && isProactive()) scheduleNextProactive();
            }, delaySec * 1000);
        }

        function paintProactiveBtn() {
            if (!proBtnEl) return;
            const on = isProactive();
            proBtnEl.textContent = on ? '主动搭话 · 开' : '主动搭话';
            proBtnEl.classList.toggle('is-on', on);
        }

        function paintBindBtn() {
            if (!bindBtnEl) return;
            const info = boundConversationInfo();
            bindBtnEl.textContent = info ? '📌 已绑定' : '📌 绑定';
            bindBtnEl.classList.toggle('is-on', Boolean(info));
            bindBtnEl.title = info
                ? '已绑定：' + info.title + '（点击改为当前对话）'
                : '绑定当前对话：桌宠的聊天与主动搭话只从这段对话取上下文';
        }

        function pushSettingsToDesk() {
            if (!nativePet || !deskChan) return;
            try {
                deskChan.postMessage({ type: 'proactive', on: isProactive() });
                deskChan.postMessage({ type: 'settings', settings: petSettings() });
            } catch (e) { /* 忽略 */ }
            pushLive2dToDesk();
        }

        function refreshSettingsPanel() {
            if (typeof settingsSync === 'function') {
                try { settingsSync(); } catch (e) { /* 忽略 */ }
            }
        }

        /** 开关主动搭话。immediate !== false 时立即搭一次并返回其 Promise；immediate === false 只排期并返回 null。 */
        function setProactive(on, immediate) {
            const next = !!on;
            set('proactive', next);
            paintProactiveBtn();
            pushSettingsToDesk();
            refreshSettingsPanel();
            if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
            if (!next) return null;
            if (enabled) scheduleNextProactive();
            if (immediate === false) return null;
            return proactiveOnce();
        }

        function stopSpeechSafe() {
            try {
                if (typeof host.stopSpeech === 'function') {
                    const p = host.stopSpeech();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                }
            } catch (e) { /* 忽略 */ }
        }

        function setTtsEnabled(on) {
            const next = !!on;
            set('petTts', next);
            if (!next) stopSpeechSafe();
            pushSettingsToDesk();
            refreshSettingsPanel();
        }

        function setRestricted(on) {
            const next = !!on;
            set('proactiveRestricted', next);
            if (isProactive()) scheduleNextProactive();
            pushSettingsToDesk();
            refreshSettingsPanel();
        }

        function petSettings() {
            const bound = boundConversationInfo();
            return {
                restricted: isRestricted(),
                tts: isTtsEnabled(),
                bindTitle: bound ? String(bound.title || '') : '',
            };
        }

        function send() {
            const v = (inputEl && inputEl.value || '').trim();
            if (!v) return;
            const conversationId = effectiveConversationId();
            if (!conversationId) {
                addBubble('发送失败：没有当前对话', 'ai');
                return;
            }
            if (host.sendUserMessage(v, { conversationId })) {
                inputEl.value = '';
                // host.sendUserMessage 已同步把消息放进对话：记下 key 避免下一轮轮询重复画用户气泡。
                const msgs = petMessages().filter((m) => m && m.text && m.role !== 'system');
                if (msgs.length) { lastMsgKey = msgKey(msgs[msgs.length - 1]); lastMsgKeyInit = true; }
                addBubble(v, 'me');
                setEmotion('calm');
            } else {
                addBubble('发送失败：没有当前对话', 'ai');
            }
        }

        // 语音输入走宿主 ASR（host.dictate）：识别结束后由宿主链路自动处理并发送。
        function currentVoiceState() {
            try { return String(host.dictationState() || 'idle'); } catch (e) { return 'idle'; }
        }

        function paintVoiceButton(forceState) {
            if (!micEl) return;
            const s = forceState || (enabled ? currentVoiceState() : 'idle');
            const listening = s === 'listening' || s === 'paused';
            micEl.textContent = listening ? '⏹' : '🎤';
            micEl.classList.toggle('is-listening', listening);
            micEl.title = listening ? '结束语音输入并发送（Alt+V）' : '语音输入（Alt+V）';
        }

        function onVoiceState(ev) {
            const s = (ev && ev.detail && ev.detail.state) ? String(ev.detail.state) : currentVoiceState();
            paintVoiceButton(s);
            if (nativePet && deskChan) {
                try { deskChan.postMessage({ type: 'voice-state', state: s }); } catch (e) { /* 忽略 */ }
            }
            refreshSettingsPanel();
        }

        function isVoiceShortcutEvent(ev) {
            if (!ev || ev.repeat || !ev.altKey || ev.ctrlKey || ev.metaKey) return false;
            const k = String(ev.key || '');
            return ev.code === 'KeyV' || k === 'v' || k === 'V';
        }

        function onVoiceShortcut(ev) {
            if (!isVoiceShortcutEvent(ev)) return;
            ev.preventDefault();
            ev.stopPropagation();
            startVoice();
        }

        function attachVoiceListener() {
            if (voiceListenerOn) return;
            window.addEventListener('voice-state', onVoiceState);
            window.addEventListener('keydown', onVoiceShortcut, true);
            voiceListenerOn = true;
            paintVoiceButton();
        }

        function detachVoiceListener() {
            if (voiceListenerOn) {
                window.removeEventListener('voice-state', onVoiceState);
                window.removeEventListener('keydown', onVoiceShortcut, true);
                voiceListenerOn = false;
            }
            paintVoiceButton('idle');
        }

        function startVoice() {
            const bound = boundConversationInfo();
            if (bound && typeof host.activateConversation === 'function') {
                try { host.activateConversation(bound.id); } catch (e) { /* 切不过去也不阻塞语音 */ }
            }
            let configured = false;
            try {
                configured = typeof host.dictationConfigured === 'function' && host.dictationConfigured();
            } catch (e) { configured = false; }
            if (!configured) {
                addBubble('语音输入还没配置，请到宿主语音设置里配好语音识别（ASR）后再试', 'ai');
                return;
            }
            try {
                const before = currentVoiceState();
                const ok = host.dictate('toggle');
                if (ok === false) {
                    addBubble('语音输入暂时无法切换，请稍后再试', 'ai');
                    return;
                }
                paintVoiceButton();
                if (before === 'idle') {
                    addBubble('我在听你说，再按 Alt+V 或点麦克风结束并发送～', 'ai');
                }
            } catch (e) {
                addBubble('语音启动失败：' + String((e && e.message) || e), 'ai');
                paintVoiceButton();
            }
        }

        /** 齿轮设置面板：每次 render 都在传入容器内完整重建，控件状态与 host.storage 保持一致。 */
        function renderSettingsPanel(container) {
            if (!container) return;
            container.innerHTML = '';
            const wrap = document.createElement('div');
            wrap.className = 'pet-settings-panel';
            wrap.innerHTML =
                '<div class="pet-set-group">'
                  + '<label class="pet-set-row">'
                    + '<span class="pet-set-copy"><strong>自动朗读 AI 回复</strong>'
                    + '<span class="pet-set-hint">复用宿主语音播放器；同一条消息不会重复朗读。</span></span>'
                    + '<input type="checkbox" data-role="tts">'
                  + '</label>'
                  + '<label class="pet-set-row">'
                    + '<span class="pet-set-copy"><strong>主动搭话</strong>'
                    + '<span class="pet-set-hint">纯随机间隔截屏；AI 会结合最近对话决定要不要开口。</span></span>'
                    + '<input type="checkbox" data-role="proactive">'
                  + '</label>'
                  + '<label class="pet-set-row pet-set-row-sub">'
                    + '<span class="pet-set-copy"><strong>限制模式</strong>'
                    + '<span class="pet-set-hint">降低频率到约 60–180 分钟一次。</span></span>'
                    + '<input type="checkbox" data-role="restricted">'
                  + '</label>'
                  + '<div class="pet-set-tip pet-set-tts-tip" data-role="ttsTip"></div>'
                + '</div>'
                + '<div class="pet-set-group">'
                  + '<div class="pet-set-head">'
                    + '<span class="pet-set-copy"><strong>听（语音输入）</strong>'
                    + '<span class="pet-set-hint">需先在宿主语音设置中配置 ASR。</span></span>'
                    + '<button type="button" class="pet-set-btn" data-role="voice">开始说话</button>'
                  + '</div>'
                  + '<div class="pet-set-tip pet-set-voice-tip" data-role="voiceTip"></div>'
                + '</div>'
                + '<div class="pet-set-group">'
                  + '<div class="pet-set-head">'
                    + '<span class="pet-set-copy"><strong>绑定的对话</strong>'
                    + '<span class="pet-set-hint">聊天和主动搭话从这段对话取上下文；不绑定则跟随主界面当前对话。</span></span>'
                    + '<button type="button" class="pet-set-btn pet-set-btn-ghost" data-role="bind">绑定</button>'
                  + '</div>'
                  + '<div class="pet-set-body"><select class="pet-set-select" data-role="bindSelect"></select></div>'
                  + '<div class="pet-set-tip" data-role="bindTip"></div>'
                + '</div>'
                + '<div class="pet-set-group">'
                  + '<label class="pet-set-row">'
                    + '<span class="pet-set-copy"><strong>Live2D 模型</strong>'
                    + '<span class="pet-set-hint">用 live2d-models 插件里的模型替换静态立绘。</span></span>'
                    + '<input type="checkbox" data-role="live2d">'
                  + '</label>'
                  + '<div class="pet-set-body"><select class="pet-set-select" data-role="live2dModel"></select></div>'
                  + '<div class="pet-set-tip" data-role="live2dTip"></div>'
                + '</div>'
                + '<div class="pet-set-actions">'
                  + '<button type="button" class="pet-set-btn pet-set-btn-ghost" data-role="now">立即搭话一次</button>'
                  + '<span class="pet-set-status" data-role="status"></span>'
                + '</div>'
                + '<div class="pet-set-foot">主动搭话会截屏，截图只发给你自己配置的 AI 供应商；AI 选择不搭话时不会写入对话。首次开启或刚安装后需重启一次应用使截屏接口生效。</div>';
            container.appendChild(wrap);

            const ttsCb = wrap.querySelector('[data-role="tts"]');
            const ttsTip = wrap.querySelector('[data-role="ttsTip"]');
            const proCb = wrap.querySelector('[data-role="proactive"]');
            const restrictedCb = wrap.querySelector('[data-role="restricted"]');
            const voiceBtn = wrap.querySelector('[data-role="voice"]');
            const voiceTip = wrap.querySelector('[data-role="voiceTip"]');
            const bindSelect = wrap.querySelector('[data-role="bindSelect"]');
            const bindBtn = wrap.querySelector('[data-role="bind"]');
            const bindTip = wrap.querySelector('[data-role="bindTip"]');
            const live2dCb = wrap.querySelector('[data-role="live2d"]');
            const live2dModelSel = wrap.querySelector('[data-role="live2dModel"]');
            const live2dTip = wrap.querySelector('[data-role="live2dTip"]');
            const nowBtn = wrap.querySelector('[data-role="now"]');
            const statusEl = wrap.querySelector('[data-role="status"]');
            if (!ttsCb || !proCb || !restrictedCb || !nowBtn || !statusEl) return;
            live2dControls = { cb: live2dCb, sel: live2dModelSel, tip: live2dTip };

            const setStatus = (text) => { statusEl.textContent = text || ''; };
            let syncing = false;
            settingsSync = () => {
                syncing = true;
                try {
                    ttsCb.checked = isTtsEnabled();
                    proCb.checked = isProactive();
                    restrictedCb.checked = isRestricted();
                    if (!proactiveBusy) {
                        nowBtn.disabled = false;
                        nowBtn.textContent = '立即搭话一次';
                    }
                    if (ttsTip) {
                        const ttsConfigured = typeof host.speechConfigured === 'function' && host.speechConfigured();
                        ttsTip.textContent = ttsConfigured ? '' : '提示：宿主还没配置语音合成供应商，可在宿主语音设置里配好 TTS 后使用朗读。';
                    }
                    if (voiceBtn) {
                        const vs = currentVoiceState();
                        const listening = vs === 'listening' || vs === 'paused';
                        voiceBtn.textContent = listening ? '结束说话并发送' : '开始说话';
                        voiceBtn.classList.toggle('is-listening', listening);
                    }
                    if (voiceTip) {
                        let voiceConfigured = false;
                        try { voiceConfigured = typeof host.dictationConfigured === 'function' && host.dictationConfigured(); } catch (e) { voiceConfigured = false; }
                        voiceTip.textContent = voiceConfigured
                            ? '按 Alt+V 或点上面的按钮开始说话，再按一次结束并发送；识别结果会直接发进当前对话。'
                            : '还没配置语音识别（ASR）：请先到宿主语音设置里配好语音识别，才能用「听」和 Alt+V 说话。';
                    }
                    if (bindSelect && bindBtn) {
                        const canBind = typeof host.listConversations === 'function' && typeof host.getMessagesFor === 'function';
                        const summaries = canBind ? conversationSummaries() : [];
                        const bound = canBind ? boundConversationInfo() : null;
                        if (boundConversationId() && !bound) set('boundConversationId', '');
                        const sig = summaries.map((c) => c.id + '::' + c.title).join('||');
                        if (bindSelect.dataset.sig !== sig) {
                            bindSelect.innerHTML = '<option value="">跟随当前对话</option>'
                                + summaries.map((c) => '<option value="' + escapeAttr(c.id) + '">' + escapeAttr(c.title) + '</option>').join('');
                            bindSelect.dataset.sig = sig;
                        }
                        bindSelect.value = bound ? bound.id : '';
                        bindSelect.disabled = !canBind || !summaries.length;
                        bindBtn.disabled = !canBind || !summaries.length;
                        if (bindTip) {
                            bindTip.textContent = !canBind
                                ? '当前应用版本不支持绑定对话。'
                                : (bound ? '当前绑定：' + bound.title : '跟随主界面当前对话。');
                        }
                    }
                    refreshLive2dControls();
                    void live2dModels().then(() => refreshLive2dControls());
                } finally {
                    syncing = false;
                }
            };

            ttsCb.addEventListener('change', () => {
                if (syncing) return;
                setTtsEnabled(ttsCb.checked);
                setStatus(ttsCb.checked ? '已开启自动朗读。' : '已关闭自动朗读。');
            });
            proCb.addEventListener('change', () => {
                if (syncing) return;
                setProactive(proCb.checked, false);
                setStatus(proCb.checked ? '主动搭话已开启，将按纯随机间隔触发。' : '主动搭话已关闭。');
            });
            restrictedCb.addEventListener('change', () => {
                if (syncing) return;
                setRestricted(restrictedCb.checked);
                setStatus(restrictedCb.checked ? '限制模式已开启，下一次搭话会按更低频率重新排期。' : '限制模式已关闭，下一次搭话会按普通随机频率重新排期。');
            });
            if (voiceBtn) voiceBtn.addEventListener('click', () => {
                if (syncing) return;
                startVoice();
                settingsSync();
            });
            if (bindBtn && bindSelect) bindBtn.addEventListener('click', () => {
                if (syncing) return;
                const target = String(bindSelect.value || '');
                setBoundConversation(target);
                const info = target ? conversationSummaries().find((c) => c.id === target) : null;
                setStatus(info
                    ? '已绑定到「' + info.title + '」，桌宠只从这段对话取上下文。'
                    : '已恢复跟随主界面当前对话。');
            });
            if (live2dCb) live2dCb.addEventListener('change', () => {
                if (syncing) return;
                set('petLive2d', live2dCb.checked);
                if (!live2dCb.checked) {
                    destroyLive2dViewer();
                    setStatus('已切回静态立绘。');
                } else {
                    setStatus('正在加载 Live2D 模型…');
                }
                refreshLive2dControls();
                void applyLive2d();
                pushSettingsToDesk();
            });
            if (live2dModelSel) live2dModelSel.addEventListener('change', () => {
                if (syncing) return;
                const name = String(live2dModelSel.value || '');
                set('petLive2dModel', name);
                if (name) set('petLive2d', true);
                refreshLive2dControls();
                setStatus(name ? '已选择模型「' + name + '」，正在加载…' : '请选择一个模型。');
                void applyLive2d();
                pushSettingsToDesk();
            });
            nowBtn.addEventListener('click', async () => {
                if (nowBtn.disabled || proactiveBusy) return;
                nowBtn.disabled = true;
                nowBtn.textContent = '正在准备搭话…';
                setStatus('正在抓取屏幕画面并交给 AI 判断，请稍候…');
                try {
                    const r = await proactiveOnce();
                    if (!enabled) return;
                    if (r && r.sent) setStatus('已发送一次搭话，伊蕾娜的回复会显示在桌宠气泡里。');
                    else if (r && r.skipped === 'aborted') setStatus('本次搭话已取消。');
                    else if (r && r.skipped === 'busy') setStatus('上一次搭话还在进行中，请稍候。');
                    else if (r && (r.skipped === 'ai-silent' || r.skipped === 'empty')) setStatus('伊蕾娜看了看上下文，决定这次不搭话。');
                    else setStatus((r && r.reason) || '这次没有搭成，请稍后再试。');
                } catch (e) {
                    setStatus('主动搭话出错：' + String((e && e.message) || e));
                } finally {
                    if (nowBtn.isConnected !== false) {
                        nowBtn.disabled = false;
                        nowBtn.textContent = '立即搭话一次';
                    }
                }
            });

            settingsSync();
        }

        /** 收起桌宠并同步关插件开关：优先交宿主统一停用（由它回调 setEnabled(false) 收尾），全局接口不可用时本地兜底。 */
        function collapseAndSyncOff() {
            let delegated = false;
            try {
                if (window.ElainaMods && typeof window.ElainaMods.setEnabled === 'function') {
                    delegated = true;
                    const p = window.ElainaMods.setEnabled(MOD_ID, false);
                    if (p && typeof p.then === 'function') {
                        p.then((ok) => { if (ok === false) setEnabled(false); }).catch(() => setEnabled(false));
                    } else {
                        setEnabled(false);
                    }
                }
            } catch (e) { delegated = false; }
            if (!delegated) setEnabled(false);
            host.log('桌宠已收起');
        }

        function closePipWindow() {
            if (!pipWin) return;
            const w = pipWin;
            pipWin = null;
            returningToPage = true;
            try { w.close(); } catch (e) { /* 已在关闭中 */ }
        }

        function backToPage() {
            closePipWindow();
        }

        /** 浮出为浏览器置顶小窗；无用户手势时浏览器会拒绝 requestWindow，静默留在应用内浮层。 */
        async function toDesktop(opts) {
            if (!enabled || !pipSupported || pipWin || !root) return;
            const fromClick = Boolean(opts && opts.fromClick);
            try {
                const w = await documentPictureInPicture.requestWindow({ width: 340, height: 470 });
                if (!enabled || !root) {
                    try { w.close(); } catch (e) { /* 忽略 */ }
                    return;
                }
                const doc = w.document;
                doc.title = '伊蕾娜 · 桌宠';
                doc.body.style.cssText = 'margin:0;overflow:hidden;height:100vh;'
                    + 'font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;'
                    + 'background:linear-gradient(180deg,#eef0ff,#e4e6f7)';
                // 另一个文档不会共享主页面的样式表链接，需单独挂一份插件样式表。
                const link = doc.createElement('link');
                link.rel = 'stylesheet';
                link.href = host.assetUrl('style.css');
                doc.head.appendChild(link);
                root.classList.add('pet-desktop');
                doc.body.appendChild(root);
                if (live2dViewer) live2dViewer.attachPointer(doc);
                const onPipKey = (ev) => onVoiceShortcut(ev);
                doc.addEventListener('keydown', onPipKey, true);
                w.addEventListener('pagehide', () => {
                    try { doc.removeEventListener('keydown', onPipKey, true); } catch (e) { /* 忽略 */ }
                    onPipHidden();
                });
                pipWin = w;
                returningToPage = false;
                host.log('桌宠已浮出为桌面置顶小窗');
            } catch (e) {
                if (fromClick) host.warn('置顶小窗打开失败：' + ((e && e.message) || e));
            }
        }

        function onPipHidden() {
            const wasReturning = returningToPage;
            pipWin = null;
            returningToPage = false;
            if (!root) return;
            root.classList.remove('pet-desktop');
            if (!enabled) {
                // 停用流程中触发的小窗销毁只负责把 root 摘出文档，不能再触发收起回调形成循环。
                try { root.remove(); } catch (e) { /* 忽略 */ }
                root.style.display = 'none';
                return;
            }
            try { document.body.appendChild(root); } catch (e) { /* 主页面也在卸载 */ }
            if (live2dViewer) live2dViewer.attachPointer(window);
            if (!wasReturning) collapseAndSyncOff();
        }

        // 原生透明桌宠（桌面壳）

        function lastAiText() {
            try {
                const msgs = petMessages()
                    .filter((m) => m && m.text && m.role !== 'system' && m.role !== 'user' && !isProactivePrompt(m));
                for (let i = msgs.length - 1; i >= 0; i--) {
                    const t = cleanVisibleText(msgs[i].text);
                    if (t) return t;
                }
                return '';
            } catch (e) { return ''; }
        }

        function openNative() {
            const dw = host.desktopWindow;
            if (!dw || !nativeAvailable()) return false;
            if (nativePet) return true;
            if (!deskChan) {
                try { deskChan = new BroadcastChannel(CH_NAME); } catch (e) { return false; }
                deskChan.onmessage = (ev) => {
                    const d = ev.data || {};
                    if (d.type === 'hello') {
                        deskChan.postMessage({
                            type: 'init', emotions: emotionMap(), emotion: curEmotion,
                            bubble: lastAiText(), proactive: isProactive(), settings: petSettings(),
                            voice: currentVoiceState(), live2d: live2dPayload(),
                        });
                    } else if (d.type === 'close-request') {
                        try { dw.close(MOD_ID); } catch (e) { /* 忽略 */ }
                    } else if (d.type === 'focus-request') {
                        try { dw.focusMain(); } catch (e) { /* 忽略 */ }
                    } else if (d.type === 'settings-request') {
                        pushSettingsToDesk();
                        try { deskChan.postMessage({ type: 'show-settings', settings: petSettings() }); } catch (e) { /* 忽略 */ }
                    } else if (d.type === 'settings-set') {
                        const cfg = d.settings || {};
                        if (cfg.restricted != null) set('proactiveRestricted', toBool(cfg.restricted, false));
                        if (cfg.tts != null) set('petTts', toBool(cfg.tts, true));
                        if (isProactive()) scheduleNextProactive();
                        paintProactiveBtn();
                        pushSettingsToDesk();
                        refreshSettingsPanel();
                    } else if (d.type === 'voice-toggle') {
                        startVoice();
                    } else if (d.type === 'bind-current') {
                        bindCurrentConversation();
                    } else if (d.type === 'chat-send') {
                        const text = String(d.text || '').trim();
                        if (!text) return;
                        if (!host.getConversation()) {
                            addBubble('还没有对话呢，先开一个对话我才能跟你说话～', 'ai');
                        } else if (!host.sendUserMessage(text)) {
                            addBubble('发送失败：对话可能已经不在了', 'ai');
                        }
                    } else if (d.type === 'proactive-toggle') {
                        void toggleProactiveFromMenu();
                    }
                };
            }
            const opened = dw.open({
                id: MOD_ID,
                url: new URL(host.assetUrl('overlay.html'), location.href).href,
                width: 300,
                height: 400,
            });
            if (!opened) return false;
            nativePet = true;
            if (typeof dw.onClosed === 'function' && !offNativeClosed) {
                offNativeClosed = dw.onClosed((id) => {
                    if (id !== MOD_ID) return;
                    collapseAndSyncOff();
                });
            }
            // 原生桌宠在场时隐藏应用内浮层避免双份人物，轮询继续驱动透明页转发。
            if (root) root.style.display = 'none';
            host.log('桌宠已浮出为透明置顶窗');
            return true;
        }

        async function toggleProactiveFromMenu() {
            const next = !isProactive();
            if (!next) { setProactive(false, false); return; }
            const r = await setProactive(true, true);
            if (r && (r.skipped === 'no-screenshot' || r.skipped === 'needs-restart' || r.skipped === 'unsupported')) {
                setProactive(false, false);
            }
        }

        /** 摘掉原生桌宠的状态、订阅与通道并请求壳关窗。幂等。 */
        function closeNativeChannel() {
            nativePet = false;
            if (offNativeClosed) { try { offNativeClosed(); } catch (e) { /* 忽略 */ } offNativeClosed = null; }
            if (deskChan) {
                deskChan.onmessage = null;
                try { deskChan.close(); } catch (e) { /* 忽略 */ }
                deskChan = null;
            }
            try {
                if (host.desktopWindow && typeof host.desktopWindow.available === 'function' && host.desktopWindow.available()) {
                    host.desktopWindow.close(MOD_ID);
                }
            } catch (e) { /* 忽略 */ }
        }

        // 开关与生命周期

        function open() {
            build();
            if (root.parentNode !== document.body) {
                document.body.appendChild(root);
            }
            root.classList.remove('pet-desktop');
            root.style.display = 'block';

            // 铺最近几条可见文本历史；lastMsgKey 对齐到最新一条，铺历史本身不触发朗读。
            const raw = petMessages().filter((m) => m && m.text && m.role !== 'system');
            const history = raw.map((m) => ({ m: m, text: cleanVisibleText(m.text) }))
                .filter((x) => x.text && !isProactivePrompt(x.m)).slice(-4);
            bubbleEl.innerHTML = '';
            if (!history.length) {
                addBubble('你好呀，我是伊蕾娜～', 'ai');
            } else {
                for (const item of history) addBubble(item.text, item.m.role === 'user' ? 'me' : 'ai');
            }
            if (raw.length) {
                const last = raw[raw.length - 1];
                lastMsgKey = msgKey(last);
                lastMsgKeyInit = true;
                setEmotion(last.role !== 'user' ? emotionFrom(cleanVisibleText(last.text) || last.text) : 'calm');
            } else {
                lastMsgKey = '';
                lastMsgKeyInit = true;
            }

            if (pollTimer) clearInterval(pollTimer);
            pollTimer = setInterval(() => {
                if (!enabled || !root) return;
                try { syncFromState(); } catch (e) { /* 忽略 */ }
            }, 700);

            attachVoiceListener();
            if (isProactive()) setProactive(true, false);

            // 原生透明窗不需要用户手势；纯浏览器 PiP 无手势被拒时由 toDesktop 静默留在浮层。
            if (!openNative() && pipSupported) void toDesktop();
            void applyLive2d();
        }

        function close() {
            closePipWindow();
            closeNativeChannel();
            destroyLive2dViewer();
            detachVoiceListener();
            if (shotAbort) {
                try { shotAbort.abort(); } catch (e) { /* 忽略 */ }
                shotAbort = null;
            }
            stopSpeechSafe();
            if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
            if (emoTimer) { clearTimeout(emoTimer); emoTimer = null; }
            if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
            dragState = null;
            if (root) {
                root.style.display = 'none';
                try { root.remove(); } catch (e) { /* 忽略 */ }
            }
            refreshSettingsPanel();
        }

        function start() {
            if (enabled) return;
            enabled = true;
            try { open(); } catch (e) {
                host.warn('桌宠界面启动失败：' + ((e && e.message) || e));
            }
        }

        function stop() {
            enabled = false;
            try { close(); } catch (e) { host.warn('桌宠关闭清理异常：' + ((e && e.message) || e)); }
        }

        function setEnabled(on) {
            if (on) start(); else stop();
        }

        function onDomReady() {
            document.removeEventListener('DOMContentLoaded', onDomReady);
            start();
        }

        host.slot('settings.modal', {
            id: MOD_ID,
            label: '桌宠',
            title: '桌宠',
            render(container) { renderSettingsPanel(container); },
            onOpen() { refreshSettingsPanel(); },
        });

        // 加载器只在「正常停用后重新启用」调 setEnabled(true)，首次装载在此启动一次；start/stop 内部幂等。
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onDomReady);
        else start();
        host.log('已就绪（立绘经 host.require 取自 elaina-avatar，语音走宿主接口）');

        return {
            setEnabled,
            isOpen: () => Boolean(enabled && (nativePet || (root && root.style.display !== 'none'))),
            toggle: () => setEnabled(!enabled),
            onReply: (text) => {
                if (!enabled) return;
                addBubble(text, 'ai');
                setEmotion(emotionFrom(text));
            },
            showTip: (text) => {
                if (!enabled) return;
                addBubble(text, 'ai');
            },
            setEmotion,
            proactiveNow: () => proactiveOnce(),
            setProactive,
            isProactive,
        };
    });
})();
