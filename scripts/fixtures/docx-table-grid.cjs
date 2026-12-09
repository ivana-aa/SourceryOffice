const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');

// One splittable row, three inline pictures, and one three-line paragraph.
async function makeTableGridFixture({ pictureSnap = true, tableGrid = true, documentGrid = true, pictureSpacing = 'auto' } = {}) {
  const samples = path.join(__dirname, '../../public/samples');
  const zip = await JSZip.loadAsync(await fs.readFile(path.join(samples, 'blank.docx')));
  const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const addElements = async (part, close, additions) => {
    const xml = await zip.file(part).async('string');
    zip.file(part, xml.replace(close, additions + close));
  };
  await addElements('word/_rels/document.xml.rels', '</Relationships>', `
    <Relationship Id="rIdGridImage" Type="${officeRels}/image" Target="media/grid.png"/>
    <Relationship Id="rIdGridSettings" Type="${officeRels}/settings" Target="settings.xml"/>
  `);
  await addElements('[Content_Types].xml', '</Types>', `
    <Default Extension="png" ContentType="image/png"/>
    <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  `);
  zip.file('word/media/grid.png', await fs.readFile(path.join(samples, 'fixture-image.png')));
  zip.file('word/settings.xml', `<w:settings xmlns:w="${word}"><w:compat>
    <w:adjustLineHeightInTable w:val="${tableGrid ? 1 : 0}"/>
    <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/>
  </w:compat></w:settings>`);
  const picture = id => `<w:p><w:pPr><w:snapToGrid w:val="${pictureSnap ? 1 : 0}"/>
    <w:spacing w:before="0" w:after="0" w:line="${pictureSpacing === 'exact' ? 680 : 300}" w:lineRule="${pictureSpacing}"/>
    </w:pPr><w:r><w:drawing><wp:inline>
    <wp:extent cx="762000" cy="421640"/><wp:docPr id="${id}" name="Grid image ${id}"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
    <pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Grid image ${id}"/><pic:cNvPicPr/></pic:nvPicPr>
    <pic:blipFill><a:blip r:embed="rIdGridImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
    <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="762000" cy="421640"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>
    </a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  zip.file('word/document.xml', `<w:document xmlns:w="${word}" xmlns:r="${officeRels}"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
    <w:body><w:tbl><w:tblPr><w:tblW w:w="4400" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="4400"/></w:tblGrid>
    <w:tr><w:trPr><w:cantSplit w:val="0"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="4400" w:type="dxa"/></w:tcPr>
    ${[1, 2, 3].map(picture).join('')}
    <w:p><w:pPr><w:keepLines w:val="0"/><w:widowControl w:val="0"/><w:snapToGrid/><w:spacing w:before="0" w:after="0"/></w:pPr>
    <w:r><w:t>SeamStayOne</w:t><w:br/><w:t>SeamStayTwo</w:t><w:br/><w:t>SeamMoveThree</w:t></w:r></w:p>
    </w:tc></w:tr></w:tbl>
    <w:sectPr><w:pgSz w:w="6000" w:h="5040"/>
      <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="300" w:footer="300" w:gutter="0"/>
      ${documentGrid ? '<w:docGrid w:type="lines" w:linePitch="312"/>' : ''}
    </w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

module.exports = { makeTableGridFixture };
