# PhotoMagic 项目进度与跨设备交接清单

> 换电脑先看 [交接与启动步骤](HANDOFF.md)。本轮基线为 [开发方交付](docs/reviews/M3-02.md) 和 [独立复评及返修标准](docs/reviews/M4A-audit-01.md)。接手时核对最新提交和未提交修改，按对应版本判断结果。

**暂停点**　2026-12-28，应用 `v0.4.0-m4a`，已评代码 `d20a032`。M3 桌面返修复评通过，M4-A 部分通过。当前仍是单张编辑。评审建议有条件进入 M4-B，尚未验收任何多图功能。

## 下一轮先做什么

| 顺序 | 事项 | 完成时需要的证据 |
| --- | --- | --- |
| 用户先试 · 待开始 | **PM-002 个人实拍滤镜试片**，可与开发并行，不必等多选。按[试片单](docs/REAL_PHOTO_TEST.md)在当前版逐张试旅行风景、城市建筑或夜街、宠物 | 先记录用户愿意留下哪张，再记样片代号、强度、局部问题和另存复开结果。没有本人反馈时保持待评 |
| 返修 · 待复测 | PM-017 高优先级，双页面保存会丢失个人滤镜或收藏。PM-018 未识别的版本静默套用当前配方。PM-019 竖图选完滤镜后难以同时看全图和调强度 | 按[原始复现步骤](docs/reviews/M4A-audit-01.md)验证两页增删改、版本回退提示、窄屏选择后收起及强度条可达性 |
| 可并行 · 待开发 | T19 多选、追加、移除和逐张编辑 | S7 混合 20 张，快速切换后核对至少三张独立的构图、滤镜、微调及迟到分析结果 |
| 随后 · 待开发 | 建议以上返修复测通过、T19 状态稳定后再接 T20 批量套用和 T21 批量导出 | 默认只传滤镜和强度，边框可选。验证整组撤销、同名保护、取消和单张重试 |
| 设备验证 · 待实测 | PM-001 的 iPhone 实机读写可先测。T22 完整流程留待多图功能可用 | iPhone、PC、Mac 分列。实拍 HEIC、HDR、P3、实况与系统保存结果需各自留证 |

**调色未定稿。** 当前彩色默认 75%，黑白默认 100%。上轮建议对比暖杏 50% 与 75%、海风与晴窗的辨识度、夜航的暗部。先收集本人的原版偏好，再评候选版。更改内置曲线前先解决 PM-018。尚未批准更改默认值、增加或合并滤镜。

---

## 一、阶段总览

| 阶段 | 范围 | 对应需求 | 对应验收 | 当前状态 | 交付报告 / 评测记录 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 选图、本地解码、方向归一、全尺寸重编码另存独立副本、复开核对 | R01–R03 | T01–T06 | **桌面闭环与返修全部通过；iPhone 真机与实拍 HEIC 待测** | [M1-01](docs/reviews/M1-01.md) · [独立评审 01](docs/reviews/M1-M2-audit-01.md) · [独立复评 02](docs/reviews/M1-M2-audit-02.md) |
| **M2** | 单张手动编辑（构图裁剪/拉直/旋转、滤镜、亮度/色温/鲜艳、白边/黑边/拍立得、原图对比、撤销/重做/重置） | R04–R08 | T07–T13 | **桌面闭环与返修全部通过；iPhone 真机与实拍审美待评** | [M2-01](docs/reviews/M2-01.md) · [M2-02](docs/reviews/M2-02.md) |
| **M3** | 保守基础自动修正、独立开关、手调优先与迟到结果隔离 | R09 | T14–T16 | PM-011～016 已按原复现路径通过桌面复评，实机和本人实拍待测 | [M3-01](docs/reviews/M3-01.md) · [原评审](docs/reviews/M3-audit-01.md) · [返修交付](docs/reviews/M3-02.md) · [复评](docs/reviews/M4A-audit-01.md) |
| **M4-A** | 12 款原创滤镜库、收藏与个人滤镜 | R10 | T17–T18 | 部分通过。单页主流程可用，另发现 PM-017～019。10 组样片、490 次导出已评，本人实拍待评 | [交付](docs/reviews/M3-02.md) · [独立评审](docs/reviews/M4A-audit-01.md) |
| **M4-B** | 底片栏多张切换、批量复制风格与整组撤销、批量导出与单张失败重试、多端复测 | R11–R12 | T19–T22 | 建议先做 T19，其余按上表推进 | [用例](docs/ACCEPTANCE.md) |

---

## 二、当前核心模块与测试总览（v0.4.0-m4a）

### 1. 应用源码（TypeScript + React 19 + Vite 8，零新增第三方依赖）
- **核心管线**：
  - `src/core/formatDetect.ts`、`src/core/metadata.ts`、`src/core/orientation.ts`、`src/core/decode.ts`
  - `src/core/geometry.ts`（含 `PM-015` 奇数安全框 1:1 裁剪精确像素宽高计算）、`src/core/frames.ts`、`src/core/history.ts`（`EditRecipe.straightenSource` 纳入撤销快照）
  - `src/core/filters.ts`：**12 款原创滤镜**（`clear/coast/field`、`apricot/amber/afternoon`、`pine/night/mist`、`silver/sketch/ink`）与独立 `original`，三款黑白在 100% 强度严格中性灰
  - `src/core/userStyles.ts`：**M4-A 收藏与个人滤镜持久化**（`localStorage` 严格参数白名单，绝不写入裁剪/旋转/摆正/自动曝光/边框；支持缺失基础滤镜回退与写入失败降级提示）
  - `src/core/autoAdjust.ts`：**M3 本地分析引擎 v2**（居中霍夫长线累积 + 135 px 短竖线局部梯度切线反证 + 下半幅自然绿坡保护 + 宽动态夜景/纯色/黄昏曝光保守门控，独立 32 样片 32/32 准确命中/跳过）
  - `src/core/pipeline.ts`、`src/core/naming.ts`、`src/core/exportNotices.ts`、`src/core/save.ts`
- **界面与状态隔离**：
  - `src/components/AutoAdjustBar.tsx`：`PM-011` 分析中可展开提前关闭项、`PM-012` 严格由 `recipe.straightenSource` 派生开关/摘要
  - `src/components/EditorPanels.tsx`：折叠态 5 卡片滤镜栏（`原色 + 3 精选 + 全部`）、展开态 4×3 实时缩略图滤镜库（4 分组 + `收藏` + `我的滤镜`）、微调面板「保存为我的滤镜」入口
  - `src/components/CropWorkspace.tsx`、`src/components/PhotoCanvas.tsx`、`src/components/Icons.tsx`
  - `src/App.tsx` & `src/styles/app.css`：`PM-011` 粘性迟到保护 `autoApplyBlockedRef`、`PM-016` 裁剪影响双画布可视化确认弹窗与 320 px 紧凑抽屉、M4-A 保存/重名覆盖/重命名弹窗与非阻塞存储提示

### 2. 自动化测试与交付报告
- `tests/core.test.ts`：Vitest 单元测试（**26 / 26 通过**，含独立 32 样片全量回归、`PM-015`、12 款滤镜与 `userStyles` 单元测试）
- `scripts/e2e-m1.mjs`、`scripts/e2e-m2.mjs`、`scripts/e2e-audit-fixes.mjs`、`scripts/e2e-m3.mjs`（含 `PM-011`–`PM-016`）、`scripts/e2e-m4a.mjs`（`T17–T18`）：**5 / 5 套真 Chrome 端到端测试全绿**，零外链、零上传
- [历次评审与交付](docs/reviews/)按版本留档。现有五套脚本通过后，仍需单独复现 PM-017～019 并验证修复。

---

## 三、验证汇总与明确缺口

### 已通过（Windows 10 · Node v24.13.0 · Yarn 1.22.22 · Chrome 160.0.8195.45 · Pillow 12.2.0）
- `yarn build`：通过（主 JS `355.82 kB` / gzip `109.43 kB`，CSS `38.69 kB` / gzip `7.17 kB`）
- `yarn test`：**26 / 26 通过**
- `yarn test:e2e` **5 / 5 套通过**，覆盖 T01–T18 和 PM-003～016 的桌面路径。真机和个人审美结论单列。

**换机演练**　2026-12-28 在原 Windows 电脑从 `git archive d20a032` 单独还原源码。使用本机 Yarn 缓存按锁文件离线安装，重新生成样片，构建、26 项单测及五套 E2E 均通过。五份网络记录中外部请求和上传均为 0。演练没有使用旧的样片或构建目录，尚未验证新电脑联网安装及远端推送结果。

### 明确待测缺口（严禁当作已通过）
- **PM-001（iPhone 真机与实拍 S2 样本）**：真机 Safari 相册/文件双入口、实拍 HEIC/HDR/P3/实况、系统分享保存去向、手指触控与内存。
- **PM-002（实拍样片主观评审）**：用真实旅行风景、建筑街景与宠物原片评审 12 款原创滤镜与 M3 自动摆正/曝光表现。

---

<a id="retest"></a>

## 四、复测环境与命令

仅试片可直接按 [HANDOFF.md](HANDOFF.md) 启动。以下为完整回归，另需能以 `python` 调用的 Python 3（本机 3.14.5）、Pillow 以及脚本能发现的 Chrome 或 Edge。建议在项目根目录使用虚拟环境。首次运行 `python -m venv .venv`，Windows PowerShell 用 `.\.venv\Scripts\Activate.ps1` 激活，macOS 用 `source .venv/bin/activate`。macOS 创建环境时可用 `python3`。

```bash
yarn install --frozen-lockfile
python -m pip install Pillow==12.2.0
python scripts/generate-samples.py
yarn build
yarn test
yarn test:e2e
```

样片生成脚本写入 `test-samples/`。另有 32 张受控样片来自仓库自带的 [归档](docs/reviews/assets/m3-audit-01/controlled-samples.zip)。E2E 需要先构建，会自行启动预览，使用 4179、4181、4183、4185、4186 端口。报告写到 `test-artifacts/`。不用把上台电脑的生成目录搬过来。

真机调试可在可信局域网单独启动 `yarn dev:https`，用 iPhone Safari 打开终端实际显示的 Network 地址。记录证书、访问、导入和保存情况。电脑上的 127.0.0.1 预览只供本机试片。
