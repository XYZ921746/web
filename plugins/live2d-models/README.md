# Live2D 引擎与模型

提供 Live2D 的**运行引擎**与**模型资源**，并在插件卡片的齿轮里提供模型管理设置窗（上传 / 重命名 / 删除 / 排序 / 查看引擎状态）。当前被「Galgame 界面（情景演绎）」等消费方通过 `host.require('live2d-models')` 使用。

## 里面有什么

```text
live2d-models/
├─ vendor/    引擎：live2dcubismcore + pixi-6 + pixi-live2d-display（约 787 KB）
└─ models/    模型目录：可随包附带内置模型，用户上传的模型也放在这里
```

**为什么引擎和模型放一起**：两者有版本耦合（Cubism Core 决定能加载哪些 `.moc3`），
而且都要被复用。放在一个资源包里，复用方只要 `host.require('live2d-models')` 就能同时拿到引擎与模型。

**为什么单独一个插件**：资源与代码分开。模型可以独立更新（动辄数 MB 到数十 MB，不该跟代码一起发版），
停用或卸载某个消费界面也不会把模型删掉。

## 引擎是按需加载的

三个库合计约 787 KB，**只在真正用到 Live2D 的功能时才注入** —— 不用 Live2D 的用户不必为它付解析与内存代价。
注入顺序由本插件保证（core → pixi → display，最后一个在求值时就要求前两个已存在）：

```js
const r = host.require('live2d-models');
if (r.ok) {
    await r.api.ensureEngine();   // 可重复调用，并发共享同一次加载
}
```

## 对外接口

统一从 `host.require('live2d-models')` 返回结果里的 `.api` 取接口，不再挂全局变量。建议消费方在 `manifest.json` 里声明 `"after": ["live2d-models"]`，并在运行时检查 `r.ok`：

```js
const r = host.require('live2d-models');
if (r.ok) {
    const api = r.api;
    // api.list() / api.ensureEngine() / api.assetUrl(name, rel) ...
} else {
    console.warn('Live2D 模型资源不可用：', r.reason);
}
```

| 成员 | 说明 |
| --- | --- |
| `list()` | 异步列出模型（返回模型对象数组，含 `name` / `modelJson` / `exps` / `motions` / `vtube` / `icon` 等） |
| `baseUrl(name, bundled?)` | 模型资源基址（结尾带 `/`，`name` 已做 URL 编码） |
| `assetUrl(name, rel, bundled?)` | 模型内某个文件的 URL：`rel` 按 `/` 分段编码并过滤空段、`.`、`..`（防路径越界） |
| `isNative()` | 宿主是否注入了原生模型目录（布尔值） |
| `ensureEngine()` | 确保引擎就绪（懒加载；返回 Promise，并发调用只加载一次，失败后可重试） |
| `engineReady()` | 同步探测引擎是否已就绪 |
| `vendorBase()` | 引擎脚本静态目录基址（`/live2d/vendor/`） |
| `openFolder(sub)` | 在文件管理器里打开本插件目录下的子目录（如 `'models/' + name`，空串打开插件目录），转发宿主的 `host.openFolder` |
| `takeRenames()` | 取出并清空待同步的模型重命名记录（`[{ from, to }]`）：消费方在初始化时调用它，把按旧模型名保存的用户设置改到新名字；异常时返回 `[]` |

### 模型重命名与消费方设置同步

模型重命名会真正改目录名，而消费方常按模型名保存自己的设置。面板每次重命名成功且名字发生变化时，会把 `{ from: 旧名, to: 新名 }` 追加到插件私有存储 `pendingRenames`（最多保留最近 50 条），并**不会**主动反向调用消费方。消费方在自己的初始化/刷新流程里调用 `api.takeRenames()` 拉取并清空这批记录，据此迁移自己的设置即可。

## 服务端接口

提供四个服务端接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/live2d/models` | 列出模型（`DELETE /api/live2d/models/<名>` 走单独的方法路由，互不影响） |
| POST | `/api/live2d/upload` | 上传 zip，解压成一个模型目录 |
| DELETE | `/api/live2d/models/<名>` | 删除模型目录 |
| POST | `/api/live2d/rename` | 重命名（目录名即显示名，重名时自动加 ` (2)` 等后缀并在响应 `newName` 返回实际名字） |

模型文件住在 `models/`，通过 `manifest.server.static` 映射到 URL `/live2d/models/` ——
**URL 不变、磁盘位置归插件自己**。引擎目录同理映射到 `/live2d/vendor/`，
但它声明了 `"mime": "auto"`（按真实 MIME 返回，否则浏览器会拒绝执行脚本）；
`models/` 走默认的二进制流（那是用户上传的内容，防同源 XSS）。

## 模型怎么放

- **应用内**：「设置 → 插件 → Live2D 引擎与模型」卡片齿轮里上传 `.zip`（zip 内需含 `.model3.json`，支持手机端）；同一个设置窗里也可以重命名、删除和拖拽调整模型顺序
- **手动**：把解压后的模型目录放进 `models/`，然后刷新模型列表或重开页面

> `models/` 里的用户模型**不入库**（见 `.gitignore`）—— 模型随包或单独分发；`models/` 目录里实际有什么子目录，列表就会列出什么模型。

## 已知限制

- 上传大 zip（超过服务端 `maxUpload` 限制，默认约 50 MB）时内存占用较高（整包读入内存），超限会返回 413
- 模型目录名即显示名，改名会真的重命名文件夹；按模型名保存设置的迁移依赖消费方调用 `takeRenames()`
