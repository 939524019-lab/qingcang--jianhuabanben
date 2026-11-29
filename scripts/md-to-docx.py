"""把 docs/使用说明-大白话实例版.md 转成排版好的 Word 文档。"""
import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("docs/使用说明-大白话实例版.md")
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("docs/轻仓礼盒-大白话使用说明.docx")
FOOTER = sys.argv[3] if len(sys.argv) > 3 else "轻仓礼盒 · 大白话使用说明"
SUBTITLE = sys.argv[4] if len(sys.argv) > 4 else "跟着一个春节季，把每个页面走一遍"

BODY_FONT = "微软雅黑"
MONO_FONT = "Consolas"
BODY_COLOR = RGBColor(0x22, 0x22, 0x22)
MUTED = RGBColor(0x66, 0x66, 0x66)


def set_east_asia(run, font=BODY_FONT):
    run.font.name = font
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), font)


def shade(cell, color="F2F2F2"):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color)
    tc_pr.append(shd)


def add_runs(paragraph, text, size=10.5, color=BODY_COLOR, italic=False):
    """解析 **加粗** 和 `代码`。"""
    tokens = re.split(r"(\*\*[^*]+\*\*|`[^`]+`)", text)
    for token in tokens:
        if not token:
            continue
        if token.startswith("**") and token.endswith("**") and len(token) > 4:
            run = paragraph.add_run(token[2:-2])
            run.bold = True
            set_east_asia(run)
        elif token.startswith("`") and token.endswith("`") and len(token) > 2:
            run = paragraph.add_run(token[1:-1])
            run.font.name = MONO_FONT
            run.font.size = Pt(size - 0.5)
            run.font.color.rgb = RGBColor(0x8B, 0x2E, 0x2E)
        else:
            run = paragraph.add_run(token)
            set_east_asia(run)
        run.font.size = Pt(size)
        if color is not None:
            run.font.color.rgb = color
        if italic:
            run.italic = True


def add_heading(document, text, level):
    if level == 1:
        paragraph = document.add_heading(level=1)
        run = paragraph.add_run(text)
        run.bold = True
        run.font.size = Pt(18)
        run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
        set_east_asia(run)
    elif level == 2:
        paragraph = document.add_heading(level=2)
        run = paragraph.add_run(text)
        run.bold = True
        run.font.size = Pt(14)
        run.font.color.rgb = RGBColor(0x2E, 0x5A, 0x88)
        set_east_asia(run)
    else:
        paragraph = document.add_heading(level=3)
        run = paragraph.add_run(text)
        run.bold = True
        run.font.size = Pt(12)
        run.font.color.rgb = RGBColor(0x3A, 0x3A, 0x3A)
        set_east_asia(run)
    paragraph.paragraph_format.space_before = Pt(12)
    paragraph.paragraph_format.space_after = Pt(6)
    paragraph.paragraph_format.keep_with_next = True
    return paragraph


def add_page_number_footer(section, footer_label="轻仓礼盒 · 大白话使用说明"):
    footer = section.footer
    paragraph = footer.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run(footer_label + "   ")
    run.font.size = Pt(8)
    run.font.color.rgb = MUTED
    set_east_asia(run)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = "PAGE"
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run2 = paragraph.add_run()
    run2._r.append(fld_begin)
    run2._r.append(instr)
    run2._r.append(fld_end)
    run2.font.size = Pt(8)
    run2.font.color.rgb = MUTED


def add_table(document, rows):
    if not rows:
        return
    cols = max(len(r) for r in rows)
    table = document.add_table(rows=0, cols=cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    for row_index, cells in enumerate(rows):
        row = table.add_row()
        for col in range(cols):
            cell = row.cells[col]
            cell.text = ""
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(2)
            value = cells[col] if col < len(cells) else ""
            add_runs(paragraph, value, size=9)
            if row_index == 0:
                shade(cell)
                for run in paragraph.runs:
                    run.bold = True
    document.add_paragraph().paragraph_format.space_after = Pt(2)


def flush_paragraph(document, lines):
    text = "\n".join(lines).strip()
    if not text:
        return
    paragraph = document.add_paragraph()
    paragraph.paragraph_format.line_spacing = 1.5
    paragraph.paragraph_format.space_after = Pt(6)
    add_runs(paragraph, text)


def main():
    text = SRC.read_text(encoding="utf-8")
    lines = text.splitlines()

    document = Document()
    section = document.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.2)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(1.8)
    add_page_number_footer(section, FOOTER)

    style = document.styles["Normal"]
    style.font.name = BODY_FONT
    style.font.size = Pt(10.5)
    style.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)

    i = 0
    first_h1 = True
    number_counter = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        if stripped == "---":
            i += 1
            continue

        if stripped.startswith("|"):
            number_counter = 0
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                table_lines.append(lines[i].strip())
                i += 1
            rows = []
            for index, row_line in enumerate(table_lines):
                if index == 1 and re.match(r"^\|[\s:|-]+\|$", row_line):
                    continue
                cells = [c.strip() for c in row_line.strip("|").split("|")]
                rows.append(cells)
            add_table(document, rows)
            continue

        if stripped.startswith("# "):
            title = stripped[2:].strip()
            if first_h1:
                paragraph = document.add_heading(level=0)
                run = paragraph.add_run(title)
                run.font.size = Pt(26)
                run.bold = True
                run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
                set_east_asia(run)
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                paragraph.paragraph_format.space_after = Pt(4)
                subtitle = document.add_paragraph()
                subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
                sub_run = subtitle.add_run(SUBTITLE)
                sub_run.font.size = Pt(11)
                sub_run.font.color.rgb = MUTED
                set_east_asia(sub_run)
                first_h1 = False
            else:
                add_heading(document, title, 1)
            number_counter = 0
            i += 1
            continue

        if stripped.startswith("## "):
            number_counter = 0
            add_heading(document, stripped[3:].strip(), 2)
            i += 1
            continue

        if stripped.startswith("### "):
            number_counter = 0
            add_heading(document, stripped[4:].strip(), 3)
            i += 1
            continue

        if stripped.startswith(">"):
            number_counter = 0
            quote_lines = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote_lines.append(lines[i].strip().lstrip(">").strip())
                i += 1
            paragraph = document.add_paragraph()
            paragraph.paragraph_format.left_indent = Cm(0.6)
            paragraph.paragraph_format.space_before = Pt(4)
            paragraph.paragraph_format.space_after = Pt(8)
            add_runs(paragraph, "\n".join(quote_lines), size=9.5, color=RGBColor(0x55, 0x55, 0x55), italic=True)
            # 左侧竖线
            p_pr = paragraph._p.get_or_add_pPr()
            p_bdr = OxmlElement("w:pBdr")
            left = OxmlElement("w:left")
            left.set(qn("w:val"), "single")
            left.set(qn("w:sz"), "18")
            left.set(qn("w:space"), "8")
            left.set(qn("w:color"), "2E5A88")
            p_bdr.append(left)
            p_pr.append(p_bdr)
            continue

        if re.match(r"^\s*- ", line):
            number_counter = 0
            indent = len(line) - len(line.lstrip())
            level = 1 if indent >= 2 else 0
            bullet_text = re.sub(r"^\s*- ", "", line).strip()
            style_name = "List Bullet 2" if level else "List Bullet"
            paragraph = document.add_paragraph(style=style_name)
            paragraph.paragraph_format.line_spacing = 1.4
            paragraph.paragraph_format.space_after = Pt(2)
            add_runs(paragraph, bullet_text, size=10.5)
            i += 1
            continue

        if re.match(r"^\s*\d+\. ", line):
            item_text = re.sub(r"^\s*\d+\. ", "", line).strip()
            number_counter += 1
            paragraph = document.add_paragraph()
            paragraph.paragraph_format.left_indent = Cm(0.75)
            paragraph.paragraph_format.first_line_indent = Cm(-0.45)
            paragraph.paragraph_format.line_spacing = 1.4
            paragraph.paragraph_format.space_after = Pt(2)
            add_runs(paragraph, f"{number_counter}. {item_text}", size=10.5)
            i += 1
            continue

        # 普通段落（遇到空行/表格/标题结束）
        paragraph_lines = [stripped]
        i += 1
        while i < len(lines):
            nxt = lines[i]
            nxt_s = nxt.strip()
            if not nxt_s or nxt_s.startswith(("#", "|", ">", "---")) or re.match(r"^\s*(- |\d+\. )", nxt):
                break
            paragraph_lines.append(nxt_s)
            i += 1
        paragraph = document.add_paragraph()
        paragraph.paragraph_format.line_spacing = 1.5
        paragraph.paragraph_format.space_after = Pt(6)
        add_runs(paragraph, "\n".join(paragraph_lines))
        number_counter = 0

    document.core_properties.title = "轻仓礼盒 · 大白话使用说明"
    document.core_properties.author = "轻仓礼盒"
    document.save(OUT)
    print(f"written {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
