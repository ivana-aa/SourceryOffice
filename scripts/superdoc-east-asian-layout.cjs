// OfficeLab modifications to SuperDoc 1.47.2 (AGPL-3.0).
const patch = (before, name, code) => {
  const marker = '/* OfficeLab: ' + name + ' */';
  return { before, marker, after: marker + '\n' + code };
};

function eastAsianThemeScript(language) {
  if (typeof language !== 'string') return;
  if (/^ja(?:-|$)/i.test(language)) return 'Jpan';
  if (/^ko(?:-|$)/i.test(language)) return 'Hang';
  if (/^zh(?:-|$)/i.test(language)) {
    return /-(?:hant|tw|hk|mo)(?:-|$)/i.test(language) ? 'Hant' : 'Hans';
  }
}

function displayedEastAsianFont(slots, language, docx) {
  if (!slots) return;
  const name = slots.eastAsiaTheme;
  if (!name) return slots.eastAsia;
  const elements = docx?.['word/theme/theme1.xml']?.elements;
  const child = (children, name) => children?.find(node => node?.name === name)?.elements;
  const scheme = child(child(child(elements, 'a:theme'), 'a:themeElements'), 'a:fontScheme');
  const section = child(scheme, name.startsWith('minor') ? 'a:minorFont' : 'a:majorFont');
  const settings = child(docx?.['word/settings.xml']?.elements, 'w:settings');
  const themeLanguage = settings?.find(node => node?.name === 'w:themeFontLang')?.attributes?.['w:eastAsia'];
  const script = eastAsianThemeScript(language) ?? eastAsianThemeScript(themeLanguage);
  return section?.find(node => node.name === 'a:ea')?.attributes?.typeface ||
    (script && section?.find(node => node.name === 'a:font' && node.attributes?.script === script)?.attributes?.typeface) ||
    slots.eastAsia;
}

// Word's East Asian layout uses the East Asian face for explicit Latin/CJK spaces.
// Only substitute the space in the projected runs. The source string and positions stay intact.
function projectEastAsianSpaces(runs, { eastAsianSpaces = true, compressPunctuation = false } = {}) {
  const ideograph = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const latinOrNumber = /[\p{Script=Latin}0-9]/u;
  const isText = run => typeof run?.text === 'string' && (!run.kind || run.kind === 'text') && !run.token;
  const mixedScript = compressPunctuation && runs.some(run => latinOrNumber.test(run.text ?? ''))
    && runs.some(run => ideograph.test(run.text ?? ''));
  const charBefore = (text, offset) => {
    const unit = text.charCodeAt(offset - 1);
    return text.slice(offset - (unit >= 0xDC00 && unit <= 0xDFFF ? 2 : 1), offset);
  };
  const charAt = (text, offset) => offset < text.length ? String.fromCodePoint(text.codePointAt(offset)) : '';
  return runs.flatMap((run, index) => {
    if (!isText(run)) return [run];
    const previous = isText(runs[index - 1]) ? runs[index - 1] : undefined;
    const following = isText(runs[index + 1]) ? runs[index + 1] : undefined;
    const pieces = [];
    let start = 0;
    for (const match of run.text.matchAll(/[ 、。，；：！？]/g)) {
      const i = match.index;
      const left = i > 0 ? charBefore(run.text, i) : previous ? charBefore(previous.text, previous.text.length) : '';
      const right = i + 1 < run.text.length ? charAt(run.text, i + 1) : charAt(following?.text ?? '', 0);
      const leftEastAsian = ideograph.test(left) && latinOrNumber.test(right);
      const rightEastAsian = ideograph.test(right) && latinOrNumber.test(left);
      const neighbor = leftEastAsian && i === 0 ? previous : rightEastAsian && i === run.text.length - 1 ? following : run;
      const space = match[0] === ' ';
      const family = space && eastAsianSpaces && (leftEastAsian || rightEastAsian) && neighbor?.officeLabEastAsianFont;
      // The legacy Word compatibility mode compresses the advance after closing
      // punctuation before an ideograph when mixed-script fitting is enabled.
      const reduction = !space && mixedScript && ideograph.test(right) ? (run.fontSize ?? 0) * .12 : 0;
      if (!family && !reduction) continue;
      const slice = (from, to, fontFamily, punctuationCompression) => ({
        ...run,
        text: run.text.slice(from, to),
        pmStart: run.pmStart == null ? undefined : run.pmStart + from,
        pmEnd: run.pmStart == null ? undefined : run.pmStart + to,
        fontFamily,
        ...punctuationCompression ? { officeLabPunctuationCompression: punctuationCompression } : {},
      });
      if (i > start) pieces.push(slice(start, i, run.fontFamily));
      pieces.push(slice(i, i + 1, family || run.fontFamily, reduction));
      start = i + 1;
    }
    if (!pieces.length) return [run];
    if (start < run.text.length) {
      pieces.push({ ...run, text: run.text.slice(start), pmStart: run.pmStart == null ? undefined : run.pmStart + start });
    }
    return pieces;
  });
}

function isEastAsianClosingPunctuation(character) {
  return /[\u3001\u3002\u3009\u300B\u300D\u300F\u3011\u3015\u3017\u3019\u301B\uFF01\uFF09\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F\uFF3D]/u.test(character);
}

// Fit an unbreakable word by using the unused half-em of the closing
// punctuation box. Keep the reduction local to the measured line.
function fitWordByCompressingPunctuation(line, runs, overflow) {
  const candidates = [];
  let capacity = 0;
  for (const segment of line.segments ?? []) {
    if (segment.x != null || segment.precedingTabEndX != null) return false;
    const run = runs[segment.runIndex];
    if (!run?.officeLabPunctuationCompression) continue;
    const used = line.officeLabPunctuationFit?.[segment.runIndex] ?? 0;
    const available = Math.min(segment.width, run.fontSize / 2 - run.officeLabPunctuationCompression - used);
    if (available <= 0) continue;
    candidates.push({ segment, used, available });
    capacity += available;
  }
  if (capacity < overflow) return false;
  line.officeLabPunctuationFit ??= {};
  for (const { segment, used, available } of candidates) {
    const reduction = overflow * available / capacity;
    line.officeLabPunctuationFit[segment.runIndex] = used + reduction;
    segment.width -= reduction;
  }
  line.width -= overflow;
  return true;
}

const analyzeFont = 'const computeRunAttrs = (runProps, converterContext, defaultFontSizePx = 12, defaultFontFamily = "Times New Roman") => {';
const projectParagraph = 'function paragraphToFlowBlocks({ para, nextBlockId, positions, storyKey, trackedChangesConfig, bookmarks, hyperlinkConfig = DEFAULT_HYPERLINK_CONFIG, themeColors, converters: converters$1, converterContext, enableComments = true, stableBlockId, previousParagraphFont }) {';
const fontStack = `fontFamily: toCssFontFamily(fontFamily, {
			fallback: eastAsianTypeface && normalizeFontNameForLookup(eastAsianTypeface) !== normalizeFontNameForLookup(fontFamily)
				? (converterContext?.docx?.["word/theme/theme1.xml"] && normalizeFontNameForLookup(fontFamily) !== "cambria" ? "Cambria, " : "")
					+ eastAsianTypeface + ", " + inferGenericFallbackFromFontName(fontFamily)
				: undefined
		}),
		officeLabEastAsianFont: eastAsianTypeface ? toCssFontFamily(eastAsianTypeface) : undefined,`;
const converterPatches = [
  patch(`for (let runIndex = line.fromRun; runIndex <= line.toRun; runIndex += 1) {
		const run$1 = block.runs[runIndex];
		if (!run$1) continue;
		if (run$1.kind === "tab") {`, 'paint extra punctuation fitting for this line only.', `for (let runIndex = line.fromRun; runIndex <= line.toRun; runIndex += 1) {
		const sourceRun = block.runs[runIndex];
		if (!sourceRun) continue;
		const reduction = line.officeLabPunctuationFit?.[runIndex];
		const run$1 = reduction ? {
			...sourceRun,
			officeLabPunctuationCompression: sourceRun.officeLabPunctuationCompression + reduction
		} : sourceRun;
		if (run$1.kind === "tab") {`),
  patch(analyzeFont, 'resolve East Asian font slots using the document theme language.',
    eastAsianThemeScript.toString() + '\n' + displayedEastAsianFont.toString() + '\n' + analyzeFont),
  patch('const vertAlign = runProps.vertAlign;', 'select the effective East Asian face before measuring text.', `const eastAsianTypeface = displayedEastAsianFont(runProps.fontFamily, runProps.lang?.eastAsia, converterContext?.docx);
	const vertAlign = runProps.vertAlign;`),
  patch('floatAlignment,\n\t\tpageBreakBefore: resolvedParagraphProperties.pageBreakBefore,', 'carry the source punctuation overflow preference into layout.', `floatAlignment,
		overflowPunct: resolvedParagraphProperties.overflowPunct,
		pageBreakBefore: resolvedParagraphProperties.pageBreakBefore,`),
  patch(projectParagraph, 'preserve East Asian spaces without rewriting document text.', projectEastAsianSpaces.toString() + '\n' + projectParagraph),
  patch('const finalizeParagraphBlocks = (outputBlocks) => {', 'apply East Asian layout to explicit spaces in the source paragraph.', `const settings = converterContext?.docx?.["word/settings.xml"]?.elements?.find(node => node.name === "w:settings")?.elements;
	const useFELayout = settings?.find(node => node.name === "w:compat")?.elements?.find(node => node.name === "w:useFELayout");
	const projectSpaces = useFELayout && !["false", "0", "off"].includes(useFELayout.attributes?.["w:val"]);
	const spacingControl = settings?.find(node => node.name === "w:characterSpacingControl")?.attributes?.["w:val"];
	const allowCompression = projectSpaces && ["compressPunctuation", "compressPunctuationAndJapaneseKana"].includes(spacingControl);
	const finalizeParagraphBlocks = (outputBlocks) => {
		if (projectSpaces) for (const block of outputBlocks) {
			if (block.kind !== "paragraph") continue;
			block.runs = projectEastAsianSpaces(block.runs, { compressPunctuation: allowCompression });
		}`),
];

const splitWords = 'var breakWordIntoChunks = (word$1, maxWidth, font, ctx$1, run, startOffset) => {';
const measureRun = 'return roundValue(getMeasuredTextWidth(applyTextTransform(text, run, startOffset), font, letterSpacing, ctx$1));';
const measurePatches = [
  patch(splitWords, 'apply Word punctuation overflow at a soft line end.',
    isEastAsianClosingPunctuation.toString() + '\n' + splitWords.replace('startOffset)', 'startOffset, overflowPunct)')),
  patch('if (testWidth > maxWidth && currentChunk.length > 0) {\n\t\t\tchunks.push({', 'allow one closing mark to hang beyond the line extent.', `if (testWidth > maxWidth && currentChunk.length > 0) {
			if (overflowPunct && isEastAsianClosingPunctuation(char)) {
				chunks.push({ text: testChunk, width: testWidth });
				currentChunk = "";
				currentWidth = 0;
				continue;
			}
			chunks.push({`),
  patch('const chunks = breakWordIntoChunks(wordToBreak, chunkWidth, font, ctx$1, run, wordToBreakStart);', 'use the paragraph punctuation rule when splitting long text.',
    'const chunks = breakWordIntoChunks(wordToBreak, chunkWidth, font, ctx$1, run, wordToBreakStart, block.attrs?.overflowPunct !== false);'),
  patch('if (attrs.keepLines) parts.push("kl");', 'include punctuation overflow in paragraph measurement identity.', `if (attrs.keepLines) parts.push("kl");
		if (attrs.overflowPunct === false) parts.push("op:0");`),
  patch('if (cellDir) parts.push(`dir:${cellDir}`);', 'include punctuation overflow in cell measurement identity.', `if (cellDir) parts.push(\`dir:\${cellDir}\`);
						if (attrs.overflowPunct === false) parts.push("op:0");`),
  patch(measureRun,
    'measure the compressed punctuation advance.', `const glyphWidth = getMeasuredTextWidth(applyTextTransform(text, run, startOffset), font, letterSpacing, ctx$1);
	return roundValue(Math.max(0, glyphWidth - (text ? run.officeLabPunctuationCompression ?? 0 : 0)));`),
  patch('if (run.letterSpacing != null) element.style.letterSpacing = `${run.letterSpacing}px`;', 'paint the measured punctuation advance.',
    'if (run.letterSpacing != null || run.officeLabPunctuationCompression) element.style.letterSpacing = `${(run.letterSpacing ?? 0) - (run.officeLabPunctuationCompression ?? 0)}px`;'),
  patch('fontFamily ? `ff:${fontFamily}` : "",\n\t\thighlight ? ', 'invalidate text measurement when punctuation compression changes.', `fontFamily ? \`ff:\${fontFamily}\` : "",
		run.officeLabPunctuationCompression ?? "",
		highlight ? `),
  patch('textRun.letterSpacing != null ? textRun.letterSpacing : "",', 'invalidate text paint when punctuation compression changes.', `textRun.letterSpacing != null ? textRun.letterSpacing : "",
				textRun.officeLabPunctuationCompression ?? "",`),
];

const fitPunctuation = 'let compressedWidth = null;\n\t\t\t\tif (shouldBreak && justifyAlignment) {';
const measureRunWidth = 'var measureRunWidth = (text, font, ctx$1, run, startOffset) => {';
measurePatches.push(
  patch(measureRunWidth, 'measure optional punctuation fitting within the existing line.',
    fitWordByCompressingPunctuation.toString() + '\n' + measureRunWidth),
  patch(fitPunctuation, 'keep an atomic Latin or numeric word if closing punctuation can contract.', `let compressedWidth = null;
				if (shouldBreak && /^[\\p{Script=Latin}0-9][\\p{Script=Latin}0-9._-]*$/u.test(word$1)
					&& fitWordByCompressingPunctuation(currentLine, runsToProcess, currentLine.width + boundarySpacing + wordOnlyWidth - availableWidth)) {
					shouldBreak = false;
				}
				if (shouldBreak && justifyAlignment) {`)
);

module.exports = { converterPatches, measurePatches, displayedEastAsianFont, projectEastAsianSpaces, fontStack };
