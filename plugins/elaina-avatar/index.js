// 伊蕾娜立绘与情绪（公共依赖插件）：只提供一套立绘与一份情绪词表，供 Galgame、桌宠等消费方复用，
// 避免各界面重复实现识别逻辑、重复存放图片。消费方经 host.require('elaina-avatar') 返回的 api 调用；本插件不提供界面。
(function () {
    'use strict';

    const MOD_ID = 'elaina-avatar';

    // 资源基址在工厂里用宿主 assetBase() 解析：安装目录名可能与 manifest.id 不同，写死目录会 404。
    let BASE = '';

    // 情绪键与立绘文件名一一对应，键名即文件名，不能随意改。
    const EMOTIONS = ['smirk', 'shy', 'calm', 'surprised', 'resigned', 'speechless', 'angry', 'confused', 'happy'];

    const LABELS = {
        smirk: '坏笑', shy: '害羞', calm: '平静', surprised: '惊讶', resigned: '无奈',
        speechless: '无语', angry: '生气', confused: '疑惑', happy: '高兴',
    };

    // 情绪词表集中在这里维护，所有消费方读到同一份规则。
    const RULES = [
        ['happy', /微笑|开心|高兴|嘿嘿|哈哈|愉快|喜悦|太好了|棒/],
        ['angry', /生气|气死|哼|愤怒|恼火|讨厌/],
        ['confused', /疑惑|奇怪|嗯？|不懂|迷茫|\?\s*$/],
        ['shy', /害羞|脸红|唔|呜|别、?别/],
        ['surprised', /惊讶|吃惊|诶|哎|居然|竟然|！/],
        ['resigned', /无奈|叹气|唉|算了/],
        ['speechless', /无语|真是的|服了|…{2,}/],
        ['smirk', /坏笑|狡黠|得意|偷笑/],
    ];

    /** 从文本识别情绪；识别不到返回 null（由调用方决定回落情绪） */
    function fromText(text) {
        const t = String(text == null ? '' : text);
        for (const [key, re] of RULES) {
            if (re.test(t)) return key;
        }
        return null;
    }

    /** 情绪键 → 立绘 URL；未知键回落到 calm */
    function src(key) {
        const k = EMOTIONS.indexOf(key) >= 0 ? key : 'calm';
        return BASE + 'p_' + k + '.png';
    }

    // 预载 calm 立绘作为探针：complete 与 naturalWidth 实时反映浏览器加载与解码结果，无需在调用方重复 new Image。
    let probeImg = null;
    let probeWarned = false;

    function warnProbeOnce(reason) {
        if (probeWarned) return;
        probeWarned = true;
        console.warn('[Mod:' + MOD_ID + '] 立绘资源不可用：' + src('calm') + '（' + reason + '）');
    }

    function preloadProbe() {
        probeImg = null;
        try {
            const img = new Image();
            probeImg = img;
            img.onerror = () => { warnProbeOnce('p_calm.png 加载失败'); };
            img.src = src('calm');
        } catch (e) {
            probeImg = null;
            warnProbeOnce(String((e && e.message) || e || 'Image 创建失败'));
        }
    }

    /** 同步返回 calm 立绘当前是否已加载完成且有效（加载中或加载失败返回 false） */
    function isReady() {
        return Boolean(probeImg && probeImg.complete && probeImg.naturalWidth > 0);
    }

    if (window.ElainaMods && typeof window.ElainaMods.register === 'function') {
        window.ElainaMods.register(MOD_ID, function (host) {
            BASE = host.assetBase() + 'img/';
            preloadProbe();
            host.log('立绘与情绪接口就绪（' + EMOTIONS.length + ' 种表情，资源基址 ' + BASE + '）');
            return {
                EMOTIONS,
                LABELS,
                fromText,
                src,
                url: src,
                isReady,
                base: () => BASE,
            };
        });
    }
})();
