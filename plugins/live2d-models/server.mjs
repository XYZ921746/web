// Live2D 模型资源插件的服务端半边：模型落在本插件 models/（server.static 映射 /live2d/models），
// 用户上传内容与宿主代码目录物理分开；接口 GET models / POST upload / DELETE models/<名> / POST rename。
// 安全：解压走 ctx.zip（宿主唯一实现，黑名单拦脚本）；落盘路径必须仍在模型目录内。
//
// 入口契约：只导出 register(ctx)，不能 import 任何模块；文件与解压能力都要先在 manifest 里声明。

export function register(ctx) {
    // staticDir 必须在装载期调用：它把「URL → 本插件目录」登记给宿主，之后静态服务才知道该从哪读。
    const MODELS_DIR = ctx.staticDir('/live2d/models');
    ctx.log('模型目录：' + MODELS_DIR);

    // 引擎目录是代码，必须按真实 MIME 返回，否则浏览器因 nosniff 拒绝执行；models/ 是用户上传的数据，走默认二进制流。
    const VENDOR_DIR = ctx.staticDir('/live2d/vendor');
    ctx.log('引擎目录：' + VENDOR_DIR);

    /** 目录名长度上限 */
    const MODEL_NAME_MAX = 60;
    /** Windows 保留设备名，做目录名会失败 */
    const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

    // 递归收集模型目录下所有文件的相对路径（正斜杠分隔）：表情/动作放哪由模型作者决定，必须全目录递归；限制深度以免病态目录树拖慢接口。
    async function collectModelFiles(dir, prefix = '', depth = 0) {
        if (depth > 3) return [];
        let entries;
        try { entries = await ctx.fs.readdir(dir); } catch { return []; }
        const out = [];
        for (const entry of entries) {
            const rel = prefix ? prefix + '/' + entry.name : entry.name;
            if (entry.isDirectory()) out.push(...await collectModelFiles(ctx.path.join(dir, entry.name), rel, depth + 1));
            else out.push(rel);
        }
        return out;
    }

    // 把用户输入的名字洗成合法目录名：允许中文/空格/emoji，只挡文件系统层面真正不合法的；空串表示不可用（调用方给 400）。
    function sanitizeModelDirName(input) {
        let s = String(input == null ? '' : input);
        s = s.replace(/[\u0000-\u001f\u007f]/g, '');          // 控制字符
        s = s.replace(/[\\/:*?"<>|]/g, '_');                  // Windows 非法字符 → 下划线
        s = s.replace(/\s+/g, ' ').trim();                    // 压缩空白
        s = s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');  // 首尾的点/空格
        if (s.length > MODEL_NAME_MAX) s = s.slice(0, MODEL_NAME_MAX).trim();
        if (!s || s === '.' || s === '..') return '';
        if (WIN_RESERVED.test(s)) return '';
        return s;
    }

    /** 已存在的目录名合法性（去路径分隔符 + 必须落在 MODELS_DIR 内） */
    function safeModelDirName(name) {
        const safe = String(name || '').replace(/[\\/]/g, '');
        if (!safe || safe === '.' || safe === '..') return '';
        const target = ctx.path.join(MODELS_DIR, safe);
        return target.startsWith(MODELS_DIR + ctx.path.sep) ? safe : '';
    }

    /** 目标名被占用时依次试 " (2)"、" (3)"…；exclude 是自己（原地改名不算冲突） */
    async function uniqueDirName(desired, exclude) {
        const taken = async (n) => {
            if (n === exclude) return false;
            const st = await ctx.fs.stat(ctx.path.join(MODELS_DIR, n)).catch(() => null);
            return Boolean(st);
        };
        if (!(await taken(desired))) return desired;
        for (let i = 2; i < 1000; i++) {
            const cand = desired + ' (' + i + ')';
            if (!(await taken(cand))) return cand;
        }
        return '';
    }

    // 列出模型

    async function listModels(res) {
        try {
            const entries = await ctx.fs.stat(MODELS_DIR).catch(() => null);
            if (!entries) {
                ctx.json(res, 200, { ok: true, models: [] });
                return;
            }
            const dirs = (await ctx.fs.readdir(MODELS_DIR))
                .filter((d) => d.isDirectory()).map((d) => d.name);
            const models = [];
            for (const name of dirs) {
                let modelJson = null;
                let exps = [];
                let motions = [];
                let vtube = null;
                let icon = null;
                let sizeBytes = 0;
                let fileCount = 0;
                try {
                    const files = await collectModelFiles(ctx.path.join(MODELS_DIR, name));
                    fileCount = files.length;
                    // model3.json / vtube.json 优先取根目录下的，避免纹理等子目录里的同名文件抢走
                    const pickRoot = (pred) => files.find((f) => !f.includes('/') && pred(f)) || files.find(pred) || null;
                    modelJson = pickRoot((f) => f.toLowerCase().endsWith('.model3.json'));
                    vtube = pickRoot((f) => f.toLowerCase().endsWith('.vtube.json'));
                    exps = files.filter((f) => f.toLowerCase().endsWith('.exp3.json')).sort();
                    motions = files.filter((f) => f.toLowerCase().endsWith('.motion3.json')).sort();
                    // 缩略图按可靠性从高到低挑：① 名字含 icon/ico/avatar/thumb/preview 的图片；② model3.json 声明的贴图
                    // （按配置顺序取第一张，不猜文件名）；③ 根目录任意图片兜底。排除子目录文件与超 2MB 的图。
                    const IMG_RE = /\.(png|jpe?g|webp)$/i;
                    const ICON_NAME_RE = /(^|[_\-.])(icon|ico|avatar|thumb|preview)/i;
                    const rootImgs = files.filter((f) => !f.includes('/') && IMG_RE.test(f));

                    // ① 作者的图标/预览图
                    let pickIcon = rootImgs.find((f) => ICON_NAME_RE.test(f)) || null;

                    // ② model3.json 里声明的贴图（模型的脸）
                    if (!pickIcon && modelJson) {
                        try {
                            const cfg = JSON.parse(await ctx.fs.readFile(ctx.path.join(MODELS_DIR, name, modelJson)));
                            const tex = (cfg && cfg.FileReferences && Array.isArray(cfg.FileReferences.Textures))
                                ? cfg.FileReferences.Textures : [];
                            // 按配置里的顺序取第一张（通常是脸）
                            for (const t of tex) {
                                const rel = String(t || '').replace(/\\/g, '/');
                                if (!rel || !IMG_RE.test(rel)) continue;
                                if (files.includes(rel)) { pickIcon = rel; break; }
                            }
                        } catch { /* 配置读不出来就退回兜底 */ }
                    }

                    // ③ 根目录任意图片（排除明显的运行时资源）
                    if (!pickIcon) {
                        pickIcon = rootImgs.find((f) => !/^(texture|mask)/i.test(f)) || rootImgs[0] || null;
                    }

                    // 体积限制：超大图不当缩略图（列表要一次显示多个模型）
                    if (pickIcon) {
                        const st = await ctx.fs.stat(ctx.path.join(MODELS_DIR, name, pickIcon)).catch(() => null);
                        if (!st || !st.isFile() || st.size > 2 * 1024 * 1024) pickIcon = null;
                    }
                    icon = pickIcon;
                    // 目录体积：卡片上显示"多大"，用户能判断是不是自己传的那个模型
                    for (const f of files) {
                        const st = await ctx.fs.stat(ctx.path.join(MODELS_DIR, name, f)).catch(() => null);
                        if (st && st.isFile()) sizeBytes += st.size;
                    }
                } catch { /* 跳过坏目录 */ }
                models.push({ name, modelJson, exps, motions, vtube, icon, sizeBytes, fileCount });
            }
            ctx.json(res, 200, { ok: true, models });
        } catch (err) {
            ctx.json(res, 500, { ok: false, message: String((err && err.message) || err) });
        }
    }

    // 上传模型 zip

    async function handleUpload(req, res) {
        const MAX_UPLOAD = ctx.zip.maxUpload;
        const data = req.body;
        if (!data || !data.length) {
            return ctx.json(res, 400, { ok: false, message: '请求体为空' });
        }
        if (data.length > MAX_UPLOAD) {
            return ctx.json(res, 413, { ok: false, message: `压缩包超过 ${Math.round(MAX_UPLOAD / 1024 / 1024)}MB 上限` });
        }
        try {
            // 模型是数据，不该带可执行代码：ctx.zip 的默认黑名单会拦掉 .js/.html 等。
            const { files, blocked } = await ctx.zip.unzip(data);
            // 展示名 = 顶层文件夹名 或 model3.json 所在文件夹
            let displayName = '';
            const modelFile = files.find((f) => f.name.toLowerCase().endsWith('.model3.json'));
            if (modelFile) {
                const dir = ctx.path.posix.dirname(modelFile.name);
                displayName = dir === '.' ? ctx.path.posix.basename(modelFile.name).replace(/\.model3\.json$/i, '') : dir.split('/').pop();
            }
            if (!displayName) displayName = (files[0].name.split('/')[0] || 'model');
            // 目录名直接用 zip 里的模型名（用户能在文件夹与界面里对上号）；拿不到合法名字退回随机 id，重名自动加 " (2)"。
            const wanted = sanitizeModelDirName(displayName);
            const modelName = wanted
                ? await uniqueDirName(wanted, '')
                : 'model_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
            if (!modelName) throw new Error('无法为该模型生成合法目录名，请把 zip 里的文件夹改个名字再传');
            const targetDir = ctx.path.join(MODELS_DIR, modelName);
            await ctx.fs.mkdir(targetDir);
            // 公共顶层目录（去掉它，把文件平铺到模型目录）
            const topDir = modelFile ? ctx.path.posix.dirname(modelFile.name).split('/')[0] : null;
            let written = 0;
            for (const f of files) {
                let rel = f.name;
                if (topDir && rel.startsWith(topDir + '/')) rel = rel.slice(topDir.length + 1);
                else if (topDir === '.') rel = rel.replace(/^\.\//, '');
                if (!rel || ctx.zip.isUnsafeEntryName(rel)) continue;
                const outPath = ctx.path.join(targetDir, rel);
                // 双保险：解析后的绝对路径必须仍在目标目录内
                if (outPath !== targetDir && !outPath.startsWith(targetDir + ctx.path.sep)) continue;
                await ctx.fs.mkdir(ctx.path.dirname(outPath));
                await ctx.fs.writeFile(outPath, f.data);
                written++;
            }
            if (!written) {
                await ctx.fs.rm(targetDir).catch(() => {});
                throw new Error('zip 内没有可用的模型文件（文件类型可能都被拦截了）');
            }
            // 目录名就是显示名，不需要额外记映射
            ctx.json(res, 200, { ok: true, modelName, displayName: modelName, files: written, blocked });
        } catch (err) {
            ctx.json(res, 400, { ok: false, message: String((err && err.message) || err) });
        }
    }

    async function deleteModel(name, res) {
        const safe = String(name || '').replace(/[\\/]/g, '');
        if (!safe || safe === '.' || safe === '..') return ctx.json(res, 400, { ok: false, message: '模型名无效' });
        const target = ctx.path.join(MODELS_DIR, safe);
        if (!target.startsWith(MODELS_DIR + ctx.path.sep)) return ctx.json(res, 403, { ok: false, message: '禁止' });
        const info = await ctx.fs.stat(target).catch(() => null);
        // ctx.fs.rm 的路径校验要求目标已存在，先 stat 能把不存在的目标如实报成 404 而不是路径越界错误
        if (!info || !info.isDirectory()) return ctx.json(res, 404, { ok: false, message: '模型不存在' });
        try {
            await ctx.fs.rm(target);
            ctx.json(res, 200, { ok: true, deleted: safe });
        } catch (err) {
            ctx.json(res, 500, { ok: false, message: String((err && err.message) || err) });
        }
    }

    // 重命名模型

    async function renameModel(body, res) {
        const safe = safeModelDirName(body && body.name);
        if (!safe) return ctx.json(res, 400, { ok: false, message: '模型名无效' });
        const oldPath = ctx.path.join(MODELS_DIR, safe);
        const info = await ctx.fs.stat(oldPath).catch(() => null);
        if (!info || !info.isDirectory()) return ctx.json(res, 404, { ok: false, message: '模型不存在' });

        const desired = sanitizeModelDirName(body && body.displayName);
        if (!desired) return ctx.json(res, 400, { ok: false, message: '名字不能为空（也不能只含 . / \\ : * ? " < > | 这类字符）' });
        if (desired === safe) return ctx.json(res, 200, { ok: true, name: safe, newName: safe, unchanged: true });

        const target = await uniqueDirName(desired, safe);
        if (!target) return ctx.json(res, 500, { ok: false, message: '重名太多，换个名字试试' });
        const newPath = ctx.path.join(MODELS_DIR, target);
        if (!newPath.startsWith(MODELS_DIR + ctx.path.sep)) return ctx.json(res, 400, { ok: false, message: '名字无效' });

        try {
            await ctx.fs.rename(oldPath, newPath);
        } catch (err) {
            // 目标被占用（Windows 上 rename 到已存在目录会失败）或文件被锁
            return ctx.json(res, 500, { ok: false, message: '重命名失败：' + String((err && err.message) || err) });
        }
        ctx.log('模型重命名: ' + safe + ' → ' + target);
        return ctx.json(res, 200, { ok: true, name: safe, newName: target, displayName: target });
    }

    // 路由注册

    ctx.route('GET', '/api/live2d/models', (req, res) => listModels(res));
    ctx.route('POST', '/api/live2d/upload', (req, res) => handleUpload(req, res));
    ctx.route('POST', '/api/live2d/rename', async (req, res) => {
        let body;
        try { body = await ctx.readJson(req); } catch { return ctx.json(res, 400, { ok: false, message: '请求无效' }); }
        return renameModel(body, res);
    });
    // 宿主按方法过滤并按前缀匹配 pathname：DELETE /api/live2d/models/<名> 命中本前缀且不会抢 GET 列表路由，info.rest 为 /<名>。
    ctx.route('DELETE', '/api/live2d/models', async (req, res, info) => {
        const rest = String(info.rest || '').replace(/^\/+/, '');
        if (!rest) return ctx.json(res, 400, { ok: false, message: '缺少模型名' });
        return deleteModel(decodeURIComponent(rest), res);
    });

    ctx.log('已就绪（模型目录 ' + ctx.path.basename(MODELS_DIR) + '/，4 个接口）');
}
