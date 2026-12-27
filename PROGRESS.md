# PhotoMagic 项目进度与跨设备交接清单

> 本文档记录 PhotoMagic 截止到当前的完整开发进度、验收状态、技术决定与换机复现步骤。切换电脑（Windows / macOS）或开启新会话时，优先阅读本文件与最近一份评测报告 [docs/reviews/M3-02.md](docs/reviews/M3-02.md)。

**最后更新**：2026-12-27  
**当前阶段**：`v0.4.0-m4a`（M3 首轮返修 `PM-011`–`PM-016` 与 **M4-A 12 款滤镜库及「我的滤镜」`R10 / T17–T18`** 桌面全量验收通过并已本地提交 → **等待独立复评后再启动 M4-B `R11–R12` 多图与批量处理**）

---

## 一、阶段总览

| 阶段 | 范围 | 对应需求 | 对应验收 | 当前状态 | 交付报告 / 评测记录 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 选图、本地解码、方向归一、全尺寸重编码另存独立副本、复开核对 | R01–R03 | T01–T06 | **桌面闭环与返修全部通过；iPhone 真机与实拍 HEIC 待测** | [M1-01](docs/reviews/M1-01.md) · [独立评审 01](docs/reviews/M1-M2-audit-01.md) · [独立复评 02](docs/reviews/M1-M2-audit-02.md) |
| **M2** | 单张手动编辑（构图裁剪/拉直/旋转、滤镜、亮度/色温/鲜艳、白边/黑边/拍立得、原图对比、撤销/重做/重置） | R04–R08 | T07–T13 | **桌面闭环与返修全部通过；iPhone 真机与实拍审美待评** | [M2-01](docs/reviews/M2-01.md) · [M2-02](docs/reviews/M2-02.md) |
| **M3** | 保守基础自动修正（轻微摆正、曝光优化、独立开关、低置信度跳过、手调优先与迟到结果隔离） | R09 | T14–T16 | **首轮返修（`PM-011`–`PM-016`）与 32 样片回归全部通过；待复评与真机/实拍验证** | [M3-01](docs/reviews/M3-01.md) · [M3 独立评审 01](docs/reviews/M3-audit-01.md) · [M3-02 交付报告](docs/reviews/M3-02.md) |
| **M4-A** | 12 款原创滤镜库（4 组 + 原色单列）、收藏、个人滤镜「我的滤镜」保存/重名覆盖/应用/重命名/删除与存储容错 | R10 | T17–T18 | **桌面全量闭环通过；待复评与实拍滤镜审美评审** | [M3-02 交付报告](docs/reviews/M3-02.md) |
| **M4-B** | 底片栏多张切换、批量复制风格与整组撤销、批量导出与单张失败重试、多端复测 | R11–R12 | T19–T22 | 按要求暂缓（待本轮复评通过后启动） | — |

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
- 报告留档：`docs/reviews/M1-01.md`、`M2-01.md`、`M1-M2-audit-01.md`、`M2-02.md`、`M1-M2-audit-02.md`、`M3-01.md`、`M3-audit-01.md`、`M3-02.md`

---

## 三、验证汇总与明确缺口

### 已通过（Windows 10 · Node v24.13.0 · Yarn 1.22.22 · Chrome 160.0.8195.45 · Pillow 12.2.0）
- `yarn build`：通过（主 JS `355.82 kB` / gzip `109.43 kB`，CSS `38.69 kB` / gzip `7.17 kB`）
- `yarn test`：**26 / 26 通过**
- `yarn test:e2e`：**5 / 5 套全绿**（`T01–T18`、`PM-003–PM-016` 全回归）

### 明确待测缺口（严禁当作已通过）
- **PM-001（iPhone 真机与实拍 S2 样本）**：真机 Safari 相册/文件双入口、实拍 HEIC/HDR/P3/实况、系统分享保存去向、手指触控与内存。
- **PM-002（实拍样片主观评审）**：用真实旅行风景、建筑街景与宠物原片评审 12 款原创滤镜与 M3 自动摆正/曝光表现。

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
