// Live2D 模型（公共依赖插件）前端半边：提供运行引擎与模型资源接口，并在插件卡片齿轮的设置窗里管理模型。
// 模型单独成包（换模型不动代码、停用某个消费方也不丢模型）；消费方经 host.require('live2d-models') 取接口。
(function () {
    'use strict';

    const MOD_ID = 'live2d-models';

    // 模型资源基址：Web 是服务端映射（manifest.server.static 的 /live2d/models/），APK 是宿主注入的 window.__nativeModelBase。
    function isNative() {
        // 只反映宿主有没有注入原生模型目录，保持对外兼容语义。
        return !!window.__nativeModelBase;
    }

    function baseUrl(name, bundled) {
        const n = encodeURIComponent(String(name || ''));
        // 打包进原生包的内置模型走 WebView 静态资源（不依赖原生文件系统）
        if (bundled) return '/live2d/models/' + n + '/';
        const base = window.__nativeModelBase ? window.__nativeModelBase : '/live2d/models/';
        return base + n + '/';
    }

    /** 模型内某个文件的 URL：baseUrl 已编码 name，这里只对 rel 的各段分别编码并丢弃越界段 */
    function assetUrl(name, rel, bundled) {
        const base = baseUrl(name, bundled);
        const relPath = String(rel == null ? '' : rel)
            .split('/')
            .filter((seg) => seg && seg !== '.' && seg !== '..')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
        return base + relPath;
    }

    // 列出模型：走 /api/live2d/models 而非自己扫目录（APK 上由 fetch 拦截器接住），一份代码两端都能跑。
    async function list() {
        const res = await fetch('/api/live2d/models', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (!json || json.ok === false) throw new Error((json && json.message) || '接口返回失败');
        return Array.isArray(json.models) ? json.models : [];
    }

    // 引擎懒加载：三库合计约 787KB，只在真正用到 Live2D 时才注入，不用 Live2D 时不付解析与内存代价。
    // 依赖顺序是硬的、不能并发：live2dcubismcore → pixi-6 → pixi-live2d-display（后者求值时就要求前两者已存在）。
    const ENGINE_FILES = [
        'live2dcubismcore.min.js',
        'pixi-6.min.js',
        'pixi-live2d-display-cubism4.min.js',
    ];

    /** 引擎基址：本插件声明 server.static 的 /live2d/vendor（见 manifest） */
    function vendorBase() {
        // 电脑版由服务端按 manifest 的 server.static 映射到插件目录；无服务端映射的环境由下方探测退回插件自身目录。
        return '/live2d/vendor/';
    }

    /** 工厂里的 host：引擎函数定义在工厂之外，但需要 host.assetUrl() 解析插件自己的目录。 */
    let hostRef = null;

    /** 已加载的脚本 URL（避免重复注入） */
    const loadedScripts = new Set();
    /** 正在进行的加载（并发调用共享同一个 Promise，不会注入两遍） */
    let enginePromise = null;

    /** 注入一个 <script> 并等它加载完 */
    function injectScript(src) {
        if (loadedScripts.has(src)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const el = document.createElement('script');
            el.src = src;
            el.setAttribute('data-live2d-engine', '1');
            el.onload = () => { loadedScripts.add(src); resolve(); };
            el.onerror = () => reject(new Error('引擎脚本加载失败：' + src));
            document.head.appendChild(el);
        });
    }

    // 确保引擎已就绪（可重复调用；并发只加载一次）。就绪判据是全局对象真的存在而非"onload 过了"：脚本可能加载成功但初始化失败。
    async function ensureEngine() {
        if (window.PIXI && window.Live2DCubismCore && window.PIXI.live2d) return true;
        if (enginePromise) return enginePromise;
        enginePromise = (async () => {
            // 占位：pixi-live2d-display 求值时会检查 Cubism2 的 window.Live2D；我们的模型是 Cubism3/4，给个占位避免它中断。
            if (!window.Live2D) {
                window.Live2D = { version: 'placeholder-cubism4-only', createLive2DModel: null };
            }
            // 逐个注入：先试插件声明的静态基址，探测不通就退回插件自己目录（引擎随插件包分发）；地址由 host.assetUrl() 解析。
            for (const f of ENGINE_FILES) {
                const primary = vendorBase() + f;
                try {
                    const probe = await fetch(primary, { method: 'HEAD' });
                    if (probe.ok) { await injectScript(primary); continue; }
                } catch (e) { /* 探测失败就走插件自身目录 */ }
                const own = (hostRef && typeof hostRef.assetUrl === 'function')
                    ? hostRef.assetUrl('vendor/' + f)
                    : '';
                if (!own) {
                    throw new Error('引擎脚本不可达：' + primary + '（插件尚未注册，拿不到自身资源地址）');
                }
                await injectScript(own);
            }
            if (!window.PIXI) throw new Error('PIXI 未就绪（脚本加载了但没挂到 window）');
            if (!window.Live2DCubismCore) throw new Error('Live2DCubismCore 未就绪');
            return true;
        })();
        try {
            return await enginePromise;
        } catch (e) {
            // 失败必须清掉缓存的 Promise：否则以后每次调用都立刻拿到同一个失败结果，用户修好问题也只能靠刷新页面重试。
            enginePromise = null;
            throw e;
        }
    }

    /** 引擎是否已就绪（同步探测，供调用方决定要不要 await） */
    function engineReady() {
        return Boolean(window.PIXI && window.Live2DCubismCore && window.PIXI.live2d);
    }

    if (window.ElainaMods && typeof window.ElainaMods.register === 'function') {
        window.ElainaMods.register(MOD_ID, function (host) {
            hostRef = host;
            const api = {
                list,
                baseUrl,
                assetUrl,
                isNative,
                ensureEngine,
                engineReady,
                vendorBase,
                // 在文件管理器里打开模型/插件目录：转发本插件的 host.openFolder（路径白名单在宿主）。
                openFolder(sub) { return host.openFolder(sub); },
                // 取出并清空待消费方同步的模型重命名记录；先清空再返回，避免多个消费方重复迁移同一条记录。
                takeRenames() {
                    try {
                        const saved = host.storage.get('pendingRenames', []);
                        const renames = Array.isArray(saved) ? saved : [];
                        host.storage.set('pendingRenames', []);
                        return renames;
                    } catch (e) {
                        return [];
                    }
                },
            };

            host.log('引擎与模型资源接口就绪（引擎基址 ' + vendorBase() + '）');

            // 模型管理放在资源包的设置窗里：谁拥有资产谁负责管理；停用消费方不会把模型管理入口带走。
            host.slot('settings.modal', {
                id: MOD_ID,
                label: 'Live2D 引擎与模型',
                title: 'Live2D 引擎与模型',
                render(container) {
                    if (typeof Live2dModelsBridge !== 'undefined'
                        && Live2dModelsBridge
                        && typeof Live2dModelsBridge.renderPanel === 'function') {
                        Live2dModelsBridge.renderPanel(container, host, api);
                    } else {
                        // panel.js 没注入成功时给出可见错误，不留空白窗口。
                        container.innerHTML = '<div class="text-[11px] text-red-500 py-4">'
                            + '模型管理界面加载失败（panel.js 未就绪）。请确认插件目录里有它，然后刷新页面。</div>';
                        host.error('panel.js 未就绪（renderPanel 不存在）');
                    }
                },
            });

            return api;
        });
    }
})();
