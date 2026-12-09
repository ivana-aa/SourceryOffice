// OfficeLab modifications to SuperDoc 1.47.2 (AGPL-3.0).
const patch = (before, marker, code) => ({
  before,
  marker: '/* OfficeLab: ' + marker + ' */',
  after: '/* OfficeLab: ' + marker + ' */\n' + code,
});

const styleLookup = `function resolveStyleDefinition(params, styleId) {
	const styles = params.translatedLinkedStyles?.styles;
	const styleDef = styles?.[styleId];
	if (!styles || !styleDef) return;
	const headingLevel = getBuiltInHeadingLevel(styleDef);
	const canonicalHeadingStyleId = headingLevel ? \`Heading\${headingLevel}\` : null;
	const canonicalHeadingStyleDef = canonicalHeadingStyleId ? styles[canonicalHeadingStyleId] : void 0;
	if (canonicalHeadingStyleId && canonicalHeadingStyleId !== styleId && canonicalHeadingStyleDef && getBuiltInHeadingLevel(canonicalHeadingStyleDef) === headingLevel) return {
		styleId: canonicalHeadingStyleId,
		styleDef: canonicalHeadingStyleDef
	};
	return {
		styleId,
		styleDef
	};
}`;

const sectionGrid = {
  before: 'source: "sectPr",\n\t\t\tsectionIndex: section.sectionIndex,',
  marker: '/* OfficeLab: section-local document grid. */',
  after: 'source: "sectPr",\n\t\t\tsectionIndex: section.sectionIndex,\n' +
    '\t\t\t/* OfficeLab: section-local document grid. */\n' +
    '\t\t\tgridLinePitch: officeLabGridLinePitch(section.sectPr),',
};

const layoutBlocks = 'const mergedBlocks = mergeFusedParagraphs(mergeDropCapParagraphs(hydrateImageBlocks(blocks, options?.mediaFiles)));';
const directColorMark = `case "color":
				if (!value.val) textStyleAttrs[key] = null;
				else if (value.val.toLowerCase() === "auto") textStyleAttrs[key] = value.val;
				else textStyleAttrs[key] = \`#\${value["val"].replace("#", "").toUpperCase()}\`;
				break;`;
const imageMeasure = `const size = attrs.size ?? {};
	const width = typeof size.width === "number" && Number.isFinite(size.width) ? size.width : void 0;
	const height = typeof size.height === "number" && Number.isFinite(size.height) ? size.height : void 0;
	const explicitDisplay = typeof attrs.display === "string" ? attrs.display : void 0;`;
// Table measurement and paint both add the projected margins. Represent the
// Word paragraph gap once when either side has automatic spacing.
function collapseCellAutomaticSpacing(blocks) {
  return blocks.map((block, index) => {
    const next = blocks[index + 1];
    if (block.kind !== 'paragraph' || next?.kind !== 'paragraph') return block;
    if (block.attrs?.contextualSpacing || next.attrs?.contextualSpacing) return block;
    const currentSpacing = block.attrs?.spacing;
    const nextSpacing = next.attrs?.spacing;
    if (!currentSpacing?.afterAutospacing && !nextSpacing?.beforeAutospacing) return block;
    const overlap = Math.min(currentSpacing?.after ?? 0, nextSpacing?.before ?? 0);
    if (overlap <= 0) return block;
    return { ...block, attrs: { ...block.attrs, spacing: { ...currentSpacing, after: currentSpacing.after - overlap } } };
  });
}
const tableCellFlow = 'const rowSpan = pickNumber(cellNode.attrs?.rowspan);\n\tconst colSpan = pickNumber(cellNode.attrs?.colspan);';
const converterPatches = [
  patch(styleLookup, 'resolve the referenced style ID before considering display names.', `function resolveStyleDefinition(params, styleId) {
	const styleDef = params.translatedLinkedStyles?.styles?.[styleId];
	if (styleDef) return { styleId, styleDef };
}`),
  patch('const missingStyle = DEFAULT_LINKED_STYLES[styleId];\n\t\t\tupdatedStyles.elements[0].elements.push(missingStyle);',
    'keep built-in style synthesis from shadowing imported styles in Word.', `const fallback = DEFAULT_LINKED_STYLES[styleId];
			const readName = style => style?.elements?.find(node => node.name === "w:name")?.attributes?.["w:val"];
			const name = readName(fallback)?.trim().toLowerCase();
			const type = fallback.attributes["w:type"];
			const source = name && elements.find(node => node.name === "w:style"
				&& node.attributes?.["w:type"] === type && readName(node)?.trim().toLowerCase() === name);
			if (!source) {
				elements.push(fallback);
				return;
			}
			// SuperDoc's built-in commands still address the canonical ID.
			// Give that fallback the source formatting and a distinct Word name.
			const alias = carbonCopy(source);
			alias.attributes["w:styleId"] = styleId;
			delete alias.attributes["w:default"];
			const nameNode = alias.elements.find(node => node.name === "w:name");
			const label = styleId + " (SourceryOffice)";
			let aliasName = label;
			let index = 2;
			while (elements.some(node => readName(node)?.trim().toLowerCase() === aliasName.toLowerCase())) {
				aliasName = label + " " + index++;
			}
			nameNode.attributes["w:val"] = aliasName;
			elements.push(alias);`),
  sectionGrid,
  patch('function toFlowBlocks(pmDoc, options) {', 'apply the section grid to projected paragraphs, including table cells.', `function officeLabGridLinePitch(sectPr) {
	const attrs = sectPr?.elements?.find(node => node.name === "w:docGrid")?.attributes;
	if (!["lines", "linesAndChars", "snapToChars"].includes(attrs?.["w:type"])) return;
	const pitch = Number(attrs["w:linePitch"]);
	if (Number.isFinite(pitch) && pitch > 0) return twipsToPx(pitch);
}
function officeLabApplyGrid(blocks, docx) {
	const settings = docx?.["word/settings.xml"]?.elements?.find(node => node.name === "w:settings")?.elements;
	const compat = settings?.find(node => node.name === "w:compat")?.elements;
	const compatEnabled = name => {
		const option = compat?.find(node => node.name === name);
		return Boolean(option && !["0", "false", "off"].includes(option.attributes?.["w:val"]));
	};
	const snapCellImages = compatEnabled("w:adjustLineHeightInTable") && !compatEnabled("w:doNotSnapToGridInCell");
	const withGrid = (block, pitch, inCell = false) => {
		if (block.kind === "table") {
			return {
				...block,
				rows: block.rows.map(row => ({
					...row,
					cells: row.cells.map(cell => ({
						...cell,
						blocks: cell.blocks?.map(child => withGrid(child, pitch, true))
					}))
				}))
			};
		}
		if (block.kind !== "paragraph" || block.attrs?.snapToGrid === false) return block;
		const spacing = block.attrs?.spacing;
		if (spacing?.lineRule === "exact") return block;
		return { ...block, attrs: { ...block.attrs, spacing: { ...spacing, gridLinePitch: pitch, snapGridImage: !inCell || snapCellImages } } };
	};
	let pitch;
	return blocks.map(block => {
		if (block.kind === "sectionBreak") pitch = block.attrs?.gridLinePitch;
		return pitch ? withGrid(block, pitch) : block;
	});
}
function toFlowBlocks(pmDoc, options) {`),
  {
    before: layoutBlocks,
    marker: '/* OfficeLab: leave cached flow blocks independent of the section grid. */',
    after: '/* OfficeLab: leave cached flow blocks independent of the section grid. */\n' +
      'const mergedBlocks = officeLabApplyGrid(mergeFusedParagraphs(mergeDropCapParagraphs(hydrateImageBlocks(blocks, options?.mediaFiles))), converterContext.docx);',
  },
  patch('spacing: normalizedSpacing,\n\t\tcontextualSpacing:', 'carry paragraph grid opt-out into layout.', `spacing: normalizedSpacing,
		snapToGrid: resolvedParagraphProperties.snapToGrid,
		contextualSpacing:`),
  patch('spacing.lineUnit = lineUnit;', 'retain the OOXML automatic line multiple for grid layout.', `spacing.lineUnit = lineUnit;
	if (lineUnit === "multiplier") spacing.gridLineMultiple = (lineRaw ?? AUTO_SPACING_LINE_DEFAULT) / AUTO_SPACING_LINE_DEFAULT;`),
  patch('function resolveExportSize(attrs, imageSize, src) {', 'preserve the source extent for drawings that have not been resized.', `function officeLabOriginalDrawingExtent(attrs) {
	const source = attrs.originalDrawingChildren?.find(entry => entry?.xml?.name === "wp:extent")?.xml?.attributes;
	const w = Number(source?.cx);
	const h = Number(source?.cy);
	if (!isFinitePositive(w) || !isFinitePositive(h)) return;
	if (attrs.size?.width === Math.round(w / 9525) && attrs.size?.height === Math.round(h / 9525)) return { w, h };
}
function resolveExportSize(attrs, imageSize, src) {
	const originalExtent = officeLabOriginalDrawingExtent(attrs);
	if (originalExtent) return originalExtent;`),
  patch(imageMeasure, 'use the source drawing extent for layout without changing image editing units.', `const size = attrs.size ?? {};
	const originalExtent = officeLabOriginalDrawingExtent(attrs);
	const width = originalExtent ? originalExtent.w / 9525 : typeof size.width === "number" && Number.isFinite(size.width) ? size.width : void 0;
	const height = originalExtent ? originalExtent.h / 9525 : typeof size.height === "number" && Number.isFinite(size.height) ? size.height : void 0;
	const explicitDisplay = typeof attrs.display === "string" ? attrs.display : void 0;`),
  patch('var parseTableCell = (args) => {', 'avoid double counting automatic spacing between cell paragraphs.',
    collapseCellAutomaticSpacing.toString() + '\nvar parseTableCell = (args) => {'),
  patch(tableCellFlow + '\n\treturn {\n\t\tid: context.nextBlockId(`cell-${rowIndex}-${cellIndex}`),\n\t\tblocks,\n\t\tparagraph: blocks[0]?.kind === "paragraph" ? blocks[0] : void 0,',
    'use the same collapsed cell gaps for measurement and paint.', tableCellFlow + `
	const flow = collapseCellAutomaticSpacing(blocks);
	return {
		id: context.nextBlockId(\`cell-\${rowIndex}-\${cellIndex}\`),
		blocks: flow,
		paragraph: flow[0]?.kind === "paragraph" ? flow[0] : void 0,`),
  patch('function encodeMarksFromRPr(runProperties, docx) {', 'resolve theme ink against the source document palette.', `function officeLabDisplayInk(color, docx) {
	const direct = color?.val;
	const fallback = typeof direct === "string" && direct.toLowerCase() === "auto"
		? "auto" : /^#?[0-9a-f]{6}$/i.test(direct ?? "") ? "#" + direct.replace(/^#/, "").toUpperCase() : null;
	const theme = color?.themeColor;
	if (!theme) return fallback;
	const logicalSlots = { text1: "t1", text2: "t2", background1: "bg1", background2: "bg2", hyperlink: "hyperlink", followedHyperlink: "followedHyperlink" };
	const aliases = { text1: "dk1", text2: "dk2", background1: "lt1", background2: "lt2", dark1: "dk1", dark2: "dk2", light1: "lt1", light2: "lt2", hyperlink: "hlink", followedHyperlink: "folHlink" };
	const settings = docx?.["word/settings.xml"]?.elements?.find(node => node.name === "w:settings");
	const mapping = settings?.elements?.find(node => node.name === "w:clrSchemeMapping")?.attributes;
	const slot = mapping?.["w:" + (logicalSlots[theme] ?? theme)] ?? theme;
	const base = getThemeColorPalette(docx)?.[aliases[slot] ?? slot];
	if (!/^#[0-9a-f]{6}$/i.test(base ?? "")) return fallback;
	const tint = /^[0-9a-f]{2}$/i.test(color.themeTint ?? "") ? parseThemePercentage(color.themeTint) : undefined;
	const shade = /^[0-9a-f]{2}$/i.test(color.themeShade ?? "") ? parseThemePercentage(color.themeShade) : undefined;
	if (tint == null && shade == null) return base;
	// Word transforms HSL luminance. Hue and saturation stay fixed.
	const rgb = Object.values(hexToRgb$1(base)).map(channel => channel / 255);
	const min = Math.min(...rgb);
	const max = Math.max(...rgb);
	const lightness = (min + max) / 2;
	const nextLightness = tint == null ? lightness * shade : 1 - (1 - lightness) * tint;
	const scale = max === min ? 0 : (1 - Math.abs(2 * nextLightness - 1)) / (1 - Math.abs(2 * lightness - 1));
	const [r, g, b] = rgb.map(channel => Math.round((nextLightness + (channel - lightness) * scale) * 255));
	return rgbToHex({ r, g, b }).toUpperCase();
}
function encodeMarksFromRPr(runProperties, docx) {`),
  patch(directColorMark, 'keep the document palette separate from interface appearance.', `case "color":
				textStyleAttrs[key] = officeLabDisplayInk(value, docx);
				break;`),
  patch('const colorValue = valueNode?.attributes?.val || valueNode?.attributes?.lastClr;', 'use the cached RGB value of DrawingML system colors.', `const colorValue = valueNode?.attributes?.lastClr || valueNode?.attributes?.val;`),
  patch('color: normalizeColor$1(runProps.color?.val),', 'resolve numbering ink with the same palette as text.', `color: normalizeColor$1(officeLabDisplayInk(runProps.color, converterContext?.docx)),`),
  patch('const valueFromMarks = runPropertiesFromMarks[key];\n\t\tconst valueFromStyles', 'preserve source theme references when text formatting is regenerated.', `let valueFromMarks = runPropertiesFromMarks[key];
		const originalThemeInk = key === "color" ? existingRunProperties?.color : undefined;
		if (originalThemeInk?.themeColor && officeLabDisplayInk(originalThemeInk, editor.converter?.convertedXml) === officeLabDisplayInk(valueFromMarks)) {
			valueFromMarks = originalThemeInk;
		}
		const valueFromStyles`),
];

const measurePatches = [
  patch('const { width: imageWidth, height: imageHeight } = getAtomicRunLayoutSize(run, measureAtomicText$1);',
    'reserve whole line grid pitches for inline pictures.', `const { width: imageWidth, height: naturalImageHeight } = getAtomicRunLayoutSize(run, measureAtomicText$1);
			const pitch = spacing?.snapGridImage ? spacing.gridLinePitch : 0;
			// Both values originate in Word units. Compare whole EMUs so a drawing
			// whose extent is exactly one pitch does not reserve a second pitch.
			const pitchEmu = Math.round(pitch * 9525);
			const imageHeight = pitchEmu > 0 ? Math.ceil(Math.round(naturalImageHeight * 9525) / pitchEmu) * pitch : naturalImageHeight;`),
  patch('const lineRule = spacing?.lineRule ?? "auto";\n\tif (["atLeast", "auto"].includes(lineRule))', 'measure automatic line spacing in document grid pitches.', `const lineRule = spacing?.lineRule ?? "auto";
	const gridPitch = spacing?.gridLinePitch;
	if (gridPitch > 0 && lineRule !== "exact") {
		const required = lineRule === "atLeast" ? Math.max(fontSize, computedHeight) : fontSize;
		const gridHeight = gridPitch * Math.max(1, Math.ceil(required / gridPitch - 1e-9));
		const multiple = lineRule === "auto" ? spacing.gridLineMultiple ?? 1 : 1;
		return Math.max(gridHeight * multiple, fontSize, maxHeight);
	}
	if (["atLeast", "auto"].includes(lineRule))`),
  patch('attrs.spacing?.lineRule ?? "",\n\t\t\tattrs.indent?.left', 'invalidate paragraph paint when its grid changes.', `attrs.spacing?.lineRule ?? "",
			attrs.spacing?.gridLinePitch ?? "",
			attrs.spacing?.gridLineMultiple ?? "",
			attrs.spacing?.snapGridImage ?? "",
			attrs.indent?.left`),
  patch('hash$3 = hashString(hash$3, attrs.spacing?.lineRule ?? "");', 'invalidate cell paint when its grid changes.', `hash$3 = hashString(hash$3, attrs.spacing?.lineRule ?? "");
							hash$3 = hashNumber(hash$3, attrs.spacing?.gridLinePitch ?? 0);
							hash$3 = hashNumber(hash$3, attrs.spacing?.gridLineMultiple ?? 0);
							hash$3 = hashNumber(hash$3, attrs.spacing?.snapGridImage ? 1 : 0);`),
  patch('if (s.lineRule) parts.push(\`sr:\${s.lineRule}\`);\n\t\t\t\t\t\t}', 'invalidate cell measurement when its grid changes.', `if (s.lineRule) parts.push(\`sr:\${s.lineRule}\`);
							if (s.gridLinePitch) parts.push(\`grid:\${s.gridLinePitch}:\${s.gridLineMultiple ?? 1}:\${s.snapGridImage === true}\`);
						}`),
  patch('if (s.lineRule) parts.push(\`sr:\${s.lineRule}\`);\n\t\t}', 'invalidate paragraph measurement when its grid changes.', `if (s.lineRule) parts.push(\`sr:\${s.lineRule}\`);
			if (s.gridLinePitch) parts.push(\`grid:\${s.gridLinePitch}:\${s.gridLineMultiple ?? 1}:\${s.snapGridImage === true}\`);
		}`),
];

// Accept the complete earlier document-grid patch before applying new patches.
// The patch runner still validates the resulting marker and code together.
const gridUpgrades = [...converterPatches, ...measurePatches].flatMap(({ after }) => {
  const previous = after
    .replace(/function officeLabApplyGrid\(blocks, docx\) \{[\s\S]*?const withGrid = \(block, pitch, inCell = false\) => \{/,
      'function officeLabApplyGrid(blocks) {\n\tconst withGrid = (block, pitch) => {')
    .replace('withGrid(child, pitch, true)', 'withGrid(child, pitch)')
    .replace(', snapGridImage: !inCell || snapCellImages', '')
    .replace('options?.mediaFiles))), converterContext.docx);', 'options?.mediaFiles))));')
    .replace(/\n\t+attrs\.spacing\?\.snapGridImage \?\? "",/, '')
    .replace(/\n\t+hash\$3 = hashNumber\(hash\$3, attrs\.spacing\?\.snapGridImage \? 1 : 0\);/, '')
    .replace(':\${s.snapGridImage === true}', '');
  return previous !== after ? [{ before: previous, after }] : [];
});

module.exports = { converterPatches, measurePatches, collapseCellAutomaticSpacing, gridUpgrades };
