// 场景背景图（公共资源插件）：只提供背景资源与查询接口、不提供界面；galgame 等消费方共用，
// 背景不挂在具体界面插件名下，避免为了拿背景被迫启用或保留某个界面。消费方经 host.require('scene-backgrounds') 取用。
(function () {
    'use strict';

    const MOD_ID = 'scene-backgrounds';

    // 资源基址在工厂里用宿主 assetBase() 解析，不写死安装目录名。
    let BASE = '';

    // 场景库：文件名（不含扩展名）→ 中文标签；加图时必须在这里补一行，否则列表与 pick 都选不到。
    const BGS = [
        ['amusement_park', '游乐园'], ['amusement_plaza', '游乐园广场'], ['arcade', '街机厅'],
        ['bedroom', '卧室'], ['bedroom_cosy', '温馨卧室'], ['bedroom_morning', '清晨卧室'],
        ['cafe', '咖啡厅'], ['carousel', '旋转木马'], ['city_park', '城市公园'],
        ['clothing_shop', '服装店'], ['fastfood', '快餐店'], ['ferris_wheel', '摩天轮'],
        ['flashback', '回忆'], ['furniture_shop', '家具店'], ['kitchen', '厨房'],
        ['lake_trail_broken', '雪湖栈道·破'], ['lake_trail_snow', '雪湖栈道'], ['mall', '商场'],
        ['market', '集市'], ['restaurant', '餐厅'], ['rollercoaster', '过山车'],
        ['room_day', '房间·白天'], ['room_night', '房间·夜晚'], ['room_snow', '房间·雪天'],
        ['shooting_booth', '拍立得亭'], ['snowy_street', '雪之街'], ['street_dusk', '黄昏街道'],
        ['street_snow_night', '雪夜街道'], ['swan_lake', '天鹅湖'], ['swan_lake_pavilion', '天鹅湖亭'],
        ['window_winter', '冬日窗边'],
    ];

    const BY_FILE = new Map(BGS.map(([f, l]) => [f, l]));

    const url = (file) => (BY_FILE.has(file) ? BASE + file + '.jpg' : '');
    const label = (file) => BY_FILE.get(file) || String(file || '');
    const has = (file) => BY_FILE.has(file);

    /** 全部背景（顺序即界面顺序） */
    function list() {
        return BGS.map(([file, label2]) => ({ file, label: label2, url: url(file) }));
    }

    // 按关键词挑一张：映射放在资源侧，各消费方共用同一套匹配顺序。
    function pick(keyword) {
        const k = String(keyword || '').trim();
        if (!k) return null;
        if (BY_FILE.has(k)) return { file: k, label: BY_FILE.get(k), url: url(k) };
        // 中文标签精确匹配
        for (const [file, lab] of BGS) {
            if (lab === k) return { file, label: lab, url: url(file) };
        }
        // 子串（标签含关键词，或关键词含标签）
        for (const [file, lab] of BGS) {
            if (lab.includes(k) || k.includes(lab)) return { file, label: lab, url: url(file) };
        }
        // 文件名子串
        for (const [file, lab] of BGS) {
            if (file.includes(k)) return { file, label: lab, url: url(file) };
        }
        return null;
    }

    if (window.ElainaMods && typeof window.ElainaMods.register === 'function') {
        window.ElainaMods.register(MOD_ID, function (host) {
            BASE = host.assetBase() + 'img/bg/';
            host.log('背景资源就绪（' + BGS.length + ' 张，基址 ' + BASE + '）');
            return { list, url, label, has, pick, base: () => BASE };
        });
    }
})();
