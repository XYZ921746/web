# 伊蕾娜立绘与情绪

**公共依赖插件**：提供一套立绘与一份情绪词表，供「Galgame 界面」「桌宠」等消费方共用。
它自己**不提供界面**（清单中 `hidden: true`）。

## 为什么单独做成一个插件

多个界面都需要同一套立绘与情绪识别。集中在一个资源包里可以避免图片重复打包、词表多处维护导致行为分叉：词表只改一处，所有消费方同时生效。

## 对外接口

消费方通过 `host.require('elaina-avatar')` 返回结果里的 `.api` 取用，不再挂全局变量。建议先在 `manifest.after` 声明 `"elaina-avatar"` 确保加载顺序，并在运行时检查 `r.ok`：

```js
const r = host.require('elaina-avatar');
if (r.ok) {
    r.api.src('happy');
}
```

| 成员 | 说明 |
| --- | --- |
| `EMOTIONS` | 情绪键数组（9 个：smirk / shy / calm / surprised / resigned / speechless / angry / confused / happy） |
| `LABELS` | 情绪键 → 中文名 |
| `fromText(text)` | 从文本识别情绪键，识别不到返回 `null` |
| `src(key)` / `url(key)` | 情绪键 → 立绘 URL（两者是同一个函数；未知键回落到 `calm`） |
| `isReady()` | 同步返回立绘资源当前是否可用：预载的 `p_calm.png` 已加载完成且 `naturalWidth > 0` 时为 `true`，加载中或失败为 `false`（资源加载失败时只打一次带插件前缀的警告日志） |
| `base()` | 返回当前立绘目录的 URL 基址（`.../img/`，字符串） |

## 资源基址

**不要**自己拼插件目录路径 —— 插件声明的 `id` 与实际安装目录名**可能不同**。
本插件内部用 `host.assetBase() + 'img/'` 计算基址；消费方取立绘直接用 `src(key)`，需要其它文件时用 `host.require('elaina-avatar')` 返回句柄上的 `r.url(rel)`（注意 `r.url` 在 require 返回对象上，立绘接口表里的 `url` 在 `r.api` 上）。

## 已知限制

- 立绘 9 张（`img/` 目录）**不入库**，走 Releases 分发；装的是"纯净版"APK 时需要单独下载
- 情绪词表是中文关键词匹配，不含语义理解 —— 识别不到时返回 `null`，由调用方决定回落成什么
