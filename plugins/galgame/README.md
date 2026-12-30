# Galgame 界面

全屏沉浸式剧情舞台：场景背景 + 角色呈现（图片立绘或 Live2D 模型）+ 打字机对话框，内置顶栏 **「情景演绎」** 入口。
与主界面**共用同一份对话数据**。当前版本：**1.7.0**。

本包只含界面与表现逻辑；立绘、背景图、Live2D 引擎与模型分别由三个可独立启停的资源包提供，
角色表现与舞台控制之间通过宿主服务表连接，不依赖插件私有全局变量。

## 依赖

需要先启用三个前置（都声明在 `manifest.after` 里，缺任一个本插件会被**拒绝加载**，`设置 → 插件` 里会标明原因）：

| 前置 | 提供什么 | 本插件取用的接口（`host.require(id).api`） |
| --- | --- | --- |
| **伊蕾娜立绘与情绪**（`elaina-avatar`） | 立绘图与情绪识别 | `EMOTIONS` / `src(key)` / `fromText(text)` |
| **场景背景图**（`scene-backgrounds`） | 场景背景图清单、URL 与关键词挑选 | `list()` / `url(file)` / `label(file)` / `pick(keyword)` |
| **Live2D 引擎与模型**（`live2d-models`） | Live2D 运行引擎、模型清单与模型管理界面 | `list()` / `assetUrl(name, rel, bundled)` / `ensureEngine()` / `takeRenames()` |

背景与立绘 URL 一律由前置资源包计算，本插件不自己拼资源目录路径，也不写死背景清单条数（数量以 `scene-backgrounds` 的 `list()` 为准）。

## 怎么用

1. 在 `设置 → 插件` 打开「Galgame 界面」（默认开启；三个前置会被自动拉起到启用状态）。
2. 点主界面右上角的 **「情景演绎」** 进入全屏舞台：
   - 舞台右上角 **✕** 收起舞台回到主界面（只收起界面，不停用插件）。
   - 舞台底部是气泡对话框与常驻输入行：输入文字回车或点 ➤ 发送；配好语音输入后发送键左侧会出现 🎤，点一下开始说，再点 ⏹ 结束并自动发送。
   - 底部的 **📐** 开关模型调整框，拖动框体移动、拖手柄缩放（仅 Live2D 模型模式显示）。
3. 在 `设置 → 插件` 点「Galgame 界面」卡片上的齿轮，打开本插件设置窗（标题「情景演绎」）：
   - **① 角色呈现**：选 Live2D 模型或图片立绘。立绘模式不加载 Live2D 引擎，低配设备更省电。
   - **② Live2D 模型**：选择当前模型（选择会记住，刷新后不变）、开关鼠标跟随、调跟随幅度、重置大小位置。
   - **模型上传 / 重命名 / 删除统一在「设置 → 插件 → Live2D 引擎与模型」齿轮打开的设置窗里做**，不在本插件设置窗里。
     本设置窗「📦 管理模型」按钮和模型为空时的「打开模型管理」按钮会直接帮你打开那个窗口（打不开时会提示先去启用「Live2D 引擎与模型」）。
   - **③ 舞台背景**：上传自定义背景图或从场景背景图里挑一张；不设置时使用默认深蓝渐变背景。
   - **④ 对话框**：打字机开关（关闭则整段直接出现）。
   - **⑤ 试一下**：直接打开情景演绎舞台看效果。

### 剧情层（另一套全屏剧情界面）

本包还带一层剧情界面 `#galgameLayer`（场景背景 + 居中图片立绘 + 底部打字机对话框 + 场景粒子），
首次调用时才创建 DOM，通过插件 api 的 `open()` / `toggle()` / `toggleOpen()` 打开：

- **「✕ 退出 Galgame」**：只收起剧情层回到主界面，**不会关掉插件总开关**。
- **「⚙ 设置」**：打开本插件自己的设置窗（与卡片齿轮打开的是同一个）。
- 开启 `aiBg` 且剧情层展开时，模型会收到 `<scene>场景名</scene>` 场景切换说明；回复里带该标记时自动切换剧情层背景，宿主聊天区渲染会剥掉独占一行的 `<scene>` 标记。

## 特性

- **一个舞台，两种角色呈现**：图片立绘 ↔ Live2D 模型，设置里切换立即生效。
- **场景背景与关键词匹配**：背景清单动态来自 `scene-backgrounds`；剧情层的 `<scene>` 解析先查中文/简称别名，再交给 `pick()` 匹配，场景没变化不必重复换。
- **选中模型持久化与改名迁移**：当前模型存于 `galgame.live2d.selectedModel`；在模型管理里重命名目录后，插件通过 `takeRenames()` 迁移该模型的尺寸/水印设置键并更新选中项（下次刷新同样生效）。
- **偏好以原生类型存储**：开关（`mouseFollow`、`typewriter`、`aiBg`、水印开关等）存布尔值，`alpha`/`scale`/`speed`/`mouseFollowScale` 存数字，模型位置尺寸存对象；读取时兼容已有的 `'1'/'0'` 与 JSON 字符串。
- **自定义背景压缩上传**：上传图片用画布等比缩放到最长边 ≤ 1920 并导出 JPEG（质量 0.85）后再存 `host.storage`；压缩后 base64 仍超过约 900 KB 或存储写入失败时会弹窗说明，不会静默丢失。
- **气泡与朗读防标签泄漏**：情景演绎气泡与 `host.speak` 朗读稿都会剥掉 `<scene>...</scene>` 和未闭合的 `<scene>` 尾部并去除首尾空白；清洗后为空则跳过朗读。
- **引擎懒加载与降级**：Live2D 引擎只在以 Live2D 模式首次打开舞台时经 `ensureEngine()` 注入；引擎加载失败会提示并降级为图片立绘模式，舞台照样能开。

## 情景演绎：AI 能驱动它做什么

模型回复里带这些方括号标签即可驱动舞台（标签由宿主识别剥离，不会显示给用户）：

```text
[情绪:开心]  [表情:脸红]  [动作:挥手]  [位置:left]  [大小:大]  [背景:深蓝]
[操作:静音]  [操作:取消静音]  [操作:隐藏水印]  [操作:显示水印]
[操作:打开视频通话]  [操作:结束通话]
```

- `[情绪:]` / `[表情:]` / `[背景:]`：**两种呈现模式都生效**。立绘模式下 `[表情:]` 会映射到对应立绘。
- `[动作:]` / `[位置:]` / `[大小:]`：**仅 Live2D 模型模式生效**（立绘模式下忽略动作，位置/大小由自适应构图承担）。
- 可用表情与动作由**当前模型**的真实文件清单决定：系统提示词里会自动列出该模型的 `.exp3.json` / `.motion3.json` 名字供模型挑选。
- `[操作:静音]` / `[操作:取消静音]` / `[操作:隐藏水印]` / `[操作:显示水印]`：由宿主标签分发器转给本插件注册的处理器执行；本插件停用时这两个处理器会退订，启用时重新挂上。
- `[操作:打开视频通话]` / `[操作:结束通话]`：宿主自己的标签分支，经 `live2d` 服务调用舞台的 `open()` / `close()`。

### 随附技能：情景演绎

包内带一份技能（`skills/scenario-stage/SKILL.md`，由 manifest `skills` 声明），
告诉 AI 两种呈现各能用哪些标签、背景有哪些名字、什么时候主动换。
AI 通过能力索引发现它并取正文使用，不需要用户手动教。

### 给 AI / 外部的接口（`live2d` 服务）

舞台通过 `host.service('live2d', stageApi)` 注册到宿主服务表，**不再暴露 `window.Live2DCall` 之类的全局对象**。

- 宿主内部统一经 `live2dService()`（即 `ElainaMods.service('live2d')`）取舞台接口；外部可经 `window.ElainaMods.service('live2d')` 获取。
- 只有插件处于 `ready`（已启用）时服务表才返回该对象；插件停用期间取到的是 `null`。

主要方法：

| 接口 | 作用 |
| --- | --- |
| `open()` / `close()` / `isOpen()` | 打开 / 关闭舞台 / 查询舞台是否打开 |
| `speakStart()` / `speakEnd()` / `isVoiceMuted()` | 嘴型开始 / 停止、查询 AI 声音是否被静音（宿主语音链路调用） |
| `drivePresentation(text)` | 解析并驱动 `[情绪:]` `[表情:]` `[动作:]` `[位置:]` `[大小:]` `[背景:]`（`[操作:]` 归宿主 `ElainaTags` 分发） |
| `setExpression(name)` / `setEmotion(name)` / `listEmotions()` | 指定模型表情、按情绪切换表现、列出通用情绪键 |
| `setBackground(css)` / `getBackground()` | 设置 / 读取舞台背景 CSS（内部过白名单校验后存盘） |
| `listBackgrounds()` / `setBackgroundByName(name)` | 列出 `{ presets, scenes }` 可用背景名 / 按名字换背景（认不出返回 `false`） |
| `getSceneMode()` / `setSceneMode(mode)` | 读 / 切 `'live2d'` 或 `'portrait'` 呈现方式 |
| `getModelList()` / `refreshModelList()` | 同步返回当前缓存的模型名数组 / 异步拉取最新模型清单并返回模型名数组 |
| `getSelectedModel()` / `setSelectedModel(name)` | 读 / 切并持久化当前模型 |
| `setMouseFollow(on)` / `getMouseFollow()` | 设置 / 读取鼠标跟随开关 |
| `setMouseFollowScale(level)` / `getMouseFollowScale()` | 设置 / 读取跟随幅度（0–100，10 为 1 倍） |
| `setTypewriter(on)` / `getTypewriter()` | 设置 / 读取气泡打字机开关 |

## 情景演绎设置

| 区块 | 说明 |
| --- | --- |
| ① 角色呈现 | 图片立绘 / Live2D 模型二选一；立绘模式不加载引擎 |
| ② Live2D 模型 | 选当前模型（写 `galgame.live2d.selectedModel`）、鼠标跟随开关与幅度、重置大小位置；上传 / 重命名 / 删除在「Live2D 引擎与模型」设置窗（提供跳转按钮） |
| ③ 舞台背景 | 上传图片（自动压缩为 ≤1920 的 JPEG）/ 从场景背景图里挑 / 清除；不设置时使用默认深蓝渐变背景 |
| ④ 对话框 | 打字机开关（关闭则整段直接出现） |
| ⑤ 试一下 | 直接打开情景演绎舞台 |

## 语音（前提：先在「设置 → 语音」里配好）

舞台的语音**复用宿主同一条链路**，插件里没有另一套 TTS/ASR 配置：

| 能力 | 配置位置 | 舞台上的表现 |
| --- | --- | --- |
| 朗读回复（TTS） | 设置 → 语音 → TTS 供应商 + API Key | 舞台开着时新 AI 回复自动朗读（配了才念，没配只显示文字）；与主界面「播放这条消息的语音」共用播放器（会抢占、有缓存） |
| 语音输入（ASR） | 设置 → 语音 → 语音识别（阿里百炼 / 小米 MiMo）+ Key | 输入行、发送键左边的 🎤：点一下开始说，再点（变 ⏹）结束并**自动发送**；未配置时按钮隐藏 |

- 朗读用 `host.speak` / `host.speechConfigured` / `host.stopSpeech`，口型幅度由宿主广播的 `voice-energy` 事件驱动（经 `host.on('voice-energy', …)` 订阅）。
- 语音输入用 `host.dictate` / `host.dictationConfigured` / `host.dictationState`；麦克风按钮外观在舞台打开期间跟随宿主的 `voice-state` 事件刷新，关闭舞台即停止监听。

## 启停与生命周期

- 插件总开关在 `设置 → 插件`；「退出 Galgame」「✕」或设置窗里的开关切换只收起对应界面，不改动插件启用状态。
- **停用插件**会：收起剧情层与情景演绎舞台、停止 TTS 播放与正在进行的录音、停掉对话轮询 / 打字机 / 粒子与渲染动画 / 鼠标跟随定时器、退订 `voice-state` 与键盘监听、退订静音/水印标签处理器、摘除本插件提示词。
- **重新启用插件**恢复上述能力与标签处理，但**不会自动弹出界面**，等用户点入口再打开；插件设置与选中模型记忆保留在 `host.storage`。

## 技术说明

| 文件 | 作用 |
| --- | --- |
| `index.js` | 唯一注册点（`ElainaMods.register('galgame', factory)`）：剧情层 + 提示词合成 + 总生命周期 `start()` / `stop()` |
| `index-live2d.js` | 情景演绎舞台实现主体：渲染、口型、表情/动作/情绪、模型尺寸、标签处理与 `stageApi` |
| `register.js` | 情景演绎装配：顶栏 `header.actions` 按钮、`settings.modal` 设置窗插槽，调用 `initLive2DCore` |
| `settings-panel.js` / `panel.html` | 情景演绎设置面板的行为与结构（DOM 由设置窗首次打开时才插入） |
| `skills/scenario-stage/SKILL.md` | 随附技能：教 AI 用标签调背景与表现 |
| `style.css` | 剧情层 + 舞台 + 设置面板样式（manifest `styles` 声明，随插件启用/停用生效或失效） |

实现要点：

- **跨脚本共享走 `GalgameBridge`**：`manifest.scripts`（`register.js` → `index-live2d.js` → `settings-panel.js`）先于 `entry`（`index.js`）注入；
  `index-live2d.js` 与 `settings-panel.js` 只把装配函数挂到 `GalgameBridge`（`initLive2DCore` / `initSettingsPanel`），舞台 api 局部引用挂在 `GalgameBridge.stage`，不挂 `window.__*` 私有全局。
- **舞台服务只注册一次**：`stageApi` 经 `host.service('live2d', stageApi)` 注册；插槽（顶栏按钮、设置窗）、`host.on` 与提示词都是宿主贡献项，停用由宿主收回、启用由宿主挂回。
- **幂等启停**：宿主只在「正常停用后重新启用」调插件 `api.setEnabled(true)`，首次加载/`loadOne` 跑完工厂直接置 `ready`。
  所以工厂末尾先调一次 `start()`，`api.setEnabled(on)` 在 `on=true` 时也调同一个幂等 `start()`（内部判重，不重复挂监听/定时器/标签处理器）；`setEnabled(false)` 调 `stop()` 彻底清理。
- **提示词只有一段**：同一插件内 `host.setPromptHint` 是覆盖而非拼接。剧情层 `<scene>` 说明与舞台表现指南统一由 `index.js` 的 `syncSceneHint()` 合成一次注入：
  剧情层 `close()` 只重新合成（去掉 `<scene>` 段、保留舞台指南），插件 `stop()` 才调 `host.clearPromptHint()`。
- **模型列表与资源 URL 都走前置 api**：`refreshModelList()` 统一调 `live2d-models` 的 `api.list()`（等待原生播种 Promise 并先消费 `takeRenames()`），
  不再各自 `fetch('/api/live2d/models')`；模型内文件 URL 由 `api.assetUrl(name, rel, bundled)` 生成（内置模型传 `bundled` 标记，相对路径分段编码由它负责）。

## 已知限制

- 舞台或剧情层右上角的退出按钮只收起界面，**不会停用插件**；插件总开关在 `设置 → 插件` 里。
- 背景图文件格式与标签由 `scene-backgrounds` 资源包维护，本插件只消费它的清单。
- 部分 Live2D 模型没有绑定眉毛 / 微笑参数，情绪里的「皱眉」「挑眉」在那类模型上无法表达。
- Live2D 在手机（APK）端未实测。
