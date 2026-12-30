// Galgame 界面（mod）：剧情层（场景背景 + 立绘 + 打字机对话框）与情景演绎舞台，与主界面共用同一份对话数据。
// 前置由 manifest.after 保证（elaina-avatar / scene-backgrounds / live2d-models）；资源与舞台接口都在运行期动态取，不挂私有全局名。
(function () {
    'use strict';

    const MOD_ID = 'galgame';

    window.ElainaMods.register(MOD_ID, function (host) {
        const FX_MODES = ['auto', 'none', 'star', 'snow', 'rain', 'petal'];

        function sceneBgApi() {
            try {
                const r = typeof host.require === 'function' ? host.require('scene-backgrounds') : null;
                return (r && r.ok && r.api) ? r.api : null;
            } catch (e) { return null; }
        }
        function avatarApi() {
            try {
                const r = typeof host.require === 'function' ? host.require('elaina-avatar') : null;
                return (r && r.ok && r.api && typeof r.api.src === 'function') ? r.api : null;
            } catch (e) { return null; }
        }
        // 背景清单动态取自 scene-backgrounds，资源包更新图片后清单跟着变，不写死条目。
        function bgList() {
            const api = sceneBgApi();
            if (!api || typeof api.list !== 'function') return [];
            try {
                return (api.list() || []).map((s) => ({
                    file: String((s && s.file) || ''),
                    label: String((s && (s.label || s.file)) || ''),
                    url: String((s && s.url) || ''),
                })).filter((b) => b.file);
            } catch (e) { return []; }
        }
        function bgFiles() { return bgList().map((b) => b.file); }
        function bgUrl(name) {
            const api = sceneBgApi();
            if (!api || typeof api.url !== 'function' || !name) return '';
            try { return api.url(name) || ''; } catch (e) { return ''; }
        }
        function avatarSrc(key) {
            const api = avatarApi();
            if (!api) return '';
            try { return api.src(key) || ''; } catch (e) { return ''; }
        }

        // 偏好走 host.storage：存原生布尔/数字，读取时兼容已有的 '1'/'0' 字符串。
        function get(k, d) {
            try { const v = host.storage.get(k, d); return v === undefined ? d : v; } catch (e) { return d; }
        }
        function set(k, v) {
            try { host.storage.set(k, v); } catch (e) { /* 忽略 */ }
        }
        function boolOpt(k, d) {
            const v = get(k, d);
            if (v === true || v === '1' || v === 1) return true;
            if (v === false || v === '0' || v === 0) return false;
            return Boolean(d);
        }

        let layer = null, sceneEl = null, fxCanvas = null, avatar = null;
        let nameEl = null, textEl = null, dialog = null, input = null, infoEl = null;
        let shownCount = 0;
        let typeTimer = null, typing = false, lastMsgKey = '';
        let pollTimer = null;
        let fxParticles = [], fxRaf = null, fxMode = 'none', fxResizeBound = false;
        let tipEl = null, tipTimer = null;
        let enabled = false;          // 剧情层是否展开（只影响界面与 <scene> 提示词）
        let pluginRunning = false;    // 插件是否处于启用生命周期
        let scenario = null;

        function avatarEmotionFrom(text) {
            const api = avatarApi();
            if (api && typeof api.fromText === 'function') {
                try { return api.fromText(text); } catch (e) { /* 回落 */ }
            }
            return null;
        }
        function setEmotion(k) {
            if (!avatar) return;
            const api = avatarApi();
            const list = (api && Array.isArray(api.EMOTIONS) && api.EMOTIONS.length) ? api.EMOTIONS : ['calm'];
            const key = list.indexOf(k) >= 0 ? k : 'calm';
            const src = avatarSrc(key);
            if (!src || avatar.getAttribute('src') === src) return;
            avatar.setAttribute('src', src);
            avatar.classList.remove('emo-swap');
            void avatar.offsetWidth;   // 强制重排，让切换动画能重播
            avatar.classList.add('emo-swap');
        }

        function on(el, ev, fn) {
            if (el && typeof el.addEventListener === 'function') el.addEventListener(ev, fn);
        }

        function visibleMessages() {
            const msgs = host.getMessages() || [];
            return msgs.filter((m) => m && m.text && m.role !== 'system');
        }
        function msgKey(m) { return m ? (m.id + ':' + (m.text || '').length) : ''; }

        // 剧情层 DOM 首次打开时才创建，插件启用本身不往 body 塞隐藏层。
        function build() {
            if (layer) return;
            layer = document.createElement('div');
            layer.id = 'galgameLayer';
            layer.innerHTML =
                '<div id="ggScene" class="scene-dusk">' +
                  '<div class="bgA" style="position:absolute;inset:0;background-size:cover;background-position:center;transition:opacity .8s ease"></div>' +
                  '<div class="bgB" style="position:absolute;inset:0;background-size:cover;background-position:center;transition:opacity .8s ease"></div>' +
                  '<canvas id="ggFx"></canvas><div class="vignette"></div>' +
                '</div>' +
                '<div id="ggStage"><img id="ggAvatar" src="' + avatarSrc('calm') + '" alt="伊蕾娜"></div>' +
                '<div id="ggInfo">伊蕾娜 · 魔女之旅</div>' +
                '<div id="ggMenu">' +
                  '<button class="gg-btn" id="ggSettings" type="button">⚙ 设置</button>' +
                  '<button class="gg-btn" id="ggSpeech" type="button">🎤 语音</button>' +
                  '<button class="gg-btn" id="ggExit" type="button">✕ 退出 Galgame</button>' +
                '</div>' +
                '<div id="ggDialogWrap"><div id="ggDialog">' +
                  '<div id="ggName">伊蕾娜</div>' +
                  '<div id="ggText"></div>' +
                  '<div id="ggInputRow"><input id="ggInput" type="text" placeholder="和伊蕾娜说点什么…（回车发送）" autocomplete="off">' +
                  '<button id="ggSend" type="button">➤</button></div>' +
                '</div></div>';
            document.body.appendChild(layer);

            avatar = layer.querySelector('#ggAvatar');
            nameEl = layer.querySelector('#ggName');
            textEl = layer.querySelector('#ggText');
            dialog = layer.querySelector('#ggDialog');
            input = layer.querySelector('#ggInput');
            infoEl = layer.querySelector('#ggInfo');
            sceneEl = layer.querySelector('#ggScene');
            fxCanvas = layer.querySelector('#ggFx');

            on(dialog, 'click', (ev) => {
                if (ev.target && typeof ev.target.closest === 'function' && ev.target.closest('#ggInputRow')) return;
                if (typing) { finishTyping(); return; }
                nextHistory();
            });
            // 退出按钮只收起剧情层回到主界面；插件总开关只由「设置 → 插件」管理。
            on(layer.querySelector('#ggExit'), 'click', (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                close();
            });
            on(layer.querySelector('#ggSettings'), 'click', (ev) => {
                ev.stopPropagation();
                close();
                try {
                    if (window.ElainaMods && typeof window.ElainaMods.openModSettings === 'function') {
                        window.ElainaMods.openModSettings(MOD_ID);
                    }
                } catch (e) { /* 忽略 */ }
            });
            on(layer.querySelector('#ggSpeech'), 'click', (ev) => { ev.stopPropagation(); startVoice(); });
            on(layer.querySelector('#ggSend'), 'click', (ev) => { ev.stopPropagation(); send(); });
            on(input, 'keydown', (ev) => {
                if (ev.key === 'Enter') { ev.stopPropagation(); send(); }
            });
            on(input, 'click', (ev) => ev.stopPropagation());
            const inputRow = layer.querySelector('#ggInputRow');
            if (inputRow) inputRow.classList.add('show');
            applyOptions();
        }

        function autoFxFor(name) {
            if (/night/.test(name)) return 'star';
            if (/snow/.test(name)) return 'snow';
            if (/rain/.test(name)) return 'rain';
            if (/flashback/.test(name)) return 'star';
            return 'none';
        }
        function resizeFxCanvas() {
            try {
                if (!fxCanvas) return;
                fxCanvas.width = fxCanvas.clientWidth || window.innerWidth;
                fxCanvas.height = fxCanvas.clientHeight || window.innerHeight;
            } catch (e) { /* 忽略 */ }
        }
        function bindFxResize() {
            if (!fxResizeBound && typeof window.addEventListener === 'function') {
                fxResizeBound = true;
                window.addEventListener('resize', resizeFxCanvas);
            }
        }
        function stopFx() {
            fxMode = 'none';
            if (fxRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(fxRaf);
            fxRaf = null;
            fxParticles = [];
            if (fxResizeBound && typeof window.removeEventListener === 'function') {
                window.removeEventListener('resize', resizeFxCanvas);
            }
            fxResizeBound = false;
            if (fxCanvas && typeof fxCanvas.getContext === 'function') {
                const ctx = fxCanvas.getContext('2d');
                if (ctx) ctx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
            }
        }
        function fxInit(mode) {
            fxMode = mode || 'none';
            if (!fxCanvas) return;
            if (fxRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(fxRaf);
            fxRaf = null;
            fxParticles = [];
            const ctx = fxCanvas.getContext('2d');
            if (!ctx) return;
            resizeFxCanvas();
            if (fxMode === 'none') { stopFx(); return; }
            bindFxResize();

            const W0 = fxCanvas.width, H0 = fxCanvas.height;
            const count = fxMode === 'star' ? 140 : fxMode === 'rain' ? 180 : fxMode === 'snow' ? 150 : 60;
            for (let i = 0; i < count; i++) {
                fxParticles.push({
                    x: Math.random() * W0, y: Math.random() * H0,
                    r: fxMode === 'petal' ? 4 + Math.random() * 5 : fxMode === 'rain' ? 1 : fxMode === 'snow' ? 1.4 + Math.random() * 2.4 : 0.6 + Math.random() * 1.6,
                    vx: (fxMode === 'petal' || fxMode === 'snow') ? -0.5 - Math.random() * 0.6 : fxMode === 'rain' ? -0.6 : 0,
                    vy: fxMode === 'petal' ? 0.5 + Math.random() * 0.7 : fxMode === 'rain' ? 8 + Math.random() * 6 : fxMode === 'snow' ? 0.7 + Math.random() * 1.1 : 0,
                    a: fxMode === 'star' ? 0.35 + Math.random() * 0.65 : fxMode === 'snow' ? 0.5 + Math.random() * 0.5 : 0.5 + Math.random() * 0.4,
                    tw: Math.random() * Math.PI * 2,
                    hue: fxMode === 'petal' ? 340 + Math.random() * 20 : 0,
                });
            }
            function frame() {
                if (!fxCanvas || fxMode === 'none' || !enabled || !layer || !layer.classList.contains('on')) {
                    fxRaf = null;
                    return;
                }
                const c2 = fxCanvas.getContext('2d');
                if (!c2) { fxRaf = null; return; }
                const w = fxCanvas.width, h = fxCanvas.height;
                c2.clearRect(0, 0, w, h);
                fxParticles.forEach((p) => {
                    p.x += p.vx; p.y += p.vy; p.tw += 0.05;
                    if (fxMode === 'rain') {
                        c2.strokeStyle = 'rgba(190,215,255,' + (p.a * 0.55) + ')';
                        c2.lineWidth = p.r;
                        c2.beginPath(); c2.moveTo(p.x, p.y); c2.lineTo(p.x + p.vx * 1.6, p.y + p.vy * 0.6); c2.stroke();
                    } else if (fxMode === 'snow') {
                        c2.fillStyle = 'rgba(255,255,255,' + p.a + ')';
                        c2.beginPath(); c2.arc(p.x, p.y, p.r, 0, Math.PI * 2); c2.fill();
                    } else if (fxMode === 'petal') {
                        c2.fillStyle = 'hsla(' + p.hue + ',85%,82%,' + p.a + ')';
                        c2.beginPath(); c2.ellipse(p.x, p.y, p.r, p.r * 0.62, p.tw, 0, Math.PI * 2); c2.fill();
                    } else {
                        const al = p.a * (0.6 + 0.4 * Math.sin(p.tw));
                        c2.fillStyle = 'rgba(255,255,255,' + al + ')';
                        c2.beginPath(); c2.arc(p.x, p.y, p.r, 0, Math.PI * 2); c2.fill();
                    }
                    if (p.y > h + 20) { p.y = -20; p.x = Math.random() * w; }
                    if (p.y < -20 && fxMode === 'rain') p.y = h + 20;
                    if (p.x < -20) p.x = w + 20;
                });
                fxRaf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : null;
            }
            frame();
        }

        function applyOptions() {
            if (!layer) return;
            if (sceneEl) {
                let sc = get('scene', '');
                const files = bgFiles();
                if (files.indexOf(sc) < 0) sc = files[0] || '';
                const layerA = sceneEl.querySelector('.bgA'), layerB = sceneEl.querySelector('.bgB');
                if (layerA && layerB) {
                    const cur = sceneEl.getAttribute('data-bg') || '';
                    if (cur !== sc) {
                        const topIsA = sceneEl.getAttribute('data-top') === 'a';
                        const top = topIsA ? layerB : layerA;
                        const bottom = topIsA ? layerA : layerB;
                        const u = bgUrl(sc);
                        top.style.backgroundImage = u ? ('url("' + u + '")') : 'none';
                        top.style.opacity = '1';
                        bottom.style.opacity = '0';
                        sceneEl.setAttribute('data-top', topIsA ? 'b' : 'a');
                        sceneEl.setAttribute('data-bg', sc);
                    }
                }
            }
            let fx = get('fx', 'auto');
            const curBg = (sceneEl && sceneEl.getAttribute('data-bg')) || bgFiles()[0] || '';
            if (fx === 'auto') fx = autoFxFor(curBg);
            if (FX_MODES.indexOf(fx) < 0) fx = 'none';
            if (enabled) fxInit(fx);

            const alphaNum = Number(get('alpha', 0.62));
            const alpha = Number.isFinite(alphaNum) && alphaNum > 0 ? alphaNum : 0.62;
            layer.style.setProperty('--gg-alpha', String(alpha));
            let scale = Number(get('scale', 1));
            if (!Number.isFinite(scale) || scale <= 0) scale = 1;
            if (scale < 0.6) scale = 0.6;
            if (scale > 1.6) scale = 1.6;
            if (avatar) {
                const isPhone = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 560px)').matches;
                const baseH = isPhone ? 118 : 100;
                const baseW = isPhone ? 104 : 68;
                try {
                    avatar.style.setProperty('max-height', (baseH * scale).toFixed(1) + '%', 'important');
                    avatar.style.setProperty('max-width', (baseW * scale).toFixed(1) + '%', 'important');
                } catch (e) { /* 忽略 */ }
            }
        }

        function renderMsg(m, animate) {
            if (!textEl || !nameEl || !dialog) return;
            const who = m.role === 'user' ? 'me' : 'ai';
            nameEl.textContent = who === 'me' ? '你' : '伊蕾娜';
            nameEl.classList.toggle('me', who === 'me');
            const html = host.renderText(m.text);
            if (animate) typewrite(html);
            else { textEl.innerHTML = html; typing = false; dialog.classList.add('ready'); }
            setEmotion(who === 'ai' ? avatarEmotionFrom(m.text) : 'calm');
        }
        function clearTypeTimer() {
            if (typeTimer) { clearInterval(typeTimer); typeTimer = null; }
        }
        function typewrite(html) {
            if (!textEl || !dialog) return;
            const speed = Number(get('speed', 24)) || 24;
            clearTypeTimer();
            typing = true;
            dialog.classList.remove('ready');
            textEl.innerHTML = '';
            // 按纯文本逐字推进，但每帧走 Markdown 渲染，避免打字中途露出源码符号
            const probe = document.createElement('div');
            probe.innerHTML = html;
            const plain = probe.textContent || '';
            let i = 0;
            typeTimer = setInterval(() => {
                i += 2;
                const partial = plain.slice(0, i);
                try { textEl.innerHTML = host.renderText(partial); }
                catch (e) { textEl.textContent = partial; }
                if (i >= plain.length) finishTyping(html);
            }, Math.max(8, speed));
        }
        function finishTyping(html) {
            clearTypeTimer();
            if (!textEl || !dialog) return;
            const list = visibleMessages();
            const last = list[list.length - 1];
            if (last) textEl.innerHTML = host.renderText(last.text);
            else if (html) textEl.innerHTML = html;
            typing = false;
            dialog.classList.add('ready');
        }
        function nextHistory() {
            if (!textEl || !nameEl) return;
            const list = visibleMessages();
            if (!list.length) {
                textEl.textContent = '（还没有对话，输入一句话开始吧）';
                nameEl.textContent = '伊蕾娜';
                return;
            }
            if (shownCount < list.length) { renderMsg(list[shownCount], true); shownCount++; }
            else renderMsg(list[list.length - 1], true);
        }
        function syncFromState(force) {
            const list = visibleMessages();
            if (!list.length) return;
            const last = list[list.length - 1];
            const key = msgKey(last);
            if (!force && key === lastMsgKey) return;
            lastMsgKey = key;
            if (last.role !== 'user') applySceneFromText(last.text);
            renderMsg(last, true);
            shownCount = list.length;
            const c = host.getConversation();
            if (infoEl && c) infoEl.textContent = '伊蕾娜 · ' + (c.title || '当前对话');
        }

        function send() {
            const v = (input && input.value || '').trim();
            if (!v) return;
            input.value = '';
            if (!host.sendUserMessage(v)) showTip('发送失败：没有当前对话');
        }

        function startVoice() {
            try {
                const btn = document.querySelector('.conversation-mic-btn')
                    || document.querySelector('.initial-conversation-mic-btn')
                    || document.querySelector('[id*="mic" i]');
                if (btn) {
                    btn.click();
                    showTip('语音识别中…结果会出现在输入框，回车发送');
                    return;
                }
                showTip('未找到语音入口，请在主界面使用麦克风');
            } catch (e) { showTip('语音启动失败'); }
        }

        function showTip(msg) {
            if (!pluginRunning) return;
            if (!tipEl) {
                tipEl = document.createElement('div');
                tipEl.style.cssText = 'position:fixed;left:50%;bottom:200px;transform:translateX(-50%);z-index:2100;'
                    + 'padding:6px 14px;border-radius:999px;background:rgba(10,14,22,.85);color:#fff;font-size:12px;'
                    + 'opacity:0;transition:opacity .2s ease;pointer-events:none';
                document.body.appendChild(tipEl);
            }
            tipEl.textContent = msg;
            tipEl.style.opacity = '1';
            if (tipTimer) clearTimeout(tipTimer);
            tipTimer = setTimeout(() => { if (tipEl) tipEl.style.opacity = '0'; }, 2600);
        }

        // AI 自主选背景：先查简称别名，再交给 scene-backgrounds 的 pick。
        let sceneMapCache = null, sceneMapSig = '';
        function sceneAliases() {
            const list = bgList();
            const files = list.map((b) => b.file);
            const sig = files.join('|');
            if (sceneMapCache && sceneMapSig === sig) return sceneMapCache;
            const map = {};
            list.forEach((b) => {
                if (b.label) map[b.label] = b.file;
                map[b.file] = b.file;
                map[b.file.replace(/_/g, '')] = b.file;
            });
            const extra = {
                '咖啡': 'cafe', '咖啡店': 'cafe', '房间': 'room_day', '卧室·白天': 'room_day',
                '夜晚房间': 'room_night', '雪夜': 'street_snow_night', '雪街': 'snowy_street', '街道': 'street_dusk',
                '市场': 'market', '快餐': 'fastfood', '湖边': 'swan_lake', '湖': 'swan_lake', '公园': 'city_park',
                '街机': 'arcade', '游戏厅': 'arcade', '雪湖': 'lake_trail_snow', '栈道': 'lake_trail_snow',
            };
            for (const k in extra) {
                if (files.indexOf(extra[k]) >= 0 && !map[k]) map[k] = extra[k];
            }
            sceneMapCache = map;
            sceneMapSig = sig;
            return map;
        }
        function extractScene(text) {
            const m = String(text || '').match(/<scene>\s*([\s\S]*?)\s*<\/scene>/i);
            if (!m) return null;
            const raw = String(m[1]).trim();
            if (!raw) return null;
            const map = sceneAliases();
            if (map[raw]) return map[raw];
            const lower = raw.toLowerCase();
            if (map[lower]) return map[lower];
            const sb = sceneBgApi();
            if (sb && typeof sb.pick === 'function') {
                try {
                    const hit = sb.pick(raw);
                    if (hit && hit.file) return hit.file;
                } catch (e) { /* 继续走别名模糊匹配 */ }
            }
            for (const k in map) {
                if (k.length >= 2 && (raw.indexOf(k) >= 0 || k.indexOf(raw) >= 0)) return map[k];
            }
            return null;
        }
        function aiBgEnabled() { return boolOpt('aiBg', true); }
        function applySceneFromText(text) {
            if (!aiBgEnabled()) return false;
            const file = extractScene(text);
            if (!file) return false;
            if (get('scene', '') === file) return false;
            set('scene', file);
            applyOptions();
            const found = bgList().find((b) => b.file === file);
            const api = sceneBgApi();
            const label = (found && found.label) || (api && typeof api.label === 'function' ? api.label(file) : '') || file;
            showTip('场景切换：' + label);
            return true;
        }

        // 同插件 setPromptHint 是覆盖语义：剧情层 <scene> 说明与舞台表现指南在这里合成一次注入。
        function stageApi() {
            return (scenario && scenario.stage) || GalgameBridge.stage || null;
        }
        function syncSceneHint() {
            if (!pluginRunning) return;
            try {
                const parts = [];
                if (enabled && aiBgEnabled()) {
                    const list = bgList();
                    if (list.length) {
                        const names = list.map((b) => b.label || b.file).join('、');
                        parts.push(
                            '# 场景切换（内部指令，不要向用户解释）\n'
                            + '当前为 Galgame 界面，背景场景可由你决定。当剧情明显进入新的地点或时段时，'
                            + '请在回复的**最后单独一行**输出场景标记：<scene>场景名</scene>；'
                            + '如果场景没有变化，不要输出该标记，也不要在正文里提到它。\n'
                            + '可选场景名（必须从其中选择）：' + names + '。'
                        );
                    }
                }
                const l2d = stageApi();
                if (l2d && typeof l2d.promptHintText === 'function') {
                    const t = String(l2d.promptHintText() || '').trim();
                    if (t) parts.push(t);
                }
                if (parts.length) host.setPromptHint(parts.join('\n\n'));
                else host.clearPromptHint();
            } catch (e) { host.warn('同步提示词失败', e); }
        }

        function open() {
            if (!pluginRunning) start();
            build();
            enabled = true;
            layer.style.display = 'block';
            applyOptions();
            layer.classList.add('on');
            const list = visibleMessages();
            shownCount = Math.max(0, list.length - 1);
            lastMsgKey = '';
            syncFromState(true);
            syncSceneHint();
            if (pollTimer) clearInterval(pollTimer);
            // 宿主没有「新消息」事件，剧情层开着时轮询对话尾部变化
            pollTimer = setInterval(() => {
                if (!layer || !layer.classList.contains('on')) return;
                try {
                    const list2 = visibleMessages();
                    if (!list2.length) return;
                    const last = list2[list2.length - 1];
                    if (msgKey(last) !== lastMsgKey) syncFromState(false);
                } catch (e) { /* 忽略 */ }
            }, 600);
        }
        function close() {
            enabled = false;
            if (layer) {
                layer.classList.remove('on');
                layer.style.display = 'none';
            }
            if (typeTimer) { clearInterval(typeTimer); typeTimer = null; }
            typing = false;
            if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
            stopFx();
            // 收起剧情层只去掉 <scene> 段，舞台表现指南继续保留。
            syncSceneHint();
        }
        function openScenario() {
            const stage = stageApi();
            if (stage && typeof stage.open === 'function') {
                void stage.open();
                return true;
            }
            showTip('情景演绎未就绪（舞台没有装配成功，刷新页面后再试）');
            host.error('情景演绎未就绪：舞台服务未装配');
            return false;
        }

        function start() {
            if (pluginRunning) return;
            pluginRunning = true;
            try { host.storage.remove('enabled'); } catch (e) { /* 忽略 */ }
            if (scenario && typeof scenario.startCore === 'function') {
                try { scenario.startCore(); } catch (e) { host.error('情景演绎核心启动失败', e); }
            }
            // 启用不等于展开剧情层：只恢复提示词材料与标签处理，界面保持收起。
            syncSceneHint();
        }

        function stop() {
            pluginRunning = false;
            close();
            if (scenario) {
                if (typeof scenario.closeCall === 'function') {
                    try { scenario.closeCall(); } catch (e) { /* 忽略 */ }
                }
                if (typeof scenario.stopCore === 'function') {
                    try { scenario.stopCore(); } catch (e) { host.warn('情景演绎核心清理失败', e); }
                }
            }
            try { if (typeof host.stopSpeech === 'function') host.stopSpeech(); } catch (e) { /* 忽略 */ }
            if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
            if (tipEl) { try { tipEl.remove(); } catch (e) { /* 忽略 */ } tipEl = null; }
            try { host.clearPromptHint(); } catch (e) { /* 忽略 */ }
        }

        function setEnabled(on, silent) {
            if (on) start();
            else stop();
        }

        // 先装配情景演绎舞台，再挂上统一提示词合成入口；首次启动由工厂显式调一次 start()。
        try {
            if (typeof GalgameBridge.mountScenarioStage === 'function') {
                scenario = GalgameBridge.mountScenarioStage(host);
            } else {
                host.error('情景演绎装配脚本未就绪（register.js 没加载成功），剧情界面不受影响');
            }
        } catch (e) {
            host.error('情景演绎装配失败（剧情界面不受影响）', e);
        }
        GalgameBridge.refreshPromptHint = syncSceneHint;
        start();

        host.log('已就绪（背景与立绘走前置资源接口，情景演绎=' + (stageApi() ? '可用' : '不可用') + '）');

        return {
            setEnabled,
            isOpen: () => Boolean(layer && layer.classList.contains('on')),
            toggle() {
                if (layer && layer.classList.contains('on')) close();
                else open();
            },
            open,
            close,
            toggleOpen() {
                if (layer && layer.classList.contains('on')) close();
                else open();
                return Boolean(layer && layer.classList.contains('on'));
            },
            openScenario,
            isScenarioOpen: () => {
                const s = stageApi();
                return Boolean(s && typeof s.isOpen === 'function' && s.isOpen());
            },
            bgs: () => bgList().map((b) => [b.file, b.label]),
            scenes: () => bgList().map((b) => [b.file, b.label]),
            setScene: (file) => {
                if (bgFiles().indexOf(file) < 0) return false;
                set('scene', file);
                applyOptions();
                return true;
            },
            currentScene: () => get('scene', bgFiles()[0] || ''),
            setOption: (k, v) => {
                let val = v;
                if (k === 'aiBg') val = (v === true || v === '1' || v === 1);
                else if (k === 'alpha' || k === 'scale' || k === 'speed') val = Number(v);
                set(k, val);
                applyOptions();
                if (k === 'aiBg') syncSceneHint();
            },
            getOption: (k, d) => get(k, d),
            showTip,
        };
    });
})();
