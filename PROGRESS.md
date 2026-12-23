# PhotoMagic 项目进度与跨设备交接清单

> 本文档记录 PhotoMagic 截止到当前的完整开发进度、验收状态、技术决定与换机复现步骤。切换电脑（Windows / macOS）或开启新会话时，优先阅读本文件与最近一份评测报告 [docs/reviews/M1-01.md](docs/reviews/M1-01.md)。

**最后更新**：2026-12-24  
**当前阶段**：`M1`（`v0.1.0-m1`）代码与桌面验收完成 → **等待 iPhone 真机评测反馈后再进入 M2**

---

## 一、阶段总览

| 阶段 | 范围 | 对应需求 | 对应验收 | 当前状态 | 交付报告 / 教程 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 选图、本地解码、方向归一、全尺寸重编码另存独立副本、复开核对 | R01–R03 | T01–T06 | **桌面闭环通过；iPhone 真机与实拍 HEIC 待测** | [M1-01 评测报告](docs/reviews/M1-01.md) · [Vol.1 实战教程](tutorials/PhotoMagic-M1真实读写与本地图像引擎全链路实战.md) · [A5 PDF](tutorials/PhotoMagic-M1真实读写与本地图像引擎全链路实战.pdf) |
| **M2** | 单张手动编辑（构图裁剪/拉直/旋转、晴窗/暖杏/银盐三款首发滤镜、亮度/色温/鲜艳微调、白边/黑边/拍立得、原图对比、撤销/重做/重置） | R04–R08 | T07–T13 | 未开始（待 M1 评测确认） | — |
| **M3** | 保守基础自动修正（轻微摆正、曝光优化、独立开关、低置信度跳过、迟到结果不覆盖手调） | R09 | T14–T16 | 未开始 | — |
| **M4** | 12 款原创滤镜库、收藏与「我的滤镜」持久化、底片栏多张切换、批量复制风格与整组撤销、批量导出与重试、多端复测 | R10–R12 | T17–T22 | 未开始 | — |

---

## 二、M1 已完成成果清单

### 1. 应用源码（TypeScript + React 19 + Vite 8）
- **配置与入口**：`package.json`、`yarn.lock`、`tsconfig.json`、`vite.config.ts`、`index.html`、`src/main.tsx`、`src/vite-env.d.ts`
- **状态与类型**：`src/types/photo.ts`（`SourcePhoto`、`EditRecipe`、`ExportOptions`、`ConversionNotice`、`SaveDeliveryOutcome`，已为 M2–M4 预留统一配方结构）
- **核心图像与文件管线**：
  - `src/core/formatDetect.ts`：文件头魔数鉴伪（JPEG / PNG / HEIC / WebP / GIF / BMP）
  - `src/core/metadata.ts`：纯 TS 二进制解析（JPEG SOF 宽高、TIFF EXIF 方向 1–8 & GPS `0x8825`、XMP HDR/实况标记、APP2 ICC Display P3；PNG `IHDR/tRNS/iCCP/cICP/eXIf`；HEIC `colr/nclx/auxC`）
  - `src/core/orientation.ts`：EXIF 1–8 完整 2D 仿射变换矩阵与单次方向归一
  - `src/core/decode.ts`：内置 2×1 EXIF=6 微型 JPEG 运行时探针 + SOF 宽高交叉校验（防二次转向）、HEIC 原生优先 + 本地离线 `libheif-js` WASM 懒加载分包、真透明 PNG 像素扫描、预览图（<=1600px）与全尺寸原图分离及位图释放
  - `src/core/pipeline.ts`：预览与导出共用 `renderRecipeToCanvas` 管线，导出始终使用全尺寸 `photo.bitmap` 重编码，编码失败不静默缩图并给出明确降尺寸建议
  - `src/core/naming.ts`：`CopyNameTracker` 自动递增不重名（`*_PhotoMagic_001.jpg` / `_002.jpg`），MIME 与后缀严格一致
  - `src/core/exportNotices.ts`：按实际检测到的格式/透明通道/广色域/HDR/实况/GPS 动态生成事前转换与隐私提示
  - `src/core/save.ts`：诚实区分「本地生成副本」与「系统交付（`showSaveFilePicker` 确认写入 / `navigator.share` 交给系统处理 / `<a download>` 交给浏览器下载 / 取消 / 手势过期重试）」
- **UI 与主题**：
  - `src/styles/tokens.css` & `src/styles/app.css`：严格还原浅灰 `#EDEDEF` / 石墨 `#292B2F` + 莫兰迪绿 `#628574` / `#A1C4B1` 设计规范，无空按钮，适配安全区与 44×44 触控热区，桌面宽屏自动双栏
  - `src/hooks/useTheme.ts`、`src/components/Icons.tsx`、`src/components/PhotoCanvas.tsx`、`src/App.tsx`

### 2. 自动化测试、样片生成与交付文档
- `scripts/generate-samples.py`：一键生成 S1（横竖图、4000×3000 四角色块网格、全部 8 种 EXIF 旋转/镜像样本）与 S6（损坏/空文件/不支持格式、真透明 PNG、测试 GPS EXIF、27MP `6000×4500` 大图、合成 P3/HDR 标记图）
- `scripts/verify-image.py`：独立 Pillow 校验器（核对像素、格式、EXIF/GPS 残留、四角色块与 Alpha 通道）
- `tests/core.test.ts`：Vitest 单元测试（**7/7 通过**）
- `scripts/e2e-m1.mjs`：真 Chrome Playwright 端到端验收脚本（覆盖 T01–T06 桌面项 + 网络零外链/零上传审计 + 自动截图）
- `docs/reviews/M1-01.md` + `docs/reviews/assets/m1-01/*.png`：M1 正式交付报告与 7 张实拍截图
- `tutorials/`：Vol.1 深度复盘教程 Markdown、莫兰迪绿版 A5 手机阅读 PDF 及 `build_pdf.py`

---

## 三、当前验证状态与明确缺口

### 已通过（Windows 10 · Node v24.13.0 · Yarn 1.22.22 · Chrome 160.0.8195.45 · Pillow 12.2.0）
- `yarn build`：TypeScript 严格检查 + Vite 生产构建通过（主 JS 267.43 kB / gzip 83.49 kB；`libheif-bundle` 2,030.76 kB 独立按需懒加载）
- `yarn test`：7 / 7 通过
- `yarn test:e2e`：
  - `T01` 通过（选图、取消保留当前照片、换竖图完整显示无回写）
  - `T02` 桌面子集通过（4 类异常文件恢复且保留原图；透明 PNG 白底 JPEG 与保留透明 PNG 双路径验证通过）
  - `T03` 通过（EXIF 1–8 全通，导出 1200×800 正向无方向标签，复开无二次转向）
  - `T04` 通过（4000×3000 两次另存，原件 SHA-256 不变，副本 `_001.jpg` / `_002.jpg` 精准一致，解码 105 ms / 导出 295 ms）
  - `T05` 桌面子集通过（合成 P3/HDR 提示、模拟取消后诚实状态与重试下载）
  - `T06` 通过（全程外链请求 `0` / 上传请求 `0`；GPS & EXIF 100% 清除；27MP `6000×4500` 解码 159 ms / 全尺寸导出 674 ms；模拟编码失败后不静默缩图，用户选择降尺寸至 `4096×3072` 通过）

### 待测缺口（严禁当作已通过）
- **PM-001（iPhone 真机与实拍 S2 样本）**：
  - iPhone Safari 上「选择照片（相册入口）」与「从文件选取（原始 `.HEIC` 文件入口）」的实际接收格式、`libheif-wasm` vs 原生解码耗时与内存；
  - 实拍 Display P3、Apple HDR、实况照片的提示、保存去向与复开色准；
  - iOS Safari 通过 `navigator.share({ files })` 保存到相册 /「文件」与取消重试的真机体验。

---

## 四、换一台机器如何接着干（Windows / macOS 通用）

1. **拉取代码并安装锁定依赖**：
   ```bash
   git clone <你的仓库地址> photomagic
   cd photomagic
   yarn install
   ```
   > 如新机器没有全局 `yarn`，可运行 `corepack enable` 或 `npm install -g yarn`（或直接用正常的 `npm ci` / `yarn install`）。
2. **生成公开测试样片并跑完整桌面回归**（需 Python 3 + Pillow：`pip install pillow`）：
   ```bash
   python scripts/generate-samples.py
   yarn build
   yarn test
   yarn test:e2e
   ```
   > `scripts/e2e-m1.mjs` 已兼容 Windows 与 macOS 本机 Chrome/Edge 路径，开箱即用。
3. **启动局域网 HTTPS 服务供 iPhone 真机评测 M1**：
   ```bash
   yarn dev:https
   ```
   手机连接同一 Wi-Fi，在 iPhone Safari 访问 `https://<当前电脑局域网IP>:5173`，按 [docs/reviews/M1-01.md](docs/reviews/M1-01.md) 中的步骤实测 S2 并将结果补录进报告。

---

## 五、下次继续的明确下一步

1. **先完成 M1 真机评测与反馈**：在 iPhone 上实测 `S2` 与界面体验，决定 M1 是否需要返修（记录在 `docs/reviews/M1-01.md` 或新建 `M1-02.md`）。
2. **M1 通过后启动 M2（单张手动编辑，`R04–R08 / T07–T13`）**：
   - 接入底部四项工具栏（构图、滤镜、微调、边框）及顶部/照片区下方「原图对比」「撤销 / 重做」「重置本张」；
   - 实现构图（移动缩放裁剪框、原比例/自由/1:1/4:3/3:2/16:9、横竖切换、90° 旋转、手动拉直、取消/完成）；
   - 实现首发 3 款滤镜（晴窗 `clear`、暖杏 `apricot`、银盐 `silver`）与实时当前照片缩略图、0–100 连续强度；
   - 实现微调（亮度、色温、鲜艳度，各项独立归零）与边框（无框/白边/黑边/拍立得，向外扩展按短边百分比计算）；
   - 同步补跑 M1 关键回归与 M2 `T07–T13` 测试并输出 `docs/reviews/M2-01.md`。
