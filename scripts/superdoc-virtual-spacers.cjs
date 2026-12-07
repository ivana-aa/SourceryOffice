// SuperDoc's pointer-selection pins temporarily change the mounted page set.
// A spacer must retain the same fractional height as the pages it replaces.
const patches = [];
function patch(before, label, after) {
  const marker = `/* OfficeLab: ${label}. */`;
  patches.push({before, marker, after: marker + '\n' + after});
}
patch('gap.style.height = `${Math.max(0, Math.floor(gapHeight))}px`;',
  'virtual page gaps preserve subpixel geometry',
  'gap.style.height = `${Math.max(0, gapHeight)}px`;');
patch('const bottom$1 = this.contentTotalHeight() - this.topOfIndex(end$1 + 1);\n\t\tthis.topSpacerEl.style.height = `${Math.max(0, Math.floor(top$1))}px`;\n\t\tthis.bottomSpacerEl.style.height = `${Math.max(0, Math.floor(bottom$1))}px`;',
  'virtual window spacers preserve subpixel geometry',
  'const bottom$1 = this.contentTotalHeight() - this.topOfIndex(end$1 + 1);\n\t\tthis.topSpacerEl.style.height = `${Math.max(0, top$1)}px`;\n\t\tthis.bottomSpacerEl.style.height = `${Math.max(0, bottom$1)}px`;');
patch('const bottom$1 = this.topOfIndex(n) - this.topOfIndex(clampedLast + 1) - this.virtualGap;\n\t\tthis.topSpacerEl.style.height = `${Math.max(0, Math.floor(top$1))}px`;\n\t\tthis.bottomSpacerEl.style.height = `${Math.max(0, Math.floor(bottom$1))}px`;',
  'pinned page spacers preserve subpixel geometry',
  'const bottom$1 = this.topOfIndex(n) - this.topOfIndex(clampedLast + 1) - this.virtualGap;\n\t\tthis.topSpacerEl.style.height = `${Math.max(0, top$1)}px`;\n\t\tthis.bottomSpacerEl.style.height = `${Math.max(0, bottom$1)}px`;');
module.exports = {patches};
