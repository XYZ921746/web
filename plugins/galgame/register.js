// 情景演绎装配（舞台入口按钮 + 本插件设置窗）：由 galgame/index.js 的工厂调用，本文件不是注册点。
// index-live2d.js / settings-panel.js 只向 GalgameBridge 挂装配函数，各自再调 register 会覆盖主界面。
var GalgameBridge = GalgameBridge || {};

(function () {
    'use strict';

    /** 面板 HTML 缓存一次，失败后清空缓存以便下次重试 */
    let panelHtmlPromise = null;
    function loadPanelHtml(host) {
        if (!panelHtmlPromise) {
            panelHtmlPromise = fetch(host.assetUrl('panel.html'), { cache: 'no-store' })
                .then((r) => {
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                    return r.text();
                })
                .catch((e) => {
                    panelHtmlPromise = null;
                    throw e;
                });
        }
        return panelHtmlPromise;
    }

    function mountScenarioStage(host) {
        host.log('情景演绎：开始装配（引擎与模型来自 live2d-models）');

        let core = null;
        if (typeof GalgameBridge.initLive2DCore === 'function') {
            try {
                core = GalgameBridge.initLive2DCore(host) || null;
            } catch (e) {
                host.error('情景演绎核心初始化失败', e);
            }
        } else {
            host.error('index-live2d.js 未就绪（initLive2DCore 不存在），情景演绎不可用');
        }

        const getStage = () => (core && core.stageApi) || GalgameBridge.stage || null;

        // 顶栏唯一入口：情景演绎舞台（立绘 / Live2D 在同一舞台内切换，模型选择在设置窗里）。
        host.slot('header.actions', {
            id: 'scenario',
            label: '情景演绎',
            title: '情景演绎（剧情对话 + 立绘 / Live2D）',
            svg: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8">'
                + '<path stroke-linecap="round" stroke-linejoin="round" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>',
            onClick() {
                const stage = getStage();
                if (stage && typeof stage.open === 'function') {
                    void stage.open();
                } else {
                    host.error('情景演绎未就绪（舞台未装配成功，刷新页面后再试）');
                }
            },
        });

        // 独立设置窗：id 用插件 id（galgame），设置卡片的齿轮才能按插件 id 打开它。
        host.slot('settings.modal', {
            id: 'galgame',
            label: '情景演绎',
            title: '情景演绎',
            async render(container) {
                container.innerHTML = '<div class="text-[11px] text-indigo-400 py-4">正在加载情景演绎设置…</div>';
                let html;
                try {
                    html = await loadPanelHtml(host);
                } catch (e) {
                    if (!container || container.isConnected === false) return;
                    container.innerHTML = '<div class="text-[11px] text-red-500 py-4 leading-relaxed">'
                        + '情景演绎设置面板加载失败（' + String((e && e.message) || e) + '）。<br>'
                        + '请确认插件目录里有 <code>panel.html</code>，然后刷新页面重试。</div>';
                    host.error('情景演绎设置面板加载失败', e);
                    return;
                }
                if (!container || container.isConnected === false) return;
                container.innerHTML = html;
                try {
                    if (typeof GalgameBridge.initSettingsPanel === 'function') {
                        GalgameBridge.initSettingsPanel(host, container);
                    } else {
                        host.warn('settings-panel.js 未就绪，面板只有外观没有行为');
                    }
                } catch (e) {
                    host.error('情景演绎设置面板初始化失败', e);
                }
            },
            onOpen() {
                if (typeof GalgameBridge.refreshSettingsPanel === 'function') {
                    try { GalgameBridge.refreshSettingsPanel(); } catch (e) { /* 刷新失败不影响开窗 */ }
                }
            },
        });

        return {
            stage: getStage(),
            closeCall() {
                const stage = getStage();
                if (stage && typeof stage.close === 'function') {
                    try { stage.close(); } catch (e) { /* 忽略 */ }
                }
            },
            isCallOpen() {
                const stage = getStage();
                return Boolean(stage && typeof stage.isOpen === 'function' && stage.isOpen());
            },
            startCore() {
                if (core && typeof core.start === 'function') core.start();
            },
            stopCore() {
                if (core && typeof core.stop === 'function') core.stop();
            },
        };
    }

    GalgameBridge.mountScenarioStage = mountScenarioStage;
})();
