# ElainaChat Mod · 插件商店与官网

本仓库承载两样东西，都以 GitHub Pages 静态托管（`https://xyz921746.github.io/web/`）：

- **插件商店索引**：`store/index.json`（人工维护）+ `store/community.json`（`elainachat-mod` topic 自动收录）+ `store/packages/*.zip`，应用内「插件市场」由服务端自动拉取并合并这两份索引，用户不需要手动填写索引地址；
- **官网**：`index.html` / `catalog.js` / `models/` 等静态页。

程序本体（宿主）在 [`XYZ921746/ElainaChat-mod`](https://github.com/XYZ921746/ElainaChat-mod)；本仓库只放插件生态与官网，**改宿主请去那边提 PR**。

## 目录结构

| 路径 | 放什么 |
| --- | --- |
| `plugins/<id>/` | 插件源码：`manifest.json` + `index.js`（+ 样式 / 资源 / README.md） |
| `store/index.json` | 商店索引：每个插件一条，人工字段 + 打包产物信息 |
| `store/community.json` | 自动收录索引：由 `scripts/scan-topic.mjs` 扫描 GitHub topic 生成，未审核 |
| `store/packages/` | 打包产物 `<id>-<版本>.zip`（zip 根目录直接是文件，不要再套一层目录） |
| `store/models.json` | Live2D 模型索引（与插件索引平行，投稿走 `models/submit/` 页） |
| `scripts/scan-topic.mjs` | 扫描 `elainachat-mod` topic，校验根目录 `manifest.json`，生成 `store/community.json` |
| `.github/workflows/community.yml` | 每 6 小时跑一次扫描并提交索引；也可在 Actions 页手动触发 |

## 自动收录（打 topic，无需 PR）

不想走 PR 的话，把插件放在自己的 GitHub 仓库里即可：

1. 仓库**根目录**放 `manifest.json`（至少有 `id`、`name`、`version`、`entry`；`id` 只能用字母 / 数字 / `.` / `_` / `-`，最长 64 字符）；
2. 仓库 **About → Topics** 加 `elainachat-mod`；
3. 等定时扫描（`.github/workflows/community.yml`，每 6 小时一次）把仓库收进 `store/community.json`，应用内市场和商店页会自动显示；维护者也可以在 GitHub Actions 的 `community-index` 里点 **Run workflow** 立即扫描。

- 一个仓库只放一个插件，`manifest.json` 必须在仓库根目录；安装包由 GitHub 源码 zip（codeload）现场生成，所以不要把大二进制或构建产物提交进仓库。
- 自动收录的条目一律按**第三方·未审核**处理（客户端「第三方插件（未审核）」分区、商店页卡片带「未审核」角标），不会自动标 `reviewed`。
- 应用内「插件市场」由服务端自动拉取并合并 `store/index.json` 与 `store/community.json`，带缓存与多源回退；终端用户不需要填写索引地址。
- 想进普通列表、带「第三方·已审核」角标，仍然走下面的源码 PR。
- 从索引移除：删掉 topic 或仓库；下次扫描后条目消失。

## 插件投稿指南（fork + PR）

投稿 = **fork 本仓库 → 加插件 → 发 PR**。合并即上架：Pages 自动重新发布，应用内市场立刻可装。Issues 投稿通道已下线。

**审核分级与投稿方式一一对应**——提交什么，决定你的插件落在哪一档：

| 投稿方式 | 审核状态 | 客户端展示 |
| --- | --- | --- |
| **PR 提交插件源码**（`plugins/<id>/`） | **第三方·已审核**（自动通过：代码进仓库就可见可审，合并即审核） | 普通列表，卡片带「第三方·已审核」绿色角标，无警告 |
| **只提交 release 下载地址**（源码不进仓库） | **第三方·未审核** | 「第三方插件（未审核）」分区（默认收起），卡片「未审核」角标，分区顶部警告「未经审核，请谨慎下载使用」 |
| **仓库打 `elainachat-mod` topic**（自动收录） | **第三方·未审核** | 同上；后续补源码 PR 才转已审核 |

源码进仓库是对自己插件最有利的投稿方式：审核是自动的、上架进普通列表、更新也走 PR（用户看得见改了什么）。

### 步骤（源码投稿，推荐）

1. **Fork 本仓库**，从 `main` 建一个分支（名字随意，如 `add/my-mod`）。
2. **放入插件源码**：`plugins/<id>/`，其中 `<id>` 与 `manifest.json` 里的 `id` 一致（小写字母 / 数字 / 连字符）。
   - 清单里**显式写 `id`**；不要占用宿主的 API 前缀与静态地址（撞名会被拒绝装载）。
   - 大二进制（Live2D 模型等）不要打进插件目录——它们属于 `store/models.json` 那条线。
   - 从零写插件：跟着宿主仓库的 [`skills/mod-authoring-guide`](https://github.com/XYZ921746/ElainaChat-mod/tree/main/skills/mod-authoring-guide)
     走（快速开始、manifest / host API 契约速查、给 AI 注册 Agent 工具、零错误清单）。
3. **登记索引**：在 `store/index.json` 的 `plugins` 数组加一条：
   - 必填：`id` / `name` / `version` / `kind`（`ui` 界面 / `resource` 资源）/ `author` / `license` / `description`；
   - `thirdParty: true` + `reviewed: true`（社区源码投稿的标准组合）；
   - `downloadUrl` / `sizeBytes` 先按预期值占位（`https://xyz921746.github.io/web/store/packages/<id>-<版本>.zip`），
     打包后由维护者校正；`usage`（商用授权）与 `readmeUrl`（插件说明）尽量给全。
4. **发 PR**：标题 `[插件投稿] <名字>`，PR 模板自带检查单，逐项打勾。维护者合并 = 审核通过，无额外等待。
5. **打包上架**：`store/packages/<id>-<版本>.zip` 与索引产物字段校正由维护者完成；作者愿意自带 zip 的话，PR 里附上即可。

### 步骤（只提交 release 地址）

1. 把插件 zip 发布到**你自己仓库的 Release**（或稳定网盘直链），链接必须长期有效。
2. Fork → 在 `store/index.json` 加一条：`thirdParty: true`（**不要写 `reviewed`**）+ 上述必填字段，`downloadUrl` 填直链。
3. 发 PR。合并后进「第三方插件（未审核）」分区，客户端自动显示未审核警告。
4. 之后任何时候补交源码（PR 到 `plugins/<id>/`），维护者确认后在索引里补 `reviewed: true`，即转「已审核」。

### 审核底线（PR 会被拒的情况）

- 代码与资源**无权分发**，或拒绝提供源码地址（源码投稿路径的前提）；
- `manifest.json` 缺 `id`、或与已有插件 / 宿主地址冲突；
- zip 结构不对（多套一层目录）、夹带大二进制；
- 明显恶意行为：偷数据、未声明的外联、伪装成宿主界面骗授权。

### 更新已有插件

同一套流程：fork → 改 `plugins/<id>/` → 索引里 `version` 抬版本 → PR 标题 `[插件更新] <名字>`。已审核插件跟着源码走：更新也是 PR，用户与审查者都能看到改了什么；只交 release 地址的插件更新后仍是未审核状态。

自动收录的插件不需要发 PR 更新：把改动 push 到自己的仓库，下一次定时扫描会刷新 `store/community.json` 里的版本与描述；要转「已审核」再走上面的源码 PR。

## License

- 宿主与官方插件：GPLv3（见 ElainaChat-mod 仓库）；
- 第三方插件的授权以 `store/index.json` / `store/community.json` 各条目的 `license` / `usage` 字段为准。
