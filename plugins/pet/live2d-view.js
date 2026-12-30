// 桌宠用的极简 Live2D 渲染器：引擎脚本按需注入，只负责把模型画进容器、跟随尺寸重排、
// 并把模型真实包围盒交给透明窗做命中区域。模型资源仍由 live2d-models 插件管理，这里不碰模型目录。
(function () {
    'use strict';
    if (window.PetLive2DView) return;

    const ENGINE_FILES = [
        'live2dcubismcore.min.js',
        'pixi-6.min.js',
        'pixi-live2d-display-cubism4.min.js',
    ];
    const loadedScripts = new Set();
    let enginePromise = null;

    function injectScript(src) {
        if (loadedScripts.has(src)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const el = document.createElement('script');
            el.src = src;
            el.setAttribute('data-pet-live2d-engine', '1');
            el.onload = () => { loadedScripts.add(src); resolve(); };
            el.onerror = () => reject(new Error('Live2D 引擎脚本加载失败：' + src));
            document.head.appendChild(el);
        });
    }

    async function ensureEngine(base) {
        if (window.PIXI && window.Live2DCubismCore && window.PIXI.live2d) return true;
        if (enginePromise) return enginePromise;
        const root = String(base || '/live2d/vendor/').replace(/\/?$/, '/');
        enginePromise = (async () => {
            if (!window.Live2D) {
                window.Live2D = { version: 'placeholder-cubism4-only', createLive2DModel: null };
            }
            for (const file of ENGINE_FILES) await injectScript(root + file);
            if (!window.PIXI || !window.Live2DCubismCore || !window.PIXI.live2d) {
                throw new Error('Live2D 引擎未就绪（PIXI / Cubism Core 未加载）');
            }
            return true;
        })();
        try {
            return await enginePromise;
        } catch (e) {
            enginePromise = null;
            throw e;
        }
    }

    class PetLive2DView {
        constructor(opts) {
            const o = opts || {};
            this.container = o.container || null;
            this.engineBase = o.engineBase || '/live2d/vendor/';
            this.modelJsonUrl = o.modelJsonUrl || '';
            this.onError = typeof o.onError === 'function' ? o.onError : null;
            this.app = null;
            this.model = null;
            this.canvas = null;
            this.dead = false;
            this.resizeObserver = null;
            this.onWindowResize = null;
            this.pointerTarget = null;
            this.onPointerMove = null;
            this.onPointerLeave = null;
            this.focusRaf = 0;
            this.focusPending = null;
            this.scanCanvas = null;
            this.basePos = null;
            this.modelCenter = null;
            this.followTarget = null;
            this.followCurrent = { x: 0, y: 0 };
            this.tickFollow = null;
        }

        async load() {
            if (!this.container || !this.modelJsonUrl) throw new Error('缺少 Live2D 模型地址');
            await ensureEngine(this.engineBase);
            if (this.dead) return;
            if (!window.PIXI || !window.PIXI.live2d || !window.PIXI.live2d.Live2DModel) {
                throw new Error('Live2D 模型加载器未就绪');
            }
            const canvas = document.createElement('canvas');
            canvas.className = 'pet-live2d-canvas';
            this.container.innerHTML = '';
            this.container.appendChild(canvas);
            this.canvas = canvas;
            this.app = new window.PIXI.Application({
                view: canvas,
                autoStart: true,
                resizeTo: this.container,
                backgroundAlpha: 0,
                antialias: true,
                // 命中区域要读渲染结果的 alpha；不保留绘制缓冲时 drawImage 可能拿到空帧。
                preserveDrawingBuffer: true,
            });
            if (window.PIXI.live2d.cubism4Ready) await window.PIXI.live2d.cubism4Ready;
            if (this.dead) return;
            const model = await window.PIXI.live2d.Live2DModel.from(this.modelJsonUrl, { autoInteract: false });
            if (this.dead) { try { model.destroy(); } catch (e) { /* 忽略 */ } return; }
            this.model = model;
            model.anchor.set(0.5, 1);
            this.app.stage.addChild(model);
            this.fit();
            this.followCurrent = { x: 0, y: 0 };
            this.tickFollow = () => {
                if (this.dead || !this.basePos || !this.model) return;
                const tx = this.followTarget ? this.followTarget.x : 0;
                const ty = this.followTarget ? this.followTarget.y : 0;
                // 慢速缓动：位置每帧只向目标靠近一小步，鼠标快速甩动时人物不会跟着猛晃。
                const k = 0.035;
                this.followCurrent.x += (tx - this.followCurrent.x) * k;
                this.followCurrent.y += (ty - this.followCurrent.y) * k;
                this.model.position.set(this.basePos.x + this.followCurrent.x, this.basePos.y + this.followCurrent.y);
            };
            this.app.ticker.add(this.tickFollow);
            if (this.container && typeof ResizeObserver === 'function') {
                this.resizeObserver = new ResizeObserver(() => this.resize());
                this.resizeObserver.observe(this.container);
            } else {
                this.onWindowResize = () => this.resize();
                window.addEventListener('resize', this.onWindowResize);
            }
            return this;
        }

        resize() {
            if (this.dead || !this.app || !this.container) return;
            const w = Math.max(1, this.container.clientWidth);
            const h = Math.max(1, this.container.clientHeight);
            if (this.app.screen.width !== w || this.app.screen.height !== h) {
                this.app.renderer.resize(w, h);
            }
            this.fit();
        }

        fit() {
            if (!this.app || !this.model || !this.container) return;
            const w = Math.max(1, this.container.clientWidth);
            const h = Math.max(1, this.container.clientHeight);
            let bounds = null;
            try { bounds = this.model.getLocalBounds(); } catch (e) { /* 忽略 */ }
            const bw = bounds && isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 1;
            const bh = bounds && isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 1;
            const scale = Math.min(w / bw, h / bh) * 0.98;
            this.model.scale.set(scale);
            this.model.position.set(w / 2, h);
            this.basePos = { x: w / 2, y: h };
            this.modelCenter = { x: w / 2, y: h - (bh * scale) / 2 };
        }

        /** 模型真实包围盒（视口坐标），供透明窗 SetInputRegion 收窄点击范围。 */
        getHitRect() {
            if (!this.model || !this.canvas) return null;
            try {
                const b = this.model.getBounds();
                const r = this.canvas.getBoundingClientRect();
                const pad = 4;
                return {
                    left: Math.round(r.left + b.x - pad),
                    top: Math.round(r.top + b.y - pad),
                    width: Math.max(1, Math.round(b.width + pad * 2)),
                    height: Math.max(1, Math.round(b.height + pad * 2)),
                };
            } catch (e) { return null; }
        }

        /** 视线跟随鼠标：焦点按模型自身坐标换算，以模型为中心，不受画布留白影响。 */
        focusAt(clientX, clientY) {
            if (!this.model || !this.canvas) return;
            const r = this.canvas.getBoundingClientRect();
            if (!r.width || !r.height) return;
            this.focusPending = { x: clientX - r.left, y: clientY - r.top };
            if (this.focusRaf) return;
            this.focusRaf = requestAnimationFrame(() => {
                this.focusRaf = 0;
                const p = this.focusPending;
                if (!p || this.dead) return;
                try {
                    this.model.focus(p.x, p.y);
                    if (this.modelCenter) {
                        const r = this.canvas.getBoundingClientRect();
                        const halfW = Math.max(1, r.width / 2);
                        const halfH = Math.max(1, r.height / 2);
                        const dx = Math.max(-1, Math.min(1, (p.x - this.modelCenter.x) / halfW));
                        const dy = Math.max(-1, Math.min(1, (p.y - this.modelCenter.y) / halfH));
                        // 以模型中心为基准的小幅位移目标；真正移动由 ticker 缓动，避免跟手过猛。
                        this.followTarget = { x: dx * 9, y: dy * 6 };
                    }
                } catch (e) { /* 忽略 */ }
            });
        }

        /** 鼠标离开窗口时把视线收回模型中心，避免停在最后一个方向。 */
        resetFocus() {
            if (!this.model || !this.canvas) return;
            this.followTarget = { x: 0, y: 0 };
            try { this.model.focus(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2); } catch (e) { /* 忽略 */ }
        }

        /** 绑定指针移动的文档/窗口；切换 PiP 文档时重新绑定。resetOnLeave=false 时由壳的光标事件接管回中。 */
        attachPointer(target, opts) {
            this.detachPointer();
            const t = target || window;
            if (!t || typeof t.addEventListener !== 'function') return;
            const resetOnLeave = !(opts && opts.resetOnLeave === false);
            this.pointerTarget = t;
            this.onPointerMove = (ev) => this.focusAt(ev.clientX, ev.clientY);
            this.onPointerLeave = resetOnLeave ? () => this.resetFocus() : null;
            t.addEventListener('pointermove', this.onPointerMove, { passive: true });
            if (this.onPointerLeave) t.addEventListener('pointerleave', this.onPointerLeave, { passive: true });
        }

        detachPointer() {
            if (this.focusRaf) { try { cancelAnimationFrame(this.focusRaf); } catch (e) { /* 忽略 */ } this.focusRaf = 0; }
            this.focusPending = null;
            const t = this.pointerTarget;
            if (t && this.onPointerMove) { try { t.removeEventListener('pointermove', this.onPointerMove); } catch (e) { /* 忽略 */ } }
            if (t && this.onPointerLeave) { try { t.removeEventListener('pointerleave', this.onPointerLeave); } catch (e) { /* 忽略 */ } }
            this.pointerTarget = null;
            this.onPointerMove = null;
            this.onPointerLeave = null;
        }

        /** 当前渲染结果的实际可见像素（视口坐标行段）：透明窗只放行真正看得到的人物区域。 */
        getVisibleRects() {
            if (!this.model || !this.canvas) return null;
            const rect = this.canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return null;
            const maxSide = 220;
            const scale = Math.min(1, maxSide / Math.max(rect.width, rect.height));
            const w = Math.max(1, Math.round(rect.width * scale));
            const h = Math.max(1, Math.round(rect.height * scale));
            const scan = this.scanCanvas || (this.scanCanvas = document.createElement('canvas'));
            scan.width = w;
            scan.height = h;
            const ctx = scan.getContext('2d', { willReadFrequently: true });
            if (!ctx) return null;
            let data;
            try {
                // 后台标签页的 rAF 会被浏览器暂停，PIXI 的自动渲染可能停在上一帧；采样前手动渲染一帧保证读到当前画面。
                if (this.app && this.app.renderer) this.app.renderer.render(this.app.stage);
                ctx.clearRect(0, 0, w, h);
                ctx.drawImage(this.canvas, 0, 0, w, h);
                data = ctx.getImageData(0, 0, w, h).data;
            } catch (e) { return null; }
            const bands = [];
            const segH = Math.max(1, Math.ceil(h / 32));
            for (let sy = 0; sy < h; sy += segH) {
                const y1 = Math.min(h, sy + segH);
                let minX = w, maxX = -1;
                for (let y = sy; y < y1; y++) {
                    const row = y * w * 4;
                    for (let x = 0; x < w; x++) {
                        if (data[row + x * 4 + 3] > 24) {
                            if (x < minX) minX = x;
                            if (x > maxX) maxX = x;
                        }
                    }
                }
                if (maxX < 0) continue;
                const band = { y0: sy, y1: y1, x0: minX, x1: maxX + 1 };
                const prev = bands[bands.length - 1];
                if (prev
                        && (prev.x1 - prev.x0) <= (band.x1 - band.x0) + w * 0.04
                        && (band.x1 - band.x0) <= (prev.x1 - prev.x0) + w * 0.04) {
                    if (band.x0 < prev.x0) prev.x0 = band.x0;
                    if (band.x1 > prev.x1) prev.x1 = band.x1;
                    prev.y1 = band.y1;
                } else {
                    bands.push(band);
                }
            }
            if (!bands.length) return null;
            return bands.map((b) => ({
                left: rect.left + (b.x0 / w) * rect.width,
                top: rect.top + (b.y0 / h) * rect.height,
                width: ((b.x1 - b.x0) / w) * rect.width,
                height: ((b.y1 - b.y0) / h) * rect.height,
            }));
        }

        destroy() {
            this.dead = true;
            this.detachPointer();
            this.followTarget = null;
            if (this.resizeObserver) { try { this.resizeObserver.disconnect(); } catch (e) { /* 忽略 */ } this.resizeObserver = null; }
            if (this.onWindowResize) { try { window.removeEventListener('resize', this.onWindowResize); } catch (e) { /* 忽略 */ } this.onWindowResize = null; }
            try { if (this.app && this.tickFollow) this.app.ticker.remove(this.tickFollow); } catch (e) { /* 忽略 */ }
            this.tickFollow = null;
            try { this.model && this.model.destroy(); } catch (e) { /* 忽略 */ }
            this.model = null;
            try { this.app && this.app.destroy(true, { children: true, texture: false }); } catch (e) { /* 忽略 */ }
            this.app = null;
            if (this.canvas) { try { this.canvas.remove(); } catch (e) { /* 忽略 */ } this.canvas = null; }
            if (this.container) this.container.innerHTML = '';
        }
    }

    window.PetLive2DView = { create(opts) { return new PetLive2DView(opts); }, ensureEngine };
})();
