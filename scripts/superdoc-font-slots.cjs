// Preserve the native script-specific font attributes when imported textStyle
// marks merge. Choosing a display font must not destroy DOCX font identity.
const { fontStack } = require('./superdoc-east-asian-layout.cjs');
const before = `const resolveFontFamily$1 = (textStyleAttrs, text$2) => {
\tif (!text$2) return textStyleAttrs;
\tconst eastAsiaFont = textStyleAttrs?.eastAsiaFontFamily;
\tif (!(eastAsiaFont || textStyleAttrs?.csFontFamily)) return textStyleAttrs;
\tconst normalized = { ...textStyleAttrs };
\tdelete normalized.eastAsiaFontFamily;
\tdelete normalized.csFontFamily;
\tif (!(typeof text$2 === "string" && containsEastAsianCharacters(text$2))) return normalized;
\treturn {
\t\t...normalized,
\t\tfontFamily: eastAsiaFont
\t};
};`;
const marker = '/* OfficeLab: imported marks retain Latin, East Asian and complex-script font slots. */';
const importPatch = { before, marker, after: marker + '\nconst resolveFontFamily$1 = (textStyleAttrs, text$2) => textStyleAttrs;' };
const flowPatch = {
  before: 'return {\n\t\tfontFamily: toCssFontFamily(fontFamily),\n\t\tfontSize,\n\t\tbold: runProps.bold,',
  marker: '/* OfficeLab: retain East Asian font before generic CSS fallback. */',
  after: 'return {\n\t\t/* OfficeLab: retain East Asian font before generic CSS fallback. */\n' +
    '\t\t' + fontStack + '\n\t\tfontSize,\n\t\tbold: runProps.bold,',
};
const upgrades = [{
  before: '/* OfficeLab: retain East Asian font before generic CSS fallback. */\n' +
    '\t\tfontFamily: toCssFontFamily(fontFamily, { fallback: runProps.fontFamily?.eastAsia && normalizeFontNameForLookup(runProps.fontFamily.eastAsia) !== normalizeFontNameForLookup(fontFamily) ? runProps.fontFamily.eastAsia + ", " + inferGenericFallbackFromFontName(fontFamily) : undefined }),',
  after: '/* OfficeLab: retain East Asian font before generic CSS fallback. */\n\t\t' + fontStack,
}];
const historyPatch = {
  before: 'const calculateInlineRunPropertiesPlugin = (editor) => new Plugin({ appendTransaction(transactions, _oldState, newState) {\n\tconst tr = newState.tr;',
  marker: '/* OfficeLab: history restores complete run properties without rederiving them. */',
  after: 'const calculateInlineRunPropertiesPlugin = (editor) => new Plugin({ appendTransaction(transactions, _oldState, newState) {\n' +
    '\t/* OfficeLab: history restores complete run properties without rederiving them. */\n' +
    '\tif (transactions.some(transaction => transaction.getMeta(historyKey))) return null;\n\tconst tr = newState.tr;',
};
module.exports = { ...importPatch, flowPatch, historyPatch, upgrades, patches: [importPatch, flowPatch, historyPatch] };
