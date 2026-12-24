// 网瘾鱼服务端半边：只读搜索 / 首页推荐 / 视频公开资料。所有请求都是 GET，不登录、不发评论、不点赞、不投币、不收藏、不私信。
// 入口契约：只导出 register(ctx)；网络访问走 net-get 能力（ctx.httpGet），不 import 任何模块。
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

export function register(ctx) {
    function httpGet(url) {
        const res = ctx.httpGet(url, {
            'User-Agent': BILI_UA,
            'Referer': 'https://www.bilibili.com/',
            'Accept-Language': 'zh-CN,zh;q=0.9',
        });
        if (!res || res.status !== 200) throw new Error('HTTP ' + ((res && res.status) || '?'));
        return String(res.body || '');
    }

    function clip(text, max) {
        const chars = Array.from(String(text == null ? '' : text));
        if (chars.length <= max) return chars.join('');
        return chars.slice(0, max).join('') + '…';
    }

    function parseJson(raw, what) {
        try {
            return JSON.parse(raw);
        } catch (e) {
            throw new Error(what + '返回的不是 JSON');
        }
    }

    function searchBvids(topic, limit) {
        const raw = httpGet('https://search.bilibili.com/all?keyword=' + encodeURIComponent(topic));
        const re = /\/video\/(BV[0-9A-Za-z]{10})/g;
        const seen = new Set();
        const out = [];
        let match = re.exec(raw);
        while (match) {
            const bvid = match[1];
            if (!seen.has(bvid)) {
                seen.add(bvid);
                out.push(bvid);
                if (out.length >= limit) break;
            }
            match = re.exec(raw);
        }
        return out;
    }

    function recommendBvids(limit) {
        const fresh = 1 + Math.floor(Math.random() * 8);
        const raw = httpGet('https://api.bilibili.com/x/web-interface/index/top/feed/rcmd?ps=12&fresh_type=3&fresh_idx=' + fresh);
        const payload = parseJson(raw, '推荐接口');
        if (!payload || payload.code !== 0) {
            throw new Error('推荐接口返回异常：' + clip((payload && payload.message) || '未知错误', 120));
        }
        const items = (payload.data && payload.data.item) || [];
        const seen = new Set();
        const out = [];
        for (let i = 0; i < items.length && out.length < limit; i += 1) {
            const item = items[i] || {};
            const bvid = String(item.bvid || '').trim();
            if (!bvid || seen.has(bvid) || (item.goto && item.goto !== 'av')) continue;
            seen.add(bvid);
            out.push(bvid);
        }
        if (!out.length) throw new Error('首页推荐里没有解析到视频');
        return out;
    }

    function fetchSubtitle(bvid, cid) {
        if (!(cid > 0)) return { text: '', lang: '' };
        let player;
        try {
            player = parseJson(httpGet('https://api.bilibili.com/x/player/v2?bvid=' + encodeURIComponent(bvid) + '&cid=' + cid), '字幕接口');
        } catch (e) {
            return { text: '', lang: '' };
        }
        if (!player || player.code !== 0) return { text: '', lang: '' };
        const list = (player.data && player.data.subtitle && player.data.subtitle.subtitles) || [];
        let picked = null;
        for (let i = 0; i < list.length; i += 1) {
            if (String(list[i].lan || '').toLowerCase().indexOf('zh') >= 0) { picked = list[i]; break; }
        }
        if (!picked && list.length) picked = list[0];
        if (!picked || !String(picked.subtitle_url || '').trim()) return { text: '', lang: '' };
        let subUrl = String(picked.subtitle_url).trim();
        if (subUrl.indexOf('//') === 0) subUrl = 'https:' + subUrl;
        let payload;
        try {
            payload = parseJson(httpGet(subUrl), '字幕内容');
        } catch (e) {
            return { text: '', lang: '' };
        }
        const body = (payload && payload.body) || [];
        const lines = [];
        for (let i = 0; i < body.length; i += 1) {
            const text = String((body[i] && body[i].content) || '').trim();
            if (text) lines.push(text);
        }
        return { text: lines.join(' '), lang: String(picked.lan_doc || picked.lan || '') };
    }

    function fetchComments(aid) {
        if (!(aid > 0)) return '';
        let payload;
        try {
            payload = parseJson(httpGet('https://api.bilibili.com/x/v2/reply?type=1&oid=' + aid + '&sort=1&ps=20&pn=1'), '评论接口');
        } catch (e) {
            return '';
        }
        if (!payload || payload.code !== 0) return '';
        const replies = (payload.data && payload.data.replies) || [];
        const lines = [];
        for (let i = 0; i < replies.length; i += 1) {
            const text = String((replies[i] && replies[i].content && replies[i].content.message) || '').trim();
            if (text.length > 4) lines.push(text);
        }
        return lines.join('\n');
    }

    // limit 先判范围再取整：超大浮点数直接取整会得到异常值，随后按它循环只会白跑。
    function limitFrom(value) {
        const n = Number(value);
        if (!isFinite(n) || n < 1) return 2;
        if (n >= 3) return 3;
        return Math.floor(n);
    }

    function headerValue(headers, name) {
        if (!headers) return '';
        const keys = Object.keys(headers);
        for (let i = 0; i < keys.length; i += 1) {
            if (String(keys[i]).toLowerCase() === name) return String(headers[keys[i]] || '');
        }
        return '';
    }

    // 调试端口 / B 站代理只对本机页面开放：局域网设备访问 Web 页时 Origin 是机器 IP。
    // 同源请求不带 Origin 时放行 —— 访问密码闸门已由宿主在更前面做过。
    function isLocalRequest(req) {
        const origin = headerValue((req && req.headers) || {}, 'origin');
        if (!origin) return true;
        const m = origin.match(/^https?:\/\/(\[[^\]]+\]|[^\/:]+)(?::\d+)?$/i);
        if (!m) return false;
        const host = m[1].replace(/^\[|\]$/g, '').toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    }

    ctx.route('POST', '/api/bili-learning', (req, res) => {
        if (!isLocalRequest(req)) {
            ctx.json(res, 403, { ok: false, code: 'BILI_LOCAL_ONLY', message: '网瘾鱼模式只对本机开放' });
            return;
        }
        let body = {};
        try {
            body = ctx.readJson(req) || {};
        } catch (e) {
            ctx.json(res, 400, { ok: false, code: 'BILI_BAD_REQUEST', message: '请求体无效' });
            return;
        }
        const topic = String(body.topic == null ? '' : body.topic).trim();
        const source = String(body.source == null ? '' : body.source).trim().toLowerCase();
        const useHome = source === 'home' || !topic;
        const limit = limitFrom(body.limit);
        const label = useHome ? '首页推荐' : topic;

        let bvids;
        try {
            bvids = useHome ? recommendBvids(limit) : searchBvids(topic, limit);
        } catch (e) {
            const message = String((e && e.message) || e);
            ctx.json(res, 200, {
                ok: false,
                code: useHome ? 'BILI_RECOMMEND_FAILED' : 'BILI_SEARCH_FAILED',
                message: (useHome ? '首页推荐获取失败：' : 'B 站搜索页打不开：') + message,
            });
            return;
        }
        if (!bvids.length) {
            ctx.json(res, 200, { ok: false, code: 'BILI_NO_RESULTS', message: '没有解析到视频' });
            return;
        }

        const out = [];
        const materials = [];
        let read = 0;
        for (let index = 0; index < bvids.length; index += 1) {
            if (read > 0 && out.join('\n').length > 14000) break;
            const bvid = bvids[index];
            let detail;
            try {
                detail = parseJson(httpGet('https://api.bilibili.com/x/web-interface/view/detail?bvid=' + encodeURIComponent(bvid)), '视频详情');
            } catch (e) {
                continue;
            }
            if (!detail || detail.code !== 0 || !detail.data || !detail.data.View) continue;
            const view = detail.data.View;
            const title = String(view.title || '').trim();
            if (!title) continue;
            const videoUrl = 'https://www.bilibili.com/video/' + bvid;
            const desc = String(view.desc || '').trim();
            out.push((index + 1) + '. ' + title);
            out.push('   BV：' + bvid);
            out.push('   作者：' + String((view.owner && view.owner.name) || '').trim());
            out.push('   链接：' + videoUrl);
            if (desc) out.push('   简介：' + clip(desc.replace(/\n/g, ' '), 1500));

            const tags = [];
            const tagList = (detail.data.Tags) || [];
            for (let i = 0; i < tagList.length && tags.length < 15; i += 1) {
                const name = String((tagList[i] && tagList[i].tag_name) || '').trim();
                if (name) tags.push(name);
            }
            if (tags.length) out.push('   标签：' + tags.join(' / '));

            const pages = [];
            const pageList = (view.pages) || [];
            for (let i = 0; i < pageList.length && pages.length < 16; i += 1) {
                const name = String((pageList[i] && pageList[i].part) || '').trim();
                if (name && name !== title) pages.push(name);
            }
            if (pages.length) out.push('   分 P：' + clip(pages.join(' / '), 1600));

            const subtitle = fetchSubtitle(bvid, view.cid);
            let comments = '';
            if (subtitle.text) {
                out.push('   字幕（' + (subtitle.lang || '自动') + '）：' + clip(subtitle.text, 5000));
            } else {
                comments = fetchComments(view.aid);
                if (comments) out.push('   公开评论摘录：' + clip(comments.replace(/\n/g, ' '), 2400));
            }
            materials.push({
                title,
                url: videoUrl,
                owner: String((view.owner && view.owner.name) || '').trim(),
                desc: clip(desc.replace(/\n/g, ' '), 900),
                tags,
                pages,
                subtitle: clip(subtitle.text, 2400),
                comments: clip(comments.replace(/\n/g, ' '), 1200),
            });
            out.push('');
            read += 1;
        }
        if (!read) {
            ctx.json(res, 200, { ok: false, code: 'BILI_READ_FAILED', message: '搜到了视频，但公开资料都没能读出来' });
            return;
        }
        ctx.json(res, 200, {
            ok: true,
            text: '【B 站学习素材】\n主题：' + label + '\n\n' + out.join('\n'),
            items: materials,
        });
    });

    ctx.log('网瘾鱼接口就绪（POST /api/bili-learning）');
}
