// DOCX CJK line breaking allows a continuous CJK run to use a partial line.
// The upstream space-only tokenizer otherwise pushes that entire run down,
// and justification stretches the preceding Latin spaces across the page.
function needsCjkPartialWrap(text, line, wordWidth, inActiveTabGroup) {
  if (!line || line.width <= 0 || inActiveTabGroup || wordWidth + line.width <= line.maxWidth) return false;
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{L}\p{M}\p{P}\p{N}]+$/u.test(text);
}
const before = 'if (wordOnlyWidth > (currentLine ? currentLine.maxWidth : getEffectiveWidth(lines.length === 0 ? initialAvailableWidth : contentWidth)) + WIDTH_FUDGE_PX$1 && word$1.length > 1) {';
const marker = '/* OfficeLab: CJK words may fill the remaining line width before wrapping. */';
const after = marker + '\nif ((wordOnlyWidth > (currentLine ? currentLine.maxWidth : getEffectiveWidth(lines.length === 0 ? initialAvailableWidth : contentWidth)) + WIDTH_FUDGE_PX$1 || (' + needsCjkPartialWrap.toString() + ')(word$1, currentLine, wordOnlyWidth, inActiveTabGroup)) && word$1.length > 1) {';
function safeCjkCut(text,end) {
 if(!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text))return end;
 if(end<text.length&&/[A-Za-z0-9_]/.test(text[end])&&/[A-Za-z0-9_]/.test(text[end-1]??''))while(end>0&&/[A-Za-z0-9_]/.test(text[end-1]))end--;
 if(/[，。！？；：、）】》〉」』]/.test(text[end]??'')&&end>0)end--;
 return end;
}
const chunkBefore='const firstChunk = breakWordIntoChunks(wordToBreak, remainingWidth, font, ctx$1, run, wordToBreakStart)[0];';
const chunkMarker='/* OfficeLab: mixed CJK chunks preserve Latin words. */';
const chunkPrevious=chunkMarker+'\nlet firstChunk = breakWordIntoChunks(wordToBreak, remainingWidth, font, ctx$1, run, wordToBreakStart)[0];\nif(firstChunk){const cut=('+safeCjkCut.toString()+')(wordToBreak,firstChunk.text.length);if(cut!==firstChunk.text.length){const text=wordToBreak.slice(0,cut);firstChunk=cut?{text,width:measureRunWidth(text,font,ctx$1,run,wordToBreakStart)}:null;}}';
const chunkAfter=chunkPrevious.replace('wordToBreakStart)[0]', 'wordToBreakStart, block.attrs?.overflowPunct !== false)[0]');
module.exports = { needsCjkPartialWrap,safeCjkCut, upgrades:[{before:"/* OfficeLab: CJK words may fill the remaining line width before wrapping. */\nif ((wordOnlyWidth > (currentLine ? currentLine.maxWidth : getEffectiveWidth(lines.length === 0 ? initialAvailableWidth : contentWidth)) + WIDTH_FUDGE_PX$1 || (function needsCjkPartialWrap(text, line, wordWidth, inActiveTabGroup) {\n  if (!line || line.width <= 0 || inActiveTabGroup || wordWidth + line.width <= line.maxWidth) return false;\n  if (!/[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]/u.test(text)) return false;\n  return /^[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{P}\\p{N}]+$/u.test(text);\n})(word$1, currentLine, wordOnlyWidth, inActiveTabGroup)) && word$1.length > 1) {",after}],patches: [{ before, marker, after },{before:chunkBefore,marker:chunkMarker,after:chunkAfter}] };
module.exports.upgrades.push({ before: chunkPrevious, after: chunkAfter });
