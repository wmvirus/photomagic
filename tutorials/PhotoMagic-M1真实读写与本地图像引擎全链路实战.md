<!--cover
emoji: 📷
title: PhotoMagic<br>M1 真实读写与本地图像引擎全链路实战
sub: 纯本地零上传 Web 图像管线 · 二进制魔数与 EXIF/PNG/HEIC 深度解析 · 零二次转向解码与 libheif-wasm 懒加载 · 诚实三段式另存与真浏览器 E2E 验收
date: 2026-12 · Vol.1 M1 基石篇（R01–R03 / T01–T06） · Windows / macOS / iPhone Safari
-->

# PhotoMagic M1 真实读写与本地图像引擎全链路实战

> 本篇是轻量个人修图工具 **PhotoMagic** 开发系列的第 1 篇（**Vol.1 · M1 基石篇**），完整复盘我们在一个晚上从零份代码目录出发，通读需求与设计交接稿、搭建 **React + TypeScript + Vite** 移动优先架构、手写**零外链二进制图像侦察与防二次转向解码引擎**、打通**共享像素导出管线与诚实三段式保存流**、落地**浅灰/石墨 + 莫兰迪绿**极简界面，并用 **Vitest + 真 Chrome Playwright + Python Pillow 独立像素复核**跑通 M1 桌面全链路验收的全过程。
>
> **本卷特别原则（深度工程 + 诚实评测）**：修图应用的第一条生命线不是滤镜有多花哨，而是**绝不上传私人照片、绝不覆盖原件、绝不把横竖拍反、绝不静默缩图、也绝不拿“弹出了系统菜单”冒充“已经存入相册”**。本卷把今晚写下的每一段关键源码、二进制字节偏移原理、8 种 EXIF 仿射矩阵直觉、5 个真实踩坑与排雷记录，以及桌面已验项 vs iPhone 真机待验项的清晰红线全部摊开讲透，配合实机渲染截图与双端命令，确保读完可以 100% 复现与接续 M2。

---

## 目录

- [第一部分：架构设计 — 为什么 M1 不做滤镜按钮，先死磕“真实读写”？](#第一部分架构设计--为什么-m1-不做滤镜按钮先死磕真实读写)
- [第二部分：工程底座与双入口选图 — 零外链轻量化与异步竞态防护](#第二部分工程底座与双入口选图--零外链轻量化与异步竞态防护)
- [第三部分：纯 TS 二进制法医 — 魔数鉴伪与 JPEG / PNG / HEIC 元数据侦察](#第三部分纯-ts-二进制法医--魔数鉴伪与-jpeg--png--heic-元数据侦察)
- [第四部分：零二次转向解码引擎 — EXIF 8 态仿射矩阵、运行时自检与 libheif-wasm 懒加载](#第四部分零二次转向解码引擎--exif-8-态仿射矩阵运行时自检与-libheif-wasm-懒加载)
- [第五部分：共享像素导出管线与诚实三段式保存 — 拒绝假成功与静默缩图](#第五部分共享像素导出管线与诚实三段式保存--拒绝假成功与静默缩图)
- [第六部分：浅灰 / 石墨与莫兰迪绿 — 还原日系克制美学的 M1 界面实现](#第六部分浅灰--石墨与莫兰迪绿--还原日系克制美学的-m1-界面实现)
- [第七部分：自动化验证闭环 — Pillow 逆向造样、真 Chrome E2E 与零上传审计](#第七部分自动化验证闭环--pillow-逆向造样真-chrome-e2e-与零上传审计)
- [第八部分：今晚全程 5 次真实工程排雷实录与 M1→M4 演进地图](#第八部分今晚全程-5-次真实工程排雷实录与-m1m4-演进地图)

---

## 第一部分：架构设计 — 为什么 M1 不做滤镜按钮，先死磕“真实读写”？

很多修图 Web App 的常见陷阱是：第一天就先把 4 个底部工具栏、十几张内置样片滤镜卡片和酷炫滑块全画出来，结果等到真在手机上选了一张 12MP 竖拍 HEIC 原图，瞬间暴露一堆致命伤——竖图被裁掉头脚、EXIF 方向转了两次变倒立、导出时误把屏幕上 1600px 的预览图当成 4000×3000 原图存下去、GPS 坐标原封不动带进副本、或者选了一张损坏图直接把正在修的照片冲没了。

因此 PhotoMagic 严格按照交接文档划分为 **M1 → M2 → M3 → M4** 四个递进阶段，M1 只做一件事并把它做透：**用真实照片完成本地选择 → 正确解码显示 → 经过真实像素处理路径重新编码为独立副本 → 诚实交付系统 → 重新打开核对**。界面上严格不摆任何未实现的 M2–M4 空按钮。

### 1.1 M1 纯本地零上传全链路架构图

```text
┌───────── 浏览器纯本地管线 (0 外链 / 0 上传) ─────────┐
│ [A] 选择照片  │  [B] 从文件选取(原始 HEIC)  │  [C] 拖拽 │
└─────────────────────────┬────────────────────────────┘
                          ▼
┌─ ① 二进制法医 (formatDetect.ts + metadata.ts) ───────┐
│ • 魔数鉴伪：JPEG / PNG / HEIC (ftyp)                  │
│ • 纯 TS 解析：SOF 尺寸 · EXIF 方向/GPS · P3/HDR/实况  │
└─────────────────────────┬────────────────────────────┘
                          ▼
┌─ ② 防二次转向解码器 (decode.ts + orientation.ts) ────┐
│ • JPEG/PNG：createImageBitmap → <img> 兜底            │
│ • HEIC：Safari 原生优先 → 失败懒加载 libheif-wasm     │
│ • 2×1 EXIF=6 探针 + SOF 校验 → 方向仅归一 1 次        │
│ • 产出：全尺寸 bitmap(导出) + <=1600px previewBitmap  │
└─────────────────────────┬────────────────────────────┘
                          ▼
┌─ ③ 状态严格三分 (types/photo.ts) ────────────────────┐
│  SourcePhoto(只读) │ EditRecipe(直通 M2–M4) │ UI State│
└─────────────────────────┬────────────────────────────┘
                          ▼
┌─ ④ 共享像素管线 (pipeline.ts) ───────────────────────┐
│ [预览] previewBitmap  ←→  [导出] 全尺寸 source bitmap │
│ • JPEG 95% / 透明 PNG 双选 · 默认清除 GPS 与旧 EXIF   │
│ • 失败不静默缩图：原尺寸重试 / 明确像素降尺寸导出     │
└─────────────────────────┬────────────────────────────┘
                          ▼
┌─ ⑤ 诚实三段式保存 (save.ts + naming.ts) ─────────────┐
│ • CopyNameTracker 递增命名 (_PhotoMagic_001.jpg...)   │
│ • 桌面：showSaveFilePicker → 已确认写入               │
│ • 移动：Web Share → 已交给系统，请在相册/文件确认     │
│ • 兜底：<a download> → 已交由浏览器下载               │
└──────────────────────────────────────────────────────┘
```

### 1.2 为什么 M1 必须“真正重编码”，而不能直接把源文件另存？

| 方案对比 | 直接 `Blob.slice` 复制源文件 | **M1 实际采用：解码 → 共享管线 → 重编码副本** |
|---|---|---|
| **能否证明后续 M2–M4 可用？** | ❌ 不能，连像素都没进过 Canvas | ✅ 提前验证 12MP / 27MP 全尺寸内存、Canvas 上限与编解码速度 |
| **EXIF 方向与隐私清理** | ❌ 原样携带旋转标签与 GPS 坐标 | ✅ 输出为正向像素，默认剥离 GPS、设备标识与旧缩略图 |
| **HEIC / 透明 PNG 转换** | ❌ 无法生成跨平台通用静态 JPEG 副本 | ✅ 完整验证 HEIC → JPEG、透明 PNG → 纯白底 JPEG / 透明 PNG |
| **代价与透明度** | 无损复制 | 有损重编码，因此在成片预览页**明确事前告知**用户「质量 95% 有损重编码，原文件不被修改」 |

---

## 第二部分：工程底座与双入口选图 — 零外链轻量化与异步竞态防护

### 2.1 技术选型、依赖锁死与包体实测

按开发指南优先验证移动网页方案，最终锁定以下版本并生成 [yarn.lock](file:///E:/project/photomagic/yarn.lock)：

| 依赖包 | 固定版本 | 许可证 | 用途与体积说明 |
|---|---|---|---|
| `react` / `react-dom` | `19.3.1` | MIT | 轻量状态与组件渲染 |
| `vite` / `@vitejs/plugin-react` | `8.4.5` / `6.4.0` | MIT | 构建、HMR 与局域网调试服务器 |
| `typescript` | `5.8.3` | Apache-2.0 | 严格模式 (`strict: true`) 类型防线 |
| `libheif-js` | `1.23.7` | LGPL-3.0 | 本地离线 HEIC WASM 回退解码（动态拆包，非 HEIC 零加载） |
| `vitest` / `playwright-core` | `5.1.2` / `1.66.1` | MIT / Apache-2.0 | 单元测试 + 调用本机 Chrome 真浏览器 E2E 验收 |
| `@vitejs/plugin-basic-ssl` | `2.3.0` | MIT | `yarn dev:https` 局域网 HTTPS 调试（解锁 iOS Safari Web Share） |

执行 `yarn build` 后的生产产物非常克制：
- `dist/index.html`：**0.80 kB**（gzip 0.40 kB）
- `dist/assets/index-*.css`：**13.65 kB**（gzip 3.27 kB）
- `dist/assets/index-*.js`：**267.43 kB**（gzip 83.49 kB）
- `dist/assets/libheif-bundle-*.js`：**2,030.76 kB**（gzip 727.73 kB，独立懒加载 chunk）
- **零 Google Fonts、零 CDN 图标库**：品牌花瓣图标与界面图标全由内联 SVG 实现（[src/components/Icons.tsx](file:///E:/project/photomagic/src/components/Icons.tsx)），字体直接走系统原生的 `Georgia` + `SF Pro / PingFang SC / Microsoft YaHei`，真浏览器网络审计全程**外链请求数为 0**！

### 2.2 为什么在界面上提供“两个”隐藏 `<input type="file">`？

iPhone Safari 有一个只有真做过移动相册开发才懂的细节：
- `<input type="file" accept="image/*,.heic,.heif">` 在 iOS 上唤起的是「照片图库」入口，iOS 经常会根据系统设置（自动兼容性转换）把手机里的 HEIC 偷偷转成 JPEG 再交给网页；
- 而**不带 `accept` 限制**的 `<input type="file">` 在 iOS 上可以直接让用户通过「选取文件」打开系统「文件」App 里的**原始 `.HEIC` 文件**，同时在桌面端也方便测试 S6 里的 `.txt` / `.gif` 等不支持格式！

因此在 [src/App.tsx](file:///E:/project/photomagic/src/App.tsx) 里我们设计了**主按钮「选择照片」+ 次级轻入口「从文件选取（支持原始 HEIC）」**，并在 `onChange` 里顺手解决了两个经典的浏览器选图坑：

```tsx
// src/App.tsx：双入口选图 + 重复选同文件修复 + 取消不改动当前照片
const handleInputChange = useCallback(
  (e: ChangeEvent<HTMLInputElement>, entrySource: SourcePhoto['entrySource']) => {
    const files = e.currentTarget.files;
    const selected = files && files.length > 0 ? files[0] : null;
    e.currentTarget.value = '';                              // ① 立刻清空 value，否则连续选同一张图不触发 onChange！
    if (!selected) {
      return;                                                // ② 用户取消选择器 -> 原地不动，绝不清空当前照片 (T01)
    }
    void handleFileLoad(selected, entrySource);
  },
  [handleFileLoad],
);
```

### 2.3 异步竞态防护与显存/内存释放（防“旧图回写”）

假设用户先选了一张 48MP 超大图（正在耗时解码），不等它解完又立刻换选了一张 2MP 小图。如果小图先解完、大图 500ms 后才解完并调用 `setPhoto`，就会发生灾难性的**旧画面覆盖新画面（T01 必查项）**，且遗弃的 `ImageBitmap` 会造成移动端 Safari 内存泄漏。

我们在 `handleFileLoad` 里用了 **`loadRunIdRef` 单调版本号 + `AbortController` + `disposeSourcePhoto`** 三重保险：

```tsx
// src/App.tsx：单调版本号 + AbortController 彻底杜绝旧异步任务回写
loadAbortRef.current?.abort();                               // ① 立即中止上一张仍在解码的任务
const abortController = new AbortController();
loadAbortRef.current = abortController;
const runId = ++loadRunIdRef.current;                        // ② 递增全局会话序号

const decoded = await decodePhotoFile(file, entrySource, abortController.signal);

if (runId !== loadRunIdRef.current) {                        // ③ 若已过期，立刻关闭 GPU 位图并丢弃，绝不写回 state
  disposeSourcePhoto(decoded);
  return;
}
const prevPhoto = currentPhotoRef.current;
setPhoto(decoded);
if (prevPhoto && prevPhoto.id !== decoded.id) {
  disposeSourcePhoto(prevPhoto);                             // ④ 及时释放旧照片的 bitmap 与 previewBitmap
}
```
同时，在 `catch` 分支里**只设置 `loadError` 提示条，绝不调用 `setPhoto(null)`**——这就天然满足了 `R02`：导入损坏图、0 字节文件或不支持格式时，当前已打开的正常照片纹丝不动！

---

## 第三部分：纯 TS 二进制法医 — 魔数鉴伪与 JPEG / PNG / HEIC 元数据侦察

永远不要轻信浏览器给的 `file.type` 或文件后缀名：把一个 `.txt` 改名为 `cat.jpg`，浏览器会乖乖告诉你 `file.type === "image/jpeg"`；而真正的 `.HEIC` 在 Windows Chrome 上 `file.type` 往往是空字符串 `""`！

### 3.1 魔数鉴伪（[src/core/formatDetect.ts](file:///E:/project/photomagic/src/core/formatDetect.ts)）

我们在解码前直接读入二进制 `Uint8Array`，用文件头魔数做一票否决：
- **JPEG**：前 3 字节为 `FF D8 FF`；
- **PNG**：前 8 字节严格匹配 `89 50 4E 47 0D 0A 1A 0A`；
- **HEIC / HEIF**：遵循 ISO BMFF 容器规范，偏移 `4..8` 为 ASCII `'ftyp'`，且主品牌（`8..12`）或兼容品牌列表（从偏移 `16` 起每 4 字节）命中 `heic / heix / hevc / hevx / mif1 / msf1` 等标准 HEIF 品牌；
- **WebP / GIF / BMP**：准确识别出真实类型，好在报错提示里直接告诉用户“检测到 GIF 格式，当前版本支持 JPEG、HEIC 与 PNG 照片”（而不是一句含糊的“加载失败”）。

### 3.2 零依赖二进制元数据解析器（[src/core/metadata.ts](file:///E:/project/photomagic/src/core/metadata.ts)）

为了在不引入任何第三方 EXIF 大包的前提下，拿到准确的方向、原始编码尺寸、GPS 存在性、广色域和疑似 HDR/实况标记，我们手写了约 290 行纯 TypeScript `DataView` 解析器，分别穿透三种容器：

1. **JPEG 段扫描（`inspectJpeg`）**：
   从 SOI（`FF D8`）之后的偏移 `2` 开始，逐段跳过 `0xFF` 填充字节并按大端 16 位段长步进，直到遇到图像扫描起点 `SOS (0xDA)` 立刻停下（绝不白扫后面几 MB 的压缩熵数据！）：
   - `SOF0 / SOF1 / SOF2 (0xC0–0xC2)`：读出未经 EXIF 旋转的**真实原始编码宽高** `(rawWidth, rawHeight)`——这是后面交叉验证“浏览器有没有自动转过方向”的金标准！
   - `APP1 (0xE1)`：
     - 若以 `Exif\0\0` 开头：进入 `parseTiffExif`，识别大小端标记（`II` Little-Endian / `MM` Big-Endian）、魔数 `42`，遍历 IFD0 读出 **`0x0112`（Orientation 1–8）** 与 **`0x8825`（GPSInfoIFDPointer）**，再按 `0x8769` 钻进 Exif 子 IFD 读 `0xA001`（ColorSpace）；
     - 若以 `http://ns.adobe.com/xap/1.0/\0` 开头：在 XMP 片段中检出 Apple/Google HDR 增益图标记（`hdrgm:` / `HDRGainMap`）与实况/动态照片标记（`ContentIdentifier` / `MotionPhoto`）。
   - `APP2 (0xE2)`：遇到 `ICC_PROFILE\0` 识别 `Display P3`、`BT.2020`、`Adobe RGB` 或 `sRGB`。
2. **PNG Chunk 扫描（`inspectPng`）**：
   从 8 字节签名后逐块读取 `IHDR`（宽高 + `colorType` 4/6 含 Alpha）、`tRNS`（调色板透明）、`sRGB`、`iCCP`（ICC 描述）、`cICP`（原色 `12 = Display P3`，传递函数 `16/18 = PQ/HLG HDR`）以及 `eXIf` 块。
3. **HEIC ISO BMFF 扫描（`inspectHeic`）**：
   在前 256 KB 元数据区检索 `colr` + `nclx` 二进制盒子的 `colour_primaries`（12=P3, 9=BT.2020）与 `transfer_characteristics`（16=PQ, 18=HLG），以及 `urn:com:apple:photo:2020:aux:hdrgainmap`、`content.identifier` 和内嵌 `Exif\0\0` 块。

> **为什么还要对 PNG 额外做像素级 Alpha 扫描（`detectActualAlpha`）？**
> 很多截图或导出工具会把一张**完全不透明**的照片存成 `colorType = 6`（RGBA）。如果只看 PNG 文件头就弹出“透明区域将以纯白铺底”的警告，会误导用户。因此在 [src/core/decode.ts](file:///E:/project/photomagic/src/core/decode.ts) 里，只有当 PNG 既有 Alpha 通道、又在缩略采样像素里真实扫到 `alpha < 250` 时，才把 `hasAlpha` 置为 `true` 并在成片预览给出白底警告与 PNG 切换开关！

---

## 第四部分：零二次转向解码引擎 — EXIF 8 态仿射矩阵、运行时自检与 libheif-wasm 懒加载

### 4.1 EXIF Orientation 1–8 的本质与 2D 仿射变换矩阵

手机竖拍或前置自拍时，摄像头传感器往往按固定横向写入像素，只在 EXIF 里记一个 `1` 到 `8` 的整数表示“看图时该怎么转/翻”。如果浏览器没帮我们转、我们忘了转，图就是歪的；如果浏览器已经帮我们转了、我们又照着 EXIF 再转一遍，图就会**二次转向彻底错乱（T03 核心考题）**！

在 [src/core/orientation.ts](file:///E:/project/photomagic/src/core/orientation.ts) 里，我们先严格推导并编码了全部 8 种 EXIF 方向到 Canvas 2D `ctx.transform(a, b, c, d, e, f)`（即 $x' = ax + cy + e,\; y' = bx + dy + f$）的精确映射：

| EXIF 值 | 含义（0th Row / 0th Col） | 输出宽高 | 变换动作 | Canvas `ctx.transform(a,b,c,d,e,f)` |
|---|---|---|---|---|
| `1` | Top-Left（正常正向） | `W × H` | 恒等 | 无 |
| `2` | Top-Right | `W × H` | 水平镜像 | `(-1, 0, 0, 1, W, 0)` |
| `3` | Bottom-Right | `W × H` | 旋转 180° | `(-1, 0, 0, -1, W, H)` |
| `4` | Bottom-Left | `W × H` | 垂直镜像 | `(1, 0, 0, -1, 0, H)` |
| `5` | Left-Top | `H × W` | 转置（主对角线翻转） | `(0, 1, 1, 0, 0, 0)` |
| `6` | Right-Top（最常见竖拍） | `H × W` | 顺时针 90° | `(0, 1, -1, 0, H, 0)` |
| `7` | Right-Bottom | `H × W` | 反对角线翻转 | `(0, -1, -1, 0, H, W)` |
| `8` | Left-Bottom | `H × W` | 逆时针 90°（顺时针 270°） | `(0, -1, 1, 0, 0, W)` |

### 4.2 双保险防二次转向：微型 2×1 JPEG 运行时探针 + SOF 宽高交叉校验

现代 Chrome / Safari / Firefox 在调用 `createImageBitmap(file, { imageOrientation: 'from-image' })` 时都会自动应用 EXIF 1–8，但不同旧版内核或 WebView 存在差异。我们不猜 UA，而是在 [src/core/decode.ts](file:///E:/project/photomagic/src/core/decode.ts) 内置了一个**仅 ~210 字节的 2×1 EXIF Orientation=6 合法 JPEG Base64 探针**：

```ts
// src/core/decode.ts：首次解码时花 <1ms 实测当前浏览器是否会自动应用 EXIF 方向
async function detectBrowserAutoExifOrientation(): Promise<boolean> {
  if (cachedBrowserAutoOrients !== null) return cachedBrowserAutoOrients;
  const blob = new Blob([base64ToBytes(PROBE_ORIENT6_JPEG_BASE64)], { type: 'image/jpeg' });
  const bmp = await createImageBitmap(blob);
  const autoOriented = bmp.width === 1 && bmp.height === 2;  // ① 2×1 + EXIF 6 若被自动旋成 1×2，说明浏览器已代劳
  bmp.close();
  cachedBrowserAutoOrients = autoOriented;
  return autoOriented;
}
```
随后在真正解码 JPEG 时，对 5–8 类宽高互换的非方图，还会**再和 `SOF` 里读出的原始编码宽高做一次交叉核对**：如果 `decodedBitmap.width === meta.rawHeight && decodedBitmap.height === meta.rawWidth`，就直接确认已归一；仅在浏览器确实没归一时，才调用 `normalizeBitmapOrientation` 归一**且只归一一次**！

### 4.3 HEIC 解码双轨策略：原生优先 + 本地 `libheif-wasm` 按需懒加载

- **轨道 1（零开销原生）**：在 iOS / macOS Safari 等原生支持 HEIC 的浏览器上，直接走 `createImageBitmap(file)` / `HTMLImageElement`，快且省内存；
- **轨道 2（本地离线 WASM 回退）**：在 Windows Chrome / Edge / Firefox 等不支持 HEIC 的浏览器上，捕获原生解码异常后，动态 `import('libheif-js/libheif-wasm/libheif-bundle.mjs')`，调用工厂函数实例化 `HeifDecoder`，把主图解码为 RGBA `ImageData` 再转为 `ImageBitmap`，并在 `SourcePhoto.decodeRoute` 中如实标记为 `'libheif-wasm'`（因为 `libheif` 内部已自动应用 HEIF 容器的 `irot`/`imir` 旋转与镜像，所以代码明确跳过二次旋转）。

---

## 第五部分：共享像素导出管线与诚实三段式保存 — 拒绝假成功与静默缩图

### 5.1 预览与导出共用一套处理顺序（[src/core/pipeline.ts](file:///E:/project/photomagic/src/core/pipeline.ts)）

虽然 M1 还没有滤镜和裁剪操作，但我们从第一天起就把数据结构 `EditRecipe`（含 `rotate90`、`straightenDeg`、`crop`、`filterId`、`adjustments`、`frame`）和渲染入口 `renderRecipeToCanvas` 建好：
- **屏幕预览**（[PhotoCanvas.tsx](file:///E:/project/photomagic/src/components/PhotoCanvas.tsx)）：调用 `renderRecipeToCanvas(canvas, { source: photo.previewBitmap, ... })`，长边上限 `1600px`，保证手机端渲染丝滑；
- **正式导出**（`exportPhotoWithRecipe`）：先冻结一份不可变 `recipeSnapshot`，始终从 **`photo.bitmap`（完整原始像素）** 渲染到临时离屏 Canvas，调用 `canvas.toBlob(cb, format, quality)`，并在 `finally` 中立刻把 `canvas.width = 0; canvas.height = 0` 主动归还显存！
- **空文件与静默缩图零容忍**：如果 `toBlob` 返回 `null` 或 `blob.size === 0`，立即抛出 `ExportRenderError` 并附带 `suggestFallbackLongEdge()`（例如 6000×4500 建议 `4096 → 4096 × 3072`），交由用户在结果页主动点击「原尺寸重试」或「降尺寸导出（4096 × 3072）」，**绝不偷偷把图缩了再告诉用户保存成功**。

### 5.2 副本不重名追踪（[src/core/naming.ts](file:///E:/project/photomagic/src/core/naming.ts)）

`CopyNameTracker` 为每个文件名主干和输出 MIME 维护独立递增序号，确保同一张照片连续另存两次（T04）自动产出：
- 第 1 次：`s1_4000x3000_grid_PhotoMagic_001.jpg`
- 第 2 次：`s1_4000x3000_grid_PhotoMagic_002.jpg`
且严格保证后缀与真实 MIME 一致（`image/jpeg` ↔ `.jpg`，`image/png` ↔ `.png`），同时清洗文件名中的非法路径字符。

### 5.3 诚实三段式保存流（[src/core/save.ts](file:///E:/project/photomagic/src/core/save.ts)）

网页应用在保存文件时最容易撒谎——尤其是 iOS Safari 的 `navigator.share({ files: [file] })`，即使 Promise 正常 `resolve`，网页也**无法知道**用户到底点了「存储图像」「存储到文件」还是发给了朋友然后关掉了菜单。

因此我们在结果页和 `SaveDeliveryOutcome` 中把保存拆成清晰的两步进度，并根据不同 API 的真实语义给出诚实文案：

| 平台与保存途径 | API 能力 | 成功回调后的真实状态标识 | 给用户的诚实文案 |
|---|---|---|---|
| **桌面 Chromium** | `window.showSaveFilePicker` | `confirmed-saved`（**已确认写入**） | 文件已写入你选择的本地目录，原照片未被修改 |
| **iPhone / 移动浏览器** | `navigator.share({ files })` | `handed-to-system`（**已交由系统，请确认**） | 已调起系统保存/分享面板，请在相册或「文件」中确认保存结果 |
| **通用浏览器回退** | `<a download>` | `handed-to-download`（**已交由下载，请确认**） | 已交由浏览器下载，请在「下载」目录查看确认 |
| **用户取消** | `AbortError` | `cancelled`（**用户已取消**） | 副本已在本地生成但未交付，可直接重新保存或返回查看 |
| **大编码后手势过期** | `NotAllowedError` | `failed` (`GESTURE_EXPIRED`) | **保留已编码好的 `artifact` Blob**，用户再点一下按钮即可零延迟调起系统保存！ |

---

## 第六部分：浅灰 / 石墨与莫兰迪绿 — 还原日系克制美学的 M1 界面实现

对照 `docs/reference/editor-light.png` 与 `editor-dark.png`，我们在 [src/styles/tokens.css](file:///E:/project/photomagic/src/styles/tokens.css) 与 [src/styles/app.css](file:///E:/project/photomagic/src/styles/app.css) 精确落盘了整套设计变量：

| 视觉元素 | 浅色外观（`浅灰 · 莫兰迪绿`） | 深色外观（`石墨 · 莫兰迪绿`） | 克制原则 |
|---|---|---|---|
| 编辑区画布背景 | `#EDEDEF` | `#292B2F` | 低干扰中性灰，衬托照片本身色彩 |
| 卡片与底部胶囊栏 | `#FFFFFF` | `#343539` | 轻投影与 `1px` 极细中性描边 |
| 品牌花瓣与选中高亮 | `#628574` / 文字 `#3D6451` / 柔底 `#E1ECE5` | `#A1C4B1` / 文字 `#B2D6C0` / 柔底 `#31473C` | 莫兰迪绿仅用于界面点缀，绝不污染照片 |
| 「预览」「选择照片」「另存副本」主按钮 | 深炭黑 `#1D1E22` 白字 | 浅白 `#F2F3F5` 黑字 | 主 CTA 与普通文本保持中性色，无配色试验栏 |

所有按钮满足 `>= 44×44px` 触控热区、纯图标按钮均配中文 `aria-label`、容器使用 `100dvh` + `env(safe-area-inset-*)` 避开 iPhone 灵动岛与底部手势条，并在桌面大屏（`>= 840px`）自动把成片预览切为左右双栏布局。

以下是实际 Chrome `390×844` 与 `1280×800` 渲染出的 M1 核心页面实拍：

![M1 首次进入（390×844 浅灰外观）：品牌标、本地处理说明与「选择照片 / 从文件选取」双入口](assets/mobile-light-landing.png)

![M1 照片查看器（390×844 浅灰外观）：1200×1600 竖图上下边缘留白完整可见，底部胶囊仅含已可用操作](assets/mobile-light-viewer.png)

![M1 照片查看器（390×844 石墨深色外观）：一键切换深浅外观，按钮位置与画面像素保持不变](assets/mobile-dark-viewer.png)

![M1 成片预览（390×844）：4000×3000 尺寸、格式、副本名、转换/隐私说明与「另存副本」主按钮一屏完整呈现](assets/mobile-light-preview.png)

![M1 保存结果（390×844）：清晰区分「1. 本地生成独立副本」与「2. 交给系统保存」，支持继续查看或再存一份](assets/mobile-light-result.png)

![M1 桌面端成片预览（1280×800）：6000×4500 大图自动切为左右分栏，沿用同一套术语与操作](assets/desktop-light-preview.png)

---

## 第七部分：自动化验证闭环 — Pillow 逆向造样、真 Chrome E2E 与零上传审计

为了不靠“肉眼点两下”糊弄测试，我们用 Python Pillow + Vitest + Playwright 真 Chrome 搭起了一套可重复执行的 M1 自动化验证体系：

### 7.1 用数学逆变换批量构造 8 种 EXIF 方向样片（[scripts/generate-samples.py](file:///E:/project/photomagic/scripts/generate-samples.py)）

怎么验证所有 8 种旋转/镜像 EXIF 样本（T03）？先画一张带有 `TOP / BOTTOM / LEFT / RIGHT` 文字、向上箭头、以及**左上红 / 右上绿 / 左下蓝 / 右下黄**四角色块的 `1200×800` 正向基准图，再按 EXIF 1–8 的**数学逆变换**把原始像素故意转歪或镜像，同时写入对应的 EXIF `0x0112` 标签：
- 只要应用解码、导出或复开任意一环多转了一次或漏转了一次，四角色块的 RGB 坐标就会立刻错位！
- 除此之外，脚本还一并生成了 `4000×3000` 四角网格图（S1）、`6000×4500` 27MP 大图、含测试 GPS 坐标的 JPEG、真透明 PNG、0 字节空文件、损坏 JPEG、`GIF`/`TXT` 不支持格式，以及带合成 Display P3/HDR 标记的样本（全部公开无隐私）。

### 7.2 独立复核器 + 真浏览器 E2E 实测结果（[scripts/e2e-m1.mjs](file:///E:/project/photomagic/scripts/e2e-m1.mjs)）

测试全程在 Windows 10 本机真实 **Google Chrome `160.0.8195.45`** 上运行生产预览构建（`vite preview`），每一张导出落盘的文件都交给独立的 [scripts/verify-image.py](file:///E:/project/photomagic/scripts/verify-image.py)（Pillow `12.2.0`）核验像素、格式、EXIF/GPS 与四角色块：

| 验收维度 | 实测结果（桌面 Chrome `160.0.8195.45`） | 真机 / 真实样本状态 |
|---|---|---|
| **单元测试（`yarn test`）** | `tests/core.test.ts` **7 / 7 全部通过**（59 ms） | 已覆盖核心纯函数 |
| **T01 选图/取消/换图** | 横竖图正确显示，取消不改当前图，竖图完整落于 `390×844` 视口 | iPhone 真机：**未测** |
| **T02 异常文件与透明 PNG** | 4 类坏文件均报错且保留原图；透明 PNG 白底 JPEG 角点 `[255,255,255]`、PNG 角点 `alpha=0` | iPhone 相册/文件原始 HEIC（S2）：**未测** |
| **T03 全部 8 种 EXIF 方向** | `orient_1..8` 全部导出 `1200×800` 正向 JPEG（无 EXIF 方向），复开无二次转向，四角色块全对 | iPhone 真机：**未测** |
| **T04 4000×3000 两次另存** | 原件 SHA-256 零变化；生成 `_001.jpg` / `_002.jpg`，Pillow 验证双 4000×3000 精准一致（解码 **105 ms**，导出 **295 / 180 ms**） | iPhone 真机：**未测** |
| **T05 转换提示与取消重试** | 合成 P3/HDR 提示准确显示；模拟取消后准确显示「用户已取消」并可重试下载 | iPhone 实拍 HDR / P3 / 实况与系统保存去向：**未测** |
| **T06 隐私/GPS/大图/失败恢复** | 全程 **0 外链请求 / 0 上传请求**；GPS 与 EXIF 100% 清除；27MP `6000×4500` 解码 **159 ms**、全尺寸导出 **674 ms**；模拟 `toBlob` 失败后用户选择降尺寸至 `4096×3072` 精准成功 | iPhone 12MP/48MP 内存与峰值：**未测** |

> **诚实红线声明**：以上 E2E 仅代表 **Windows 10 + Chrome 桌面端闭环通过**；所有 **iPhone 真机与实拍 HEIC / HDR / Display P3 / 实况照片（S2）** 用例在交付报告 [docs/reviews/M1-01.md](file:///E:/project/photomagic/docs/reviews/M1-01.md) 中均严格保持「**未测**」，等待真机实测补齐证据。

---

## 第八部分：今晚全程 5 次真实工程排雷实录与 M1→M4 演进地图

### 8.1 今晚踩过的 5 个真实坑与根治方案

| # | 真实翻车现象 | 根因定位 | 最终根治解法 |
|---|---|---|---|
| **1** | 刚起手跑 `npm view` 报 `Class extends value undefined is not a constructor or null` | 开发机 `C:\Program Files\nodejs` 符号链接指向旧 `nvm\v22.11.0`，其内嵌 `npm@11.6.2` 的 `minizlib` 与当前 `node v24.13.0` 不兼容 | 检查同机 `yarn@1.22.22` 工作完全正常，全项目改用 `yarn` 安装并生成 `yarn.lock` 固定版本，同时在报告中如实记录环境差异 |
| **2** | 引入 `libheif-js/libheif-wasm/libheif-bundle.mjs` 时既怕运行时调用错形、又触发 `tsc` 报 `TS7016` 缺少类型声明 | 先用 `node -e` 实测发现其 `default` 导出的是一个**工厂函数** `libheif()` 而非已初始化对象，且包内未为该 `.mjs` 路径提供 `.d.ts` | 在 `decode.ts` 兼容工厂调用，并新增 [src/vite-env.d.ts](file:///E:/project/photomagic/src/vite-env.d.ts) 手写精确模块声明，构建一次通过且自动独立拆包 |
| **3** | `generate-samples.py` 生成 GPS EXIF 样本时报 `TypeError: bad operand type for abs(): 'tuple'` | Pillow 12 写入 GPS `RATIONAL` 标签时不再接受嵌套有理数元组 `((35, 1), ...)`，要求传浮点元组或 `IFDRational` | 改为 `(35.0, 40.0, 34.32)` 与 `(139.0, 39.0, 1.08)`，生成的 GPS 标签被 `metadata.ts` 与 Pillow 双端准确读出 |
| **4** | 首次跑 `yarn test:e2e` 在 T03 `orient_4` 处卡满 60 秒超时 | `orient_3` 复开后页面已处于 `viewer` 视图，循环开头无条件执行 `page.click('[data-testid="btn-back-to-viewer"]')` 导致每轮白等 30 秒默认超时；且 `shell: true` 启动 `yarn` 产生警告 | 改为先判断 `locator.isVisible()` 再点击，并直接用 `process.execPath` 拉起 `node_modules/vite/bin/vite.js`，全套 E2E 从超时压缩到 **10.2 秒** 秒通！ |
| **5** | 肉眼复查第一版 `390×844` 移动端成片预览截图，发现底部「另存副本」按钮压在首屏底边被切掉一半，且长文件名在 `.jpg` 处断行生硬 | 预览图 `max-height: 52dvh` 偏高 + 3 条转换提示卡片间距略宽 + `word-break: break-all` 过激断词 | 收紧移动端预览图高度至 `36dvh`、压缩卡片内边距并将文件名换行改为 `overflow-wrap: anywhere`，重拍截图后整张预览 + 3 条提示 + 完整主按钮优雅落在一屏内 |

### 8.2 常用开发、测试与 iPhone 真机调试命令速查

| 用途 | 命令（Windows PowerShell / macOS zsh 通用） | 说明 |
|---|---|---|
| **安装锁定依赖** | `yarn install` | 读取 `yarn.lock`，固定全部版本 |
| **生成 S1 / S6 公开测试样片** | `python scripts/generate-samples.py` | 产出 19 个公开样片至 `test-samples/` |
| **启动本地开发（HTTP 局域网）** | `yarn dev` | 监听 `0.0.0.0:5173`，适合桌面与基础读取测试 |
| **启动本地开发（HTTPS 局域网）** | `yarn dev:https` | 启用自签名 HTTPS，**推荐用于 iPhone Safari 测试 Web Share 系统保存** |
| **类型检查 + 生产构建** | `yarn build` | `tsc --noEmit && vite build`，校验严苛类型与拆包产物 |
| **运行单元测试** | `yarn test` | 运行 Vitest，覆盖魔数、EXIF/GPS/P3、命名、尺寸与转换提示 |
| **运行桌面真 Chrome E2E** | `yarn test:e2e` | 自动起 `vite preview` + Chrome 无头实测 T01–T06 + Pillow 复核 + 截图 |
| **重新渲染本卷 A5 手机 PDF** | `python tutorials/build_pdf.py "PhotoMagic-M1真实读写与本地图像引擎全链路实战.md"` | 生成适合手机阅读的 A5 莫兰迪绿排版 PDF |

> **iPhone 真机打开速记**：确保手机与电脑在同一 Wi-Fi 并放行端口 `5173`，运行 `yarn dev:https`，在 iPhone Safari 访问 `https://<开发机局域网IP>:5173`（当前开发机为 `https://192.168.31.34:5173`，不可用 `localhost`），分别用「选择照片」与「从文件选取（支持原始 HEIC）」实测 S2 并核对「照片信息」和系统保存结果。

### 8.3 PhotoMagic 开发演进地图（Vol.1 → Vol.4）

| 卷号 / 阶段 | 目标与核心能力 | 对应需求 & 验收 | 当前状态 |
|---|---|---|---|
| **Vol.1 · M1**（本篇） | **真实读写与本地图像引擎**：双入口选图、魔数/EXIF/HEIC 离线解码、防二次转向、全尺寸像素重编码另存、诚实三段式交付与隐私保护 | `R01–R03` / `T01–T06` | ✅ 桌面闭环通过 · ⏳ 待 iPhone 真机评测 |
| **Vol.2 · M2** | **单张手动编辑**：构图（裁剪框、拉直、90° 旋转、6 种比例）、首发 3 款滤镜（晴窗/暖杏/银盐）、亮度/色温/鲜艳微调、白边/黑边/拍立得、原图对比与撤销重做 | `R04–R08` / `T07–T13` | 待 M1 评测反馈后启动 |
| **Vol.3 · M3** | **保守基础自动修正**：可信水平线轻微摆正与曝光优化、单项目独立开关、低置信度宁跳勿误修、迟到结果不覆盖手调 | `R09` / `T14–T16` | 规划中 |
| **Vol.4 · M4** | **个人风格与成组处理**：12 款原创滤镜库、收藏与「我的滤镜」本地持久化、底片栏多张切换、批量复制风格与整组撤销、逐张导出与失败重试 | `R10–R12` / `T17–T22` | 规划中 |

> M1 是整座修图大厦的地基：先把“选得进、看不错、存得真、不泄密、不撒谎”这五根承重柱打牢，接下来 M2–M4 的每一次构图、每一款滤镜和每一批旅行照，才能稳稳落在真实可靠的像素之上。📷🌿
