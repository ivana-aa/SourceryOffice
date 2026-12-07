import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM, VirtualConsole } from 'jsdom';

const upstreamCss = await fs.readFile(new URL('../node_modules/superdoc/dist/style.css', import.meta.url), 'utf8');
const localCss = await fs.readFile(new URL('../src/caret-appearance.css', import.meta.url), 'utf8').catch(error => {
  if (error.code === 'ENOENT') return ''; // Test the missing behavior before the stylesheet exists.
  throw error;
});

function fixture() {
  // Pinned SuperDoc's createCaretElement paints a black bar with a white outline.
  // The contenteditable stays in a separate invisible host used by the IME bridge.
  const caret = '<div class="presentation-editor__selection-caret" style="position:absolute;left:12px;top:20px;width:2px;height:18px;background-color:#000000;box-shadow:0 0 0 1px rgba(255,255,255,.92);pointer-events:none"></div>';
  const layers = `<div class="presentation-editor__selection-layer--local">${caret}</div><div class="presentation-editor__selection-layer--remote"><div class="presentation-editor__remote-caret" style="background-color:rgb(255,0,0)"></div></div><div class="presentation-editor__hidden-host" style="opacity:0"><div contenteditable="true">IME</div></div><p class="superdoc-line">正文</p>`;
  const dom = new JSDOM(`<body><div id="documents"><div id="active" class="engine-stage">${layers}</div><div id="parked" class="parked-stage" hidden>${layers}</div><div id="staging" class="engine-stage staging">${layers}</div></div><div id="outside">${layers}</div></body>`, { virtualConsole: new VirtualConsole() });
  const document = dom.window.document;
  for (const css of [upstreamCss, localCss]) {
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
  }
  const style = selector => dom.window.getComputedStyle(document.querySelector(selector));
  return { dom, document, style };
}

function animationFrames(document, name) {
  const rule = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).find(rule => rule.name === name && rule.type === 7);
  assert.ok(rule, 'the effective caret animation has keyframes');
  return [...rule.cssRules].flatMap(frame => frame.keyText.split(',').map(key => ({
    percent: key.trim() === 'to' ? 100 : key.trim() === 'from' ? 0 : Number.parseFloat(key),
    opacity: Number(frame.style.opacity),
  }))).sort((a, b) => a.percent - b.percent);
}

test('active local caret alternates fully visible and transparent without gray interpolation', () => {
  const f = fixture();
  try {
    const style = f.style('#active .presentation-editor__selection-caret');
    const name = style.animationName || style.animation.trim().split(/\s+/).at(-1);
    const frames = animationFrames(f.document, name);
    assert.equal(frames.find(frame => frame.percent === 0)?.opacity, 1);
    assert.equal(frames.at(-1).opacity, 0, 'off-phase must make the full bar and white outline transparent');
    assert.ok(frames.every(frame => frame.opacity === 0 || frame.opacity === 1));
    assert.equal(style.animationTimingFunction.replace(/\s+/g, ''), 'steps(1,end)', 'no intermediate gray frames');
    assert.equal(style.backgroundColor, 'rgb(0, 0, 0)');
    assert.equal(style.boxShadow, '0 0 0 1px rgba(255,255,255,.92)');
    assert.equal(style.width, '2px'); assert.equal(style.height, '18px');
  } finally { f.dom.window.close(); }
});

test('reduced motion keeps the active local caret steadily visible', () => {
  const f = fixture();
  try {
    // JSDOM has no media engine; activate the actual matching media rule's CSS.
    const media = [...f.document.styleSheets].flatMap(sheet => [...sheet.cssRules]).filter(rule => rule.conditionText?.replace(/\s+/g, '') === '(prefers-reduced-motion:reduce)');
    const style = f.document.createElement('style');
    style.textContent = media.flatMap(rule => [...rule.cssRules].map(nested => nested.cssText)).join('\n');
    f.document.head.append(style);
    const computed = f.style('#active .presentation-editor__selection-caret');
    assert.equal(computed.animationName, 'none');
    assert.equal(computed.opacity, '1');
  } finally { f.dom.window.close(); }
});

test('caret styling leaves parked/staging documents, remote cursors, text and IME anchors alone', () => {
  const f = fixture();
  try {
    for (const container of ['#parked', '#staging', '#outside']) {
      const style = f.style(`${container} .presentation-editor__selection-caret`);
      assert.equal(style.animationName, '', `${container} keeps its existing animation rules`);
      assert.equal(style.opacity, '');
    }
    assert.equal(f.document.querySelector('#parked').hidden, true);
    assert.equal(f.style('#active .presentation-editor__remote-caret').animationName, '');
    assert.equal(f.style('#active .presentation-editor__remote-caret').backgroundColor, 'rgb(255, 0, 0)');
    assert.equal(f.style('#active .superdoc-line').opacity, '');
    assert.equal(f.style('#active .presentation-editor__selection-layer--local').opacity, '');
    assert.equal(f.style('#active .presentation-editor__hidden-host').opacity, '0');
    assert.equal(f.style('#active [contenteditable]').animationName, '');
  } finally { f.dom.window.close(); }
});
