# PhotoMagic 项目进度与跨设备交接清单

> 本文档记录 PhotoMagic 截止到当前的完整开发进度、验收状态、技术决定与换机复现步骤。切换电脑（Windows / macOS）或开启新会话时，优先阅读本文件与最近一份评测报告 [docs/reviews/M3-01.md](docs/reviews/M3-01.md)。

**最后更新**：2026-12-27  
**当前阶段**：`v0.3.0-m3`（M1/M2 二轮返修 `PM-005`–`PM-008` 与 **M3 保守基础自动修正 `R09 / T14–T16`** 桌面验收全部通过并已本地提交 → **等待复评及 iPhone 真机/实拍样片验收后再进入 M4**）

---

## 一、阶段总览

| 阶段 | 范围 | 对应需求 | 对应验收 | 当前状态 | 交付报告 / 教程 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 选图、本地解码、方向归一、全尺寸重编码另存独立副本、复开核对 | R01–R03 | T01–T06 | **桌面闭环与二轮返修全部通过；iPhone 真机与实拍 HEIC 待测** | [M1-01](docs/reviews/M1-01.md) · [独立评审 01](docs/reviews/M1-M2-audit-01.md) · [独立复评 02](docs/reviews/M1-M2-audit-02.md) · [M3-01](docs/reviews/M3-01.md) |
| **M2** | 单张手动编辑（构图裁剪/拉直/旋转、晴窗/暖杏/银盐、亮度/色温/鲜艳、白边/黑边/拍立得、原图对比、撤销/重做/重置） | R04–R08 | T07–T13 | **桌面闭环与二轮返修全部通过；iPhone 真机与实拍审美待评** | [M2-01](docs/reviews/M2-01.md) · [M2-02](docs/reviews/M2-02.md) · [M3-01](docs/reviews/M3-01.md) |
| **M3** | 保守基础自动修正（轻微摆正、曝光优化、独立开关、低置信度跳过、手调优先与迟到结果隔离） | R09 | T14–T16 | **桌面闭环与异步隔离测试通过；待复评与实拍验证** | [M3-01 交付报告](docs/reviews/M3-01.md) |
| **M4** | 12 款原创滤镜库、收藏与「我的滤镜」持久化、底片栏多张切换、批量复制风格与整组撤销、批量导出与重试、多端复测 | R10–R12 | T17–T22 | 未开始（待 M3 复评后启动） | — |

---

## 二、当前核心模块与测试总览（v0.3.0-m3）

### 1. 应用源码（TypeScript + React 19 + Vite 8，零新增第三方依赖）
- **核心管线**：
  - `src/core/formatDetect.ts`、`src/core/metadata.ts`、`src/core/orientation.ts`、`src/core/decode.ts`（含 `PM-006` 全透明通道 PNG 无损识别）
  - `src/core/geometry.ts`、`src/core/frames.ts`、`src/core/filters.ts`（Stage ④ 先自动曝光 EV、再手动亮度/色温，Stage ⑤ 滤镜与鲜艳度）、`src/core/history.ts`
  - `src/core/autoAdjust.ts`：**M3 本地离线分析引擎**（Sobel + 精细角度霍夫长线累积摆正，0.4°–3.0° 且保留面积 ≥90%，透视/斜坡/台阶/宠物保守跳过；直方图分位保守曝光 ±0.5 EV，夜景/逆光/日落高光保护）
  - `src/core/pipeline.ts`、`src/core/naming.ts`、`src/core/exportNotices.ts`、`src/core/save.ts`（含 `PM-003` 同名拦截、`PM-006` 透明外框、`PM-008` 魔数校验与严格递减降尺寸）
- **界面与状态隔离**：
  - `src/components/AutoAdjustBar.tsx`：单行胶囊摘要与独立开关抽屉
  - `src/components/CropWorkspace.tsx`（`PM-007` 自适应角标与小框平移）、`src/components/EditorPanels.tsx`、`src/components/PhotoCanvas.tsx`（`PM-010` 拖动 720 px + rAF 合并）
  - `src/App.tsx` & `src/styles/app.css`：`PM-004` 导出隔离、`PM-005` 未确认下载保编辑与 60 条历史上限修订号修复、`PM-008` 连续失败收敛、M3 异步分析隔离/手调接管优先/裁剪影响二次确认

### 2. 自动化测试与交付报告
- `scripts/generate-samples.py`：生成 S1、S3、S4、S5、S6 全部公开可复现样片（含 `s6_alpha_252.png`、`s6_alpha_edge_col_4k.png`）
- `tests/core.test.ts`：Vitest 单元测试（**22 / 22 通过**，含 S3/S4/S5 算法离线评估与历史上限测试）
- `scripts/e2e-m1.mjs`、`scripts/e2e-m2.mjs`、`scripts/e2e-audit-fixes.mjs`、`scripts/e2e-m3.mjs`：四套真 Chrome 端到端测试全绿，零外链、零上传
- 报告留档：`docs/reviews/M1-01.md`、`M2-01.md`、`M1-M2-audit-01.md`、`M2-02.md`、`M1-M2-audit-02.md`、`M3-01.md`

---

## 三、验证汇总与明确缺口

### 已通过（Windows 10 · Node v24.13.0 · Yarn 1.22.22 · Chrome 160.0.8195.45 · Pillow 12.2.0）
- `yarn build`：通过（主 JS `329.83 kB` / gzip `102.41 kB`，CSS `31.33 kB` / gzip `6.17 kB`）
- `yarn test`：**22 / 22 通过**
- `yarn test:e2e`：**4 / 4 套全绿**（`T01–T06`、`T07–T13`、`PM-003–PM-010` 二轮补漏、`T14–T16`）

### 明确待测缺口（严禁当作已通过）
- **PM-001（iPhone 真机与实拍 S2 样本）**：真机 Safari 相册/文件双入口、实拍 HEIC/HDR/P3/实况、系统分享保存去向、手指触控与内存。
- **PM-002（实拍样片主观评审）**：用真实旅行风景、建筑街景与宠物原片评审三款滤镜与 M3 自动摆正/曝光表现。

---

## 四、复现与真机命令

```bash
yarn install
python scripts/generate-samples.py
yarn build
yarn test
yarn test:e2e
# iPhone 真机局域网调试：
yarn dev:https
```
