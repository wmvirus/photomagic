# PhotoMagic 项目进度与跨设备交接清单

> 本文档记录 PhotoMagic 截止到当前的完整开发进度、验收状态、技术决定与换机复现步骤。切换电脑（Windows / macOS）或开启新会话时，优先阅读本文件与最近一份评测报告 [docs/reviews/M2-02.md](docs/reviews/M2-02.md)。

**最后更新**：2026-12-27  
**当前阶段**：`M2` 联合返修版（`v0.2.1-m2`）桌面主流程与 `PM-003`–`PM-010` 全部通过并已本地提交 → **iPhone 真机与实拍样片待验收，暂缓 M3**

---

## 一、阶段总览

| 阶段 | 范围 | 对应需求 | 对应验收 | 当前状态 | 交付报告 / 教程 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 选图、本地解码、方向归一、全尺寸重编码另存独立副本、复开核对 | R01–R03 | T01–T06 | **桌面主流程与 PM-003/004/005/006/008 返修通过；iPhone 真机与实拍 HEIC 待测** | [M1-01](docs/reviews/M1-01.md) · [独立评审 01](docs/reviews/M1-M2-audit-01.md) · [M2-02 返修报告](docs/reviews/M2-02.md) · [Vol.1 教程](tutorials/PhotoMagic-M1真实读写与本地图像引擎全链路实战.md) |
| **M2** | 单张手动编辑（构图裁剪/拉直/旋转、晴窗/暖杏/银盐三款首发滤镜、亮度/色温/鲜艳微调、白边/黑边/拍立得、原图对比、撤销/重做/重置） | R04–R08 | T07–T13 | **桌面主流程与 PM-006/007/009/010 返修通过；iPhone 真机与实拍审美待评** | [M2-01](docs/reviews/M2-01.md) · [M2-02 返修报告](docs/reviews/M2-02.md) |
| **M3** | 保守基础自动修正（轻微摆正、曝光优化、独立开关、低置信度跳过、迟到结果不覆盖手调） | R09 | T14–T16 | 暂缓（待 M1/M2 签收后启动） | — |
| **M4** | 12 款原创滤镜库、收藏与「我的滤镜」持久化、底片栏多张切换、批量复制风格与整组撤销、批量导出与重试、多端复测 | R10–R12 | T17–T22 | 未开始 | — |

---

## 二、已完成成果与返修加固清单（v0.2.1-m2）

### 1. 应用源码（TypeScript + React 19 + Vite 8）
- **配置与入口**：`package.json`（`0.2.1-m2`）、`yarn.lock`、`tsconfig.json`、`vite.config.ts`、`index.html`、`src/main.tsx`、`src/vite-env.d.ts`
- **状态与类型**：`src/types/photo.ts`（新增 `'blocked-same-name'` 保存状态）
- **核心管线与安全边界**：
  - `src/core/formatDetect.ts`、`src/core/metadata.ts`、`src/core/orientation.ts`、`src/core/decode.ts`：魔数鉴伪、EXIF/GPS/ICC/HDR/实况解析、单次方向归一、HEIC 原生 + 本地 `libheif-js` WASM 懒加载分包
  - `src/core/geometry.ts`：90° 旋转、±45° 拉直内接安全框（零空角）、精确像素边界取整、比例拟合、90° 选区重映射、平移与角点缩放
  - `src/core/filters.ts`：晴窗（75%）、暖杏（75%）、银盐（100%，与纯黑白缩略图一致）及亮度/色温/鲜艳度热循环优化实现（0% 恒等、50% 线性过渡、银盐 100% 严格中性黑白）
  - `src/core/frames.ts`：无框 / 白边 / 黑边 / 拍立得（底边 2.8 倍）外扩计算
  - `src/core/history.ts`：不可变配方历史栈（连续拖动折叠单步撤销、新操作清空重做、可撤销重置）
  - `src/core/pipeline.ts`：统一 `alpha: true` 上下文、仅绘四条外框边带保透明 PNG（PM-006）；降尺寸仅在严格变小时提供；导出前文件头魔数核验真实编码格式，拒绝假扩展名（PM-008）
  - `src/core/save.ts`：`showSaveFilePicker` 写入前检查同源句柄与同名拦截（PM-003），诚实反馈保存状态
- **界面与交互**：
  - `src/components/PhotoCanvas.tsx`：滑块拖动期间 `720 px + rAF` 合并渲染、抬手即时恢复 `1600 px`（PM-010）
  - `src/components/CropWorkspace.tsx`：四角 44×44 热区外延锚定，微选区中心可平稳移动（PM-007）
  - `src/components/EditorPanels.tsx`：缩略图按卡独立 memo 化且与点选强度严格一致；比例横滑栏增加右侧渐变与 `›` 滑动线索（PM-009）
  - `src/App.tsx` & `src/styles/app.css`：导出期间禁换图与 `exportRunId/photoId/revision` 归属校验、系统交付阶段去除虚假取消按钮（PM-004）；全入口统一未保存修改/裁剪草稿保护弹窗（PM-005）；320×568 窄屏构图与 375×667 精简导出页（重要风险可见、常规说明折叠、保存按钮首屏直达，PM-009）

### 2. 自动化测试与交付文档
- `scripts/generate-samples.py`、`scripts/verify-image.py`：公开样片 S1 / S5 / S6 生成与独立 Pillow 像素/元数据/透明度/中性灰校验
- `tests/core.test.ts`：Vitest 单元测试（**18/18 通过**）
- `scripts/e2e-m1.mjs`、`scripts/e2e-m2.mjs`、`scripts/e2e-audit-fixes.mjs`：三套真 Chrome E2E 自动化验证（完整覆盖 `T01–T13` 与 `PM-003`–`PM-010` + 零外链/零上传审计）
- 报告留档：`docs/reviews/M1-01.md`、`docs/reviews/M2-01.md`、`docs/reviews/M1-M2-audit-01.md`、`docs/reviews/M2-02.md` 及配套实拍截图

---

## 三、当前验证状态与明确缺口

### 已通过（Windows 10 · Node v24.13.0 · Yarn 1.22.22 · Chrome 160.0.8195.45 · Pillow 12.2.0）
- `yarn build`：TypeScript 严格检查 + Vite 生产构建通过（主 JS `311.25 kB` / gzip `96.18 kB`，CSS `28.10 kB` / gzip `5.71 kB`）
- `yarn test`：**18 / 18 通过**
- `yarn test:e2e`（`e2e-m1.mjs` + `e2e-m2.mjs` + `e2e-audit-fixes.mjs`）：
  - **M1 回归（T01–T06 桌面项）**：全部通过
  - **M2 回归（T07–T13 桌面项）**：全部通过
  - **返修专项（PM-003 至 PM-010 + 滤镜缩略图一致性）**：全部通过；其中 12MP 拖动调色实测中位 `18.6 ms` / P95 `19.8 ms`（修复前 92 ms / 109 ms）；320×568 构图底栏 `y=560`、375×667 导出按钮 `y=419`；透明 PNG 无框/白边/黑边/拍立得 4 种模式预览与导出均保持完整 RGBA。

### 待测缺口（严禁当作已通过）
- **PM-001（iPhone 真机与实拍 S2 样本）**：真机 Safari 相册/文件双入口、实拍 HEIC/P3/HDR/实况、真机触控、内存与系统保存去向。
- **PM-002（实拍样片滤镜审美评审）**：需用真实风景、建筑、宠物原片评审晴窗/暖杏/银盐（含暖杏在白毛/白墙/日落 50% vs 75% 对照）。

---

## 四、干净环境复现与真机调试命令

```bash
yarn install
python scripts/generate-samples.py
yarn build
yarn test
yarn test:e2e
# iPhone 真机局域网调试：
yarn dev:https
```

---

## 五、下一步规划

1. 完成独立评审复测与 iPhone 真机/实拍样片验证（`PM-001`、`PM-002`）。
2. M1/M2 签收后启动 **M3（保守基础自动修正：`R09 / T14–T16`）**。
