// Live2D 引擎与模型 —— 模型管理界面：上传 / 重命名 / 删除 / 排序 / 引擎状态都在资源包自己的设置窗里完成。
// 消费方（如 Galgame 界面）只负责选用模型；停用或卸载某个消费方不会把模型资源与这个管理入口带走。
/** 本插件跨脚本的私有桥；不挂 window.__，避免 D4 私有全局名。
 *  用 var 允许脚本失败重试时重复注入而不触发 const 重复声明。 */
var Live2dModelsBridge = Live2dModelsBridge || {};

(function () {
    'use strict';

    /** 最近一次成功拉到的模型列表 */
    let modelList = [];
    /** 宿主顶层键里的排序只做一次性兼容读取；分区已有 order 时完全不再碰宿主键。 */
    let legacyOrderRead = false;

    // 服务端可能返回非 JSON（未挂载接口时落到静态处理器返回 HTML/纯文本），统一转成带可读 message 的对象。
    async function readJsonSafe(res) {
        const text = await res.text();
        try {
            const json = JSON.parse(text);
            if (json && typeof json === 'object') {
                if (!res.ok && json.ok !== false) {
                    return Object.assign({}, json, { ok: false, message: json.message || ('HTTP ' + res.status) });
                }
                return json;
            }
            return { ok: false, message: '接口返回了非预期的 JSON 结构（HTTP ' + res.status + '）' };
        } catch (e) { /* 非 JSON，走下面的状态说明 */ }
        if (res.status === 404) {
            return {
                ok: false,
                message: '接口不可用（HTTP 404）：请确认本插件开关已开启；如果刚开启开关，请重启一次应用让服务端装载接口',
            };
        }
        return {
            ok: false,
            message: '接口返回了非 JSON 内容（HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '')
                + '）：' + text.slice(0, 80),
        };
    }

    // 拉模型列表并渲染成卡片：失败时保留旧数据引用，只把错误显示在当前面板内。
    async function refreshList(box, host, api) {
        if (!box) return;
        try {
            const res = await fetch('/api/live2d/models', { cache: 'no-store' });
            const json = await readJsonSafe(res);
            if (!res.ok || !json || json.ok === false || !Array.isArray(json.models)) {
                const msg = (json && json.message) || ('HTTP ' + res.status);
                box.innerHTML = '<div class="text-[11px] text-red-500 py-3">模型列表读取失败：'
                    + esc(msg) + '</div>';
                if (host && typeof host.warn === 'function') host.warn('模型列表读取失败：' + msg);
                return;
            }
            modelList = json.models;
            renderModelCards(box, host, api);
        } catch (e) {
            const msg = String((e && e.message) || e);
            box.innerHTML = '<div class="text-[11px] text-red-500 py-3">模型列表读取失败：'
                + esc(msg) + '</div>';
            if (host && typeof host.warn === 'function') host.warn('模型列表读取失败', e);
        }
    }

    /** 人类可读的体积 */
    function fmtSize(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    function renderModelCards(box, host, api) {
        if (!modelList.length) {
            box.innerHTML = '<div class="text-[11px] text-indigo-400 py-6 text-center">'
                + '还没有模型。用下面的「上传新模型」装一个（<code>.zip</code>，含 <code>.model3.json</code>）。'
                + '</div>';
            return;
        }

        const ordered = sortBySavedOrder(modelList, host);

        box.innerHTML = ordered.map((m) => {
            const rawName = String(m.name || '');
            const name = esc(rawName);
            const icon = (m.icon && api && typeof api.assetUrl === 'function')
                ? api.assetUrl(m.name, m.icon, m.bundled)
                : '';
            const initial = esc(rawName.slice(0, 1) || '?');
            // 首字占位常驻底层，图片正常时盖住它，加载失败移除 img 即露出占位，不需要在属性里拼 HTML。
            const fallback = '<div class="w-full h-full flex items-center justify-center text-lg text-indigo-300">'
                + initial + '</div>';
            const thumb = icon
                ? '<div class="relative w-full h-full">' + fallback
                    + '<img src="' + esc(icon) + '" alt="" class="l2dm-thumb-img absolute inset-0 w-full h-full object-cover" loading="lazy">'
                    + '</div>'
                : fallback;

            return '<div class="mod-card" data-model-name="' + name + '">'
                + '<button type="button" class="mod-grip" title="按住拖动可调整顺序" aria-label="拖动排序">'
                  + '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></button>'
                + '<div class="flex-none w-14 h-14 rounded-xl overflow-hidden bg-white/60 flex items-center justify-center">' + thumb + '</div>'
                + '<div class="min-w-0 flex-1">'
                  + '<span class="text-xs font-semibold text-indigo-800">' + name + '</span>'
                  + '<div class="text-[11px] text-indigo-400 leading-relaxed mt-0.5">'
                    + (m.exps ? m.exps.length : 0) + ' 个表情 · '
                    + (m.motions ? m.motions.length : 0) + ' 个动作 · '
                    + fmtSize(m.sizeBytes) + ' · ' + (m.fileCount || 0) + ' 个文件'
                    + (m.vtube ? ' · 带 vtube' : '')
                  + '</div>'
                  + '<div class="flex items-center gap-1.5 mt-2">'
                    + '<button type="button" class="mod-act mod-l2dm-folder" data-name="' + name + '" title="在文件管理器里打开这个模型的文件夹">'
                      + '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/></svg></button>'
                    + '<button type="button" class="mod-act mod-l2dm-rename" data-name="' + name + '" title="重命名（改文件夹名）">'
                      + '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5h6M4 20h16M13.5 4.5l4 4L8 18H5v-3l8.5-10.5z"/></svg></button>'
                    + '<button type="button" class="mod-act mod-act-danger mod-l2dm-del" data-name="' + name + '" title="删除这个模型（整个文件夹）">'
                      + '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-8 0l1 13h8l1-13"/></svg></button>'
                  + '</div>'
                  + '<div class="l2dm-rename-box hidden mt-2 space-y-1.5">'
                    + '<input type="text" class="l2dm-rename-input modal-input text-xs w-full" maxlength="60">'
                    + '<div class="flex items-center gap-2">'
                      + '<button type="button" class="l2dm-rename-ok text-[11px] px-2 py-0.5 rounded bg-indigo-500 text-white">确定</button>'
                      + '<button type="button" class="l2dm-rename-cancel text-[11px] px-2 py-0.5 rounded bg-indigo-100 text-indigo-700">取消</button>'
                    + '</div>'
                    + '<div class="l2dm-rename-err hidden text-[11px] text-red-500"></div>'
                  + '</div>'
                + '</div>'
                + '</div>';
        }).join('');

        // 缩略图加载失败（例如贴图后缀是浏览器不认的 .2048）时移除图片，露出下层首字占位。
        box.querySelectorAll('.l2dm-thumb-img').forEach((img) => {
            img.addEventListener('error', () => { img.remove(); });
            if (img.complete && img.naturalWidth === 0) img.remove();
        });

        // 宿主拖拽内核默认从 .mod-card 的 data-model-name 读取 id，onDone 第一个参数就是落点后按 DOM 顺序排列的模型名数组。
        if (typeof host.dragSort === 'function') {
            host.dragSort(box, (ids) => {
                const order = Array.isArray(ids)
                    ? ids.filter((n) => typeof n === 'string' && n)
                    : [];
                try {
                    host.storage.set('order', order);
                } catch (e) {
                    if (typeof host.warn === 'function') host.warn('保存模型顺序失败', e);
                }
            });
        }

        box.querySelectorAll('.mod-card').forEach((card) => bindCardEvents(card, box, host, api));
    }

    function bindCardEvents(card, box, host, api) {
        const oldName = card.getAttribute('data-model-name') || '';

        const renameBtn = card.querySelector('.mod-l2dm-rename');
        const editor = card.querySelector('.l2dm-rename-box');
        const input = card.querySelector('.l2dm-rename-input');
        const okBtn = card.querySelector('.l2dm-rename-ok');
        const cancelBtn = card.querySelector('.l2dm-rename-cancel');
        const errEl = card.querySelector('.l2dm-rename-err');
        if (renameBtn && editor && input && okBtn && cancelBtn && errEl) {
            const controls = { card, editor, input, okBtn, cancelBtn, errEl, busy: false };
            const closeEditor = () => {
                if (controls.busy) return;
                editor.classList.add('hidden');
                setRenameError(controls, '');
            };
            renameBtn.addEventListener('click', () => {
                if (controls.busy) return;
                box.querySelectorAll('.l2dm-rename-box').forEach((el) => {
                    if (el !== editor) el.classList.add('hidden');
                });
                input.value = oldName;
                setRenameError(controls, '');
                editor.classList.remove('hidden');
                input.focus();
                input.select();
            });
            cancelBtn.addEventListener('click', closeEditor);
            okBtn.addEventListener('click', () => { void renameModel(oldName, host, api, box, controls); });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    void renameModel(oldName, host, api, box, controls);
                } else if (e.key === 'Escape') {
                    // 拦下冒泡，避免按 Escape 取消内联输入时连带关掉整个设置弹窗。
                    e.preventDefault();
                    e.stopPropagation();
                    closeEditor();
                }
            });
        }

        const delBtn = card.querySelector('.mod-l2dm-del');
        if (delBtn) {
            delBtn.addEventListener('click', () => { void deleteModel(oldName, host, api, box, delBtn); });
        }

        // 打开模型文件夹走 host.openFolder（路径白名单在宿主那侧）；仅本机服务端可用。
        const folderBtn = card.querySelector('.mod-l2dm-folder');
        if (folderBtn) {
            folderBtn.addEventListener('click', async () => {
                folderBtn.disabled = true;
                try {
                    const r = await host.openFolder('models/' + oldName);
                    if (!r || !r.ok) {
                        host.alert('打开文件夹失败：' + ((r && r.message) || '未知原因')
                            + '\n\n（这个功能只有在本机、且服务端正在运行时可用）', '打开文件夹');
                    }
                } catch (e) {
                    host.alert('打开文件夹失败：' + String((e && e.message) || e), '打开文件夹');
                } finally {
                    folderBtn.disabled = false;
                }
            });
        }
    }

    /** 按用户存下的顺序排；host.storage 没有 order 时尝试读一次宿主顶层键做兼容，读不到保持服务端原序 */
    function sortBySavedOrder(list, host) {
        let stored = null;
        try {
            stored = host && host.storage ? host.storage.get('order', null) : null;
        } catch (e) { stored = null; }

        if (stored === null && !legacyOrderRead) {
            legacyOrderRead = true;
            try {
                // 宿主顶层键早期存的是 JSON 字符串；只读不删，迁入插件分区后不污染宿主设置。
                const raw = window.Store && typeof window.Store.getItem === 'function'
                    ? window.Store.getItem('elaina_live2d_model_order')
                    : null;
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                const names = Array.isArray(parsed)
                    ? parsed.filter((n) => typeof n === 'string' && n)
                    : [];
                if (names.length) {
                    stored = names;
                    if (host && host.storage) {
                        try { host.storage.set('order', names); } catch (e) { /* 写不进去本次仍按该顺序显示 */ }
                    }
                }
            } catch (e) { /* 兼容数据解析失败就用服务端原序 */ }
        }

        const order = Array.isArray(stored)
            ? stored.filter((n) => typeof n === 'string' && n)
            : [];
        if (!order.length) return list.slice();
        return list.slice().sort((a, b) => {
            const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
            if (ia < 0 && ib < 0) return 0;
            if (ia < 0) return 1;
            if (ib < 0) return -1;
            return ia - ib;
        });
    }

    /** HTML 转义（模型名与错误信息含用户/服务端可控文本，拼进 innerHTML 前必须转义） */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function setRenameError(controls, message) {
        controls.errEl.textContent = message || '';
        controls.errEl.classList.toggle('hidden', !message);
    }

    function setRenameBusy(controls, busy) {
        controls.busy = busy;
        controls.input.disabled = busy;
        controls.card.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
    }

    function recordRename(host, oldName, newName) {
        try {
            const prev = host.storage.get('pendingRenames', []);
            const items = Array.isArray(prev) ? prev.slice() : [];
            items.push({ from: String(oldName), to: String(newName) });
            host.storage.set('pendingRenames', items.slice(-50));
        } catch (e) {
            if (host && typeof host.warn === 'function') host.warn('保存模型重命名记录失败', e);
        }
        // 排序里若记过旧名字，一并换成新名字，避免改名后的模型掉回列表末尾。
        try {
            const order = host.storage.get('order', null);
            if (Array.isArray(order) && order.includes(oldName)) {
                host.storage.set('order', order.map((n) => (n === oldName ? newName : n)));
            }
        } catch (e) { /* 顺序未同步只影响显示位置 */ }
    }

    /** 重命名：卡片内联输入确认后真改文件夹名，改名映射留给消费方经 takeRenames 拉取 */
    async function renameModel(oldName, host, api, box, controls) {
        if (!oldName || !controls || controls.busy) return;
        const desired = String(controls.input.value == null ? '' : controls.input.value).trim();
        if (!desired) {
            setRenameError(controls, '名字不能为空');
            return;
        }
        if (desired === oldName) {
            controls.editor.classList.add('hidden');
            setRenameError(controls, '');
            return;
        }

        setRenameBusy(controls, true);
        setRenameError(controls, '');
        try {
            const res = await fetch('/api/live2d/rename', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: oldName, displayName: desired }),
            });
            const json = await readJsonSafe(res);
            if (!res.ok || !json || !json.ok) {
                setRenameError(controls, (json && json.message) || ('重命名失败（HTTP ' + res.status + '）'));
                return;
            }
            const newName = String(json.newName || desired);
            if (newName !== oldName) recordRename(host, oldName, newName);
            if (newName !== desired) {
                host.alert('「' + desired + '」已被占用，已改为「' + newName + '」。', '重命名完成');
            }
            controls.editor.classList.add('hidden');
            await refreshList(box, host, api);
        } catch (e) {
            setRenameError(controls, '重命名失败：' + String((e && e.message) || e));
        } finally {
            setRenameBusy(controls, false);
        }
    }

    /** 删除：整个模型目录 */
    async function deleteModel(name, host, api, box, triggerBtn) {
        if (!name) return;
        const okToGo = await host.confirm(
            '确定删除模型「' + name + '」？\n\n会把这个模型的文件夹整个删掉，无法恢复。', '删除模型');
        if (!okToGo) return;
        if (triggerBtn) triggerBtn.disabled = true;
        try {
            const res = await fetch('/api/live2d/models/' + encodeURIComponent(name), { method: 'DELETE' });
            const json = await readJsonSafe(res);
            if (res.ok && json.ok) await refreshList(box, host, api);
            else host.alert('删除失败：' + (json.message || ('HTTP ' + res.status)), '删除失败');
        } catch (e) {
            host.alert('删除失败：' + String((e && e.message) || e), '删除失败');
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
        }
    }

    /** 引擎状态：告诉用户"能不能用"，而不是只列模型 */
    function renderEngineStatus(box, api) {
        if (!box) return;
        let ready = false;
        try {
            ready = Boolean(api && typeof api.engineReady === 'function' && api.engineReady());
        } catch (e) { ready = false; }
        box.textContent = ready
            ? '引擎已加载（脚本已注入并就绪，打开 Live2D 功能时可直接使用）'
            : '引擎尚未加载 —— 首次打开使用 Live2D 的功能时才会按需注入（约 787 KB）';
        box.className = 'text-[11px] leading-relaxed ' + (ready ? 'text-emerald-600' : 'text-indigo-400');
    }

    /** 渲染整个面板（由 settings.modal 插槽在首次打开时挂载） */
    function renderPanel(container, host, pluginApi) {
        if (!container) return;
        container.innerHTML = `
            <section>
                <div class="modal-label flex items-center gap-2"><span class="text-pink-500">✦</span> Live2D 引擎与模型</div>
                <p class="text-[11px] text-indigo-300 leading-relaxed mb-3">
                    这里是模型资源的管理入口：上传 / 重命名 / 删除都在这做。
                    使用模型的功能（如 Galgame 情景演绎）在各自界面里选择模型。
                    模型仅存本地，不会上传到仓库。
                </p>
                <div id="l2dmEngineStatus" class="text-[11px] text-indigo-400 leading-relaxed mb-3"></div>

                <div class="space-y-3">
                    <div>
                        <label class="text-xs text-indigo-500 mb-1 block">模型列表</label>
                        <!-- 卡片式：缩略图 + 名字 + 表情/动作数 + 体积 + 一排图标按钮 -->
                        <div id="l2dmModelCards" class="space-y-2"></div>
                        <p class="text-[11px] text-indigo-300 leading-relaxed mt-2">
                            模型名就是它的文件夹名（上传时取 zip 里的文件夹名，拿不到才用
                            <code>model_xxx</code> 这类 id）。改中文、带空格都可以；
                            改名记录会提供给消费方用于同步按模型名保存的设置。
                        </p>
                    </div>
                    <div>
                        <label class="text-xs text-indigo-500 mb-1 block">上传新模型（.zip）</label>
                        <div class="flex items-center gap-2">
                            <input id="l2dmUpload" type="file" accept=".zip,application/zip"
                                class="modal-input text-sm min-w-0 file:mr-2 file:rounded-lg file:border-0 file:bg-indigo-100 file:px-3 file:py-1.5 file:text-indigo-600 file:cursor-pointer">
                            <span id="l2dmUploadStatus" class="text-[11px] text-indigo-300"></span>
                        </div>
                        <p class="text-[11px] text-indigo-300 leading-relaxed mt-1">
                            zip 里要有 <code>.model3.json</code>（Cubism 3/4 模型）。
                            上传后 zip 里的文件夹名会成为模型名。
                        </p>
                    </div>
                </div>
            </section>
        `;

        const statusBox = container.querySelector('#l2dmEngineStatus');
        const cardsBox = container.querySelector('#l2dmModelCards');
        const uploadInput = container.querySelector('#l2dmUpload');

        renderEngineStatus(statusBox, pluginApi);
        void refreshList(cardsBox, host, pluginApi);

        if (uploadInput) uploadInput.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            const status = container.querySelector('#l2dmUploadStatus');
            if (!file || !status) return;
            status.textContent = '上传中…';
            status.className = 'text-[11px] text-indigo-300';
            try {
                const res = await fetch('/api/live2d/upload', { method: 'POST', body: file });
                const json = await readJsonSafe(res);
                if (res.ok && json.ok) {
                    // 服务端会跳过 .html/.js/.svg 等类型；告诉用户跳过了什么，避免"上传成功"却少文件时无从排查。
                    const skipped = Array.isArray(json.blocked) ? json.blocked : [];
                    status.textContent = '已上传：' + json.modelName
                        + (skipped.length ? '　已跳过 ' + skipped.length + ' 个不允许的文件：' + skipped.join('、') : '');
                    status.className = 'text-[11px] text-emerald-600';
                    await refreshList(cardsBox, host, pluginApi);
                } else {
                    status.textContent = '上传失败：' + (json.message || '未知原因');
                    status.className = 'text-[11px] text-red-500';
                }
            } catch (err) {
                status.textContent = '上传失败：' + String((err && err.message) || err);
                status.className = 'text-[11px] text-red-500';
            }
            e.target.value = '';
        });
    }

    /** 暴露给 register：由它挂到 settings.modal 插槽 */
    Live2dModelsBridge.renderPanel = renderPanel;
    Live2dModelsBridge.refresh = refreshList;
})();
