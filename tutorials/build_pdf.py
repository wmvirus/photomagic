"""把 PhotoMagic Markdown 实战教程渲染成适合手机阅读的 A5 尺寸 PDF。
沿用 epl-crawler/tutorials/build_pdf.py 管线，并将主题配色调整为 PhotoMagic 的莫兰迪绿 + 浅灰风格。

用法（项目根目录）:
    # Windows (PowerShell):
    python tutorials/build_pdf.py "PhotoMagic-M1真实读写与本地图像引擎全链路实战.md"
    # 若全局 Python 未装 markdown/markdown-it-py，可使用已装依赖的虚拟环境 Python 执行

依赖: markdown（或 markdown-it-py）+ pygments
原理: Markdown -> 带定制 A5 CSS 的 HTML -> Edge/Chrome 无头模式打印成 PDF（兼容 Windows 与 macOS）。
"""

import re
import shutil
import subprocess
import sys
from pathlib import Path

from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import TextLexer, get_lexer_by_name

try:
    import markdown as _py_markdown
except ImportError:
    _py_markdown = None

ROOT = Path(__file__).parent
MD_FILE = ROOT / (
    sys.argv[1]
    if len(sys.argv) > 1
    else "PhotoMagic-M1真实读写与本地图像引擎全链路实战.md"
)
HTML_FILE = ROOT / "_notes_preview.html"
PDF_FILE = MD_FILE.with_suffix(".pdf")

# ------------------------- 样式（A5 手机阅读优化 · PhotoMagic 莫兰迪绿） -------------------------
CSS = """
@page { size: A5; margin: 11mm 9mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
    font-family: "Microsoft YaHei", "PingFang SC", -apple-system, sans-serif;
    font-size: 10pt; line-height: 1.75; color: #1d1e22;
    margin: 0; word-wrap: break-word;
}

/* 封面 */
.cover {
    height: 175mm; display: flex; flex-direction: column;
    justify-content: center; align-items: center; text-align: center;
    background: linear-gradient(160deg, #e1ece5 0%, #f3f6f4 55%, #ffffff 100%);
    border-radius: 14px; padding: 0 10mm; page-break-after: always;
}
.cover .emoji { font-size: 44pt; margin-bottom: 6mm; }
.cover h1 { font-size: 22pt; border: none; margin: 0 0 4mm; color: #2b483a; }
.cover .sub { font-size: 10.5pt; color: #4b5651; margin-bottom: 10mm; line-height: 1.6; }
.cover .date { font-size: 9pt; color: #6e7b74; }

/* 标题 */
h1 { font-size: 16pt; border-bottom: 3px solid #628574; padding-bottom: 5px; color: #2b483a; }
h2 {
    font-size: 13pt; margin-top: 1.5em; padding: 4px 9px;
    border-left: 5px solid #628574; background: #e1ece5;
    border-radius: 0 6px 6px 0; page-break-after: avoid; color: #2b483a;
}
h3 { font-size: 11pt; color: #3d6451; page-break-after: avoid; margin-bottom: 0.3em; }
h4 { font-size: 10pt; page-break-after: avoid; margin-bottom: 0.2em; }

p { margin: 0.5em 0; }
a { color: #3d6451; text-decoration: none; }
ul, ol { padding-left: 1.35em; margin: 0.4em 0; }
li { margin: 0.22em 0; }
hr { border: none; border-top: 2px dashed #c7d4cd; margin: 1.5em 0; }

/* 引用块 = 知识延展/提示框 */
blockquote {
    margin: 0.8em 0; padding: 7px 11px; background: #fbf4e7;
    border-left: 4px solid #c9973e; border-radius: 0 6px 6px 0; color: #5d4312;
}
blockquote p { margin: 0.3em 0; }

/* 代码 */
code {
    font-family: Consolas, "Microsoft YaHei", monospace;
    background: #ededef; padding: 1px 5px; border-radius: 4px; font-size: 8.5pt;
}
pre {
    background: #292b2f; color: #e2e5ea; padding: 9px 11px; border-radius: 8px;
    font-size: 8pt; line-height: 1.55;
    white-space: pre-wrap; word-break: break-all;
}
pre code { background: none; color: inherit; padding: 0; font-size: 8pt; }

/* 表格 */
table { border-collapse: collapse; width: 100%; font-size: 8.6pt; margin: 0.7em 0; }
th { background: #628574; color: #fff; }
th code { background: rgba(255, 255, 255, 0.22); color: #fff; }
th, td { border: 1px solid #d4dbd7; padding: 4px 6px; text-align: left; }
tr:nth-child(even) td { background: #f4f7f5; }

/* 图片（适配 A5 窄版，防止撑破或跨页截断） */
img {
    max-width: 82%; max-height: 118mm; width: auto; height: auto; display: block;
    margin: 0.75em auto; border-radius: 8px;
    border: 1px solid #d4dbd7; box-shadow: 0 3px 10px rgba(29, 30, 34, 0.09);
    page-break-inside: avoid; break-inside: avoid;
}
"""


def build_cover(text: str) -> str:
    """从 md 开头的 <!--cover ... --> 注释块生成封面；没有则用第一个 H1。"""
    m = re.search(r"<!--cover(.*?)-->", text, re.S)
    if m:
        fields = {}
        for line in m.group(1).strip().splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                fields[k.strip()] = v.strip()
    else:
        h1 = re.search(r"^#\s+(.+)$", text, re.M)
        fields = {"emoji": "📷", "title": h1.group(1) if h1 else "", "sub": "", "date": ""}
    return (
        '<div class="cover">'
        f'<div class="emoji">{fields.get("emoji", "📷")}</div>'
        f'<h1>{fields.get("title", "")}</h1>'
        f'<div class="sub">{fields.get("sub", "")}</div>'
        f'<div class="date">{fields.get("date", "")}</div>'
        "</div>"
    )


BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
]


def find_browser() -> str:
    for path in BROWSERS:
        if Path(path).exists():
            return path
    for cmd in ("google-chrome", "chromium", "chromium-browser", "msedge"):
        found = shutil.which(cmd)
        if found:
            return found
    sys.exit("没找到 Edge/Chrome 浏览器，无法打印 PDF。")


def render_markdown(text: str) -> str:
    """将 Markdown 渲染为带 Pygments 代码高亮的 HTML（支持 markdown 与 markdown-it-py 双后端）。"""
    if _py_markdown is not None:
        return _py_markdown.markdown(
            text,
            extensions=["tables", "fenced_code", "codehilite", "toc", "sane_lists"],
            extension_configs={"codehilite": {"guess_lang": False}},
        )

    from markdown_it import MarkdownIt

    formatter = HtmlFormatter(style="monokai", cssclass="codehilite")
    md = MarkdownIt("commonmark", {"html": True}).enable("table")

    def _fence_rule(tokens, idx, _options, _env):
        token = tokens[idx]
        lang = (token.info or "").strip().split()[0] if token.info else ""
        try:
            lexer = get_lexer_by_name(lang) if lang else TextLexer()
        except Exception:
            lexer = TextLexer()
        return highlight(token.content, lexer, formatter)

    md.renderer.rules["fence"] = _fence_rule
    html = md.render(text)

    def _add_heading_id(m: re.Match) -> str:
        tag, inner = m.group(1), m.group(2)
        plain = re.sub(r"<[^>]+>", "", inner).strip().lower()
        slug = re.sub(r"[^\w\u4e00-\u9fff\- ]+", "", plain)
        slug = re.sub(r"\s+", "-", slug).strip("-")
        return f'<{tag} id="{slug}">{inner}</{tag}>'

    return re.sub(r"<(h[2-4])>(.*?)</\1>", _add_heading_id, html)


def main() -> None:
    text = MD_FILE.read_text(encoding="utf-8")
    cover = build_cover(text)
    text = re.sub(r"<!--cover.*?-->", "", text, count=1, flags=re.S)
    text = re.sub(r"^\s*#[^\n]*\n", "", text, count=1)

    body = render_markdown(text)
    highlight_css = HtmlFormatter(style="monokai").get_style_defs(".codehilite")

    html = (
        "<!DOCTYPE html><html lang='zh-CN'><head><meta charset='utf-8'>"
        f"<style>{CSS}{highlight_css}</style></head>"
        f"<body>{cover}{body}</body></html>"
    )
    HTML_FILE.write_text(html, encoding="utf-8")

    browser = find_browser()
    subprocess.run(
        [
            browser,
            "--headless",
            "--disable-gpu",
            "--no-pdf-header-footer",
            f"--print-to-pdf={PDF_FILE}",
            HTML_FILE.as_uri(),
        ],
        check=True,
    )
    size_kb = PDF_FILE.stat().st_size // 1024
    print(f"OK -> {PDF_FILE}  ({size_kb} KB)")


if __name__ == "__main__":
    main()
