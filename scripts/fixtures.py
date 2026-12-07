"""Generate our own common DOCX fixtures; no third-party document is copied."""
from pathlib import Path
from hashlib import sha256
import json
from docx import Document
from docx.shared import Inches, Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'public' / 'samples'
OUT.mkdir(parents=True, exist_ok=True)
image = Image.new('RGB', (600, 120), '#eaf0f8')
draw = ImageDraw.Draw(image)
for x, label, color in [(16, 'DOCX', '#315c96'), (214, 'TEXT', '#237868'), (412, 'TABLE', '#ad742e')]:
    draw.rounded_rectangle((x, 12, x + 170, 108), radius=12, fill=color)
    draw.text((x + 22, 48), label, fill='white', font_size=24)
image.save(OUT / 'fixture-image.png')

def make(complex_doc=False):
    doc = Document()
    doc.styles['Normal'].font.name = 'Times New Roman'
    doc.styles['Normal'].font.size = Pt(11)
    doc.styles['Normal']._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')
    doc.add_heading('DOCX 引擎对照样本', 0)
    doc.add_paragraph('这份文档用于核对读取、编辑、保存与内容保留，不代表任意 DOCX 都能保真。')
    p = doc.add_paragraph('唯一定位：')
    p.add_run('BASELINE_TOKEN').bold = True
    p.add_run('；未修改的中文 English 123 与标点 & < > 必须保持。')
    doc.add_heading('段落与格式', level=1)
    p = doc.add_paragraph('手动输入位置：')
    p.add_run('请在本段末尾追加内容。').italic = True
    doc.add_paragraph('样式继承文字，使用 Normal 样式。')
    doc.add_paragraph('列表第一项', style='List Bullet')
    doc.add_paragraph('列表第二项', style='List Bullet')
    doc.add_heading('表格与图片', level=1)
    table = doc.add_table(rows=4, cols=3)
    table.style = 'Table Grid'
    for row, values in zip(table.rows, [('项目', '内容', '结果'), ('文本', '中文 English', '保留'), ('格式', '字体与段落', '核对'), ('图像', '原始资源', '哈希相同')]):
        for cell, value in zip(row.cells, values): cell.text = value
    doc.add_picture(str(OUT / 'fixture-image.png'), width=Inches(4.8))
    doc.add_heading('公式', level=1)
    math = OxmlElement('m:oMath')
    run = OxmlElement('m:r')
    text = OxmlElement('m:t')
    text.text = 'x + y = 0'
    run.append(text)
    math.append(run)
    doc.add_paragraph()._p.append(math)
    section = doc.sections[0]
    section.header.paragraphs[0].text = 'OfficeLab · 通用文档'
    footer = section.footer.paragraphs[0]
    footer.add_run('第 ')
    field = OxmlElement('w:fldSimple')
    field.set(qn('w:instr'), 'PAGE')
    footer._p.append(field)
    footer.add_run(' 页')
    if complex_doc:
        doc.add_page_break()
        doc.add_heading('多页与表格', level=1)
        table = doc.add_table(rows=30, cols=3)
        table.style = 'Table Grid'
        table.cell(0, 0).merge(table.cell(0, 2)).text = '合并标题单元格'
        for i, row in enumerate(table.rows[1:], 1):
            for j, cell in enumerate(row.cells): cell.text = f'行 {i} / 列 {j + 1}：用于观察跨页排版。'
        doc.add_section()
        doc.add_heading('分节后正文', level=1)
        doc.add_paragraph('末尾哨兵：END_OF_DOCUMENT。')
    path = OUT / ('complex.docx' if complex_doc else 'basic.docx')
    doc.save(path)
    return {'file': path.name, 'sha256': sha256(path.read_bytes()).hexdigest()}

manifest = [make(False), make(True)]
(OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(manifest, ensure_ascii=False))
