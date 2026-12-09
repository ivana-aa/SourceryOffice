const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');

const paragraph = (text, properties = '', runProperties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${text ? `<w:r>${runProperties ? `<w:rPr>${runProperties}</w:rPr>` : ''}<w:t>${text}</w:t></w:r>` : ''}</w:p>`;

const hangPrefix = '甲乙丙丁戊己庚辛壬癸'.repeat(2) + '甲乙丙丁戊己';
const hangingLines = [hangPrefix + '、', '庚辛壬癸FidelityHang'];

async function makeFidelityFixture() {
  const zip = await JSZip.loadAsync(await fs.readFile(path.join(__dirname, '../../public/samples/blank.docx')));
  const type = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const rels = await zip.file('word/_rels/document.xml.rels').async('string');
  zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', `
    <Relationship Id="rIdTheme" Type="${type}theme" Target="theme/theme1.xml"/>
    <Relationship Id="rIdFidelityImage" Type="${type}image" Target="media/fidelity.png"/>
    <Relationship Id="rIdFidelityLink" Type="${type}hyperlink" Target="https://example.invalid/" TargetMode="External"/>
  </Relationships>`));
  const contentTypes = await zip.file('[Content_Types].xml').async('string');
  zip.file('[Content_Types].xml', contentTypes.replace('</Types>', `
    <Default Extension="png" ContentType="image/png"/>
    <Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  </Types>`));
  zip.file('word/media/fidelity.png', await fs.readFile(path.join(__dirname, '../../public/samples/fixture-image.png')));
  const palette = {
    dk1: '000000', lt1: 'FFFFFF', dk2: '113355', lt2: 'EEEEEE',
    accent1: '2468AC', accent2: 'A04224', accent3: '539750', accent4: '864A82', accent5: '499C9B', accent6: 'CD732F',
    hlink: '0000FF', folHlink: '800080',
  };
  const fonts = '<a:latin typeface="Times New Roman"/><a:ea typeface="SimSun"/><a:cs typeface="Times New Roman"/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  zip.file('word/theme/theme1.xml', `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Fidelity">
    <a:themeElements>
      <a:clrScheme name="Fidelity">${Object.entries(palette).map(([name, rgb]) => `<a:${name}><a:srgbClr val="${rgb}"/></a:${name}>`).join('')}</a:clrScheme>
      <a:fontScheme name="Fidelity"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>
      <a:fmtScheme name="Fidelity">
        <a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>
        <a:lnStyleLst>${`<a:ln w="12700">${fill}</a:ln>`.repeat(3)}</a:lnStyleLst>
        <a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>
        <a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst>
      </a:fmtScheme>
    </a:themeElements>
  </a:theme>`);
  const styles = await zip.file('word/styles.xml').async('string');
  zip.file('word/styles.xml', styles.replace('</w:styles>', `
    <w:style w:type="paragraph" w:styleId="FidelityBase">
      <w:name w:val="Fidelity base"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/><w:sz w:val="27"/></w:rPr>
    </w:style>
    <w:style w:type="paragraph" w:styleId="27">
      <w:name w:val="heading 3"/><w:basedOn w:val="FidelityBase"/><w:rPr><w:b/></w:rPr>
    </w:style>
    <w:style w:type="paragraph" w:styleId="FidelityInk">
      <w:name w:val="Fidelity ink"/><w:basedOn w:val="FidelityBase"/><w:rPr><w:color w:val="884422"/></w:rPr>
    </w:style>
  </w:styles>`));
  const size = '<w:pgSz w:w="7800" w:h="7100"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="300" w:footer="300" w:gutter="0"/>';
  const grid = '<w:docGrid w:type="lines" w:linePitch="360"/>';
  const table = `<w:tbl><w:tblPr><w:tblW w:w="6360" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="6360"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="6360" w:type="dxa"/></w:tcPr>
    ${paragraph('FidelityHeading', '<w:pStyle w:val="27"/>')}
    </w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="6360" w:type="dxa"/></w:tcPr>
    ${paragraph('FidelityTableContinuation')}
    </w:tc></w:tr>
  </w:tbl>`;
  const mixed = 'FidelityWrap 中英文混排。 A short mixed paragraph with numbers 12345 and punctuation。 中文字体回退与换行。 EndMarker';
  const graphic = `<w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="282575" cy="163725"/><wp:docPr id="1" name="Fidelity image"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Fidelity image"/><pic:cNvPicPr/></pic:nvPicPr>
      <pic:blipFill><a:blip r:embed="rIdFidelityImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
      <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="282575" cy="163725"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
      </pic:pic>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${type.slice(0, -1)}"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
    <w:body>
    ${paragraph('FidelityCover')}
    ${paragraph('', '<w:rPr><w:sz w:val="44"/></w:rPr>').repeat(7)}
    ${table}
    ${paragraph(mixed, '<w:keepLines/><w:ind w:left="360" w:right="240"/><w:spacing w:line="360" w:lineRule="auto"/>',
      '<w:rFonts w:ascii="Missing Fidelity Font" w:hAnsi="Missing Fidelity Font" w:eastAsia="SimSun"/><w:sz w:val="22"/>')}
    ${paragraph('FidelityExact', '<w:spacing w:line="200" w:lineRule="exact"/>')}
    ${paragraph('FidelityMinimum', '<w:spacing w:line="400" w:lineRule="atLeast"/>')}
    ${paragraph('FidelityNoSnap', '<w:snapToGrid w:val="0"/>')}
    ${paragraph('FidelityRGB', '<w:pStyle w:val="FidelityInk"/>', '<w:color w:val="368157"/>')}
    ${paragraph('FidelityAuto', '<w:pStyle w:val="FidelityInk"/>', '<w:color w:val="auto"/>')}
    ${paragraph('FidelityTheme', '', '<w:color w:val="884422" w:themeColor="accent1"/>')}
    ${paragraph('FidelityShade', '', '<w:color w:val="884422" w:themeColor="accent1" w:themeShade="80"/>')}
    <w:p><w:hyperlink r:id="rIdFidelityLink"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:color w:val="282930"/></w:rPr><w:t>FidelityLink</w:t></w:r></w:hyperlink></w:p>
    ${paragraph('FidelityEdit')}
    ${paragraph('', `<w:sectPr>${size}${grid}</w:sectPr>`)}
    ${paragraph('FidelitySecondSection')}
    ${paragraph('FidelityBreak', '<w:pageBreakBefore/>')}
    ${paragraph(hangingLines.join(''), '<w:overflowPunct/><w:ind w:left="360" w:right="240"/>',
      '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/><w:sz w:val="22"/>')}
    ${graphic}
    <w:sectPr>${size}</w:sectPr>
    </w:body></w:document>`);
  return zip.generateAsync({type:'nodebuffer'});
}

module.exports = { makeFidelityFixture, hangingLines };
