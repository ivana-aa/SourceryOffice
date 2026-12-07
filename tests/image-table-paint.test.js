import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';

// Exercise the installed native renderer, rather than a copy of its identity
// logic. Neutral style helpers isolate its PM identity contract from layout.
async function renderer() {
  const chunks = new URL('../node_modules/superdoc/dist/chunks/', import.meta.url);
  const files = await fs.readdir(chunks);
  const name = files.find(name => /^src-.*\.es\.js$/.test(name));
  const source = await fs.readFile(new URL(name, chunks), 'utf8');
  const start = source.indexOf('const createBlockImageContent = '), end = source.indexOf('const buildImageHyperlinkAnchor = ', start);
  assert.ok(start > 0 && end > start, 'native renderer extraction is unambiguous');
  return Function('applyImageObjectFit', 'resolveBlockImageShapeClipPath', 'applyImageClipPath', 'resolveBlockImageClipPath', 'buildImageFilters', 'resolveImageOpacity', source.slice(start, end) + '\nreturn createBlockImageContent;')(
    () => {}, () => undefined, () => {}, () => undefined, () => [], () => undefined);
}

async function pointerHit(chain) {
  const chunks = new URL('../node_modules/superdoc/dist/chunks/', import.meta.url), files = await fs.readdir(chunks);
  const source = await fs.readFile(new URL(files.find(name => /^src-.*\.es\.js$/.test(name)), chunks), 'utf8');
  const start = source.indexOf('function clickToPositionDom('), end = source.indexOf('function resolvePositionWithinFragmentDom(', start);
  return Function('log', 'logHitChain', 'findPageElement', 'getContainerDocument', 'safeElementsFromPoint', 'hasElementsFromPoint', 'resolveFragment', 'resolveLineAtX', 'findScopedLineContainer', 'CLASS', source.slice(start,end)+'\nreturn clickToPositionDom;')(
    () => {}, () => {}, host => host.querySelector('.superdoc-page'), host => host.ownerDocument, () => chain, () => true, () => null, () => null, () => null,
    { fragment: 'superdoc-fragment', line: 'superdoc-line', tableFragment: 'superdoc-table-fragment' });
}

test('native table images retain each exact PM range and ID even when two images share one resource', async () => {
  const paint = await renderer(), dom = new JSDOM('<!doctype html><body></body>');
  try {
    const first = { kind: 'image', src: 'data:image/png;base64,shared', attrs: { pmStart: 31, pmEnd: 32, sdImageId: 'first' } };
    const second = { ...first, attrs: { pmStart: 80, pmEnd: 81, sdImageId: 'second' } };
    for (const block of [first, second]) {
      const img = paint({ doc: dom.window.document, block, className: 'superdoc-table-image' });
      assert.equal(img.dataset.pmStart, String(block.attrs.pmStart));
      assert.equal(img.dataset.pmEnd, String(block.attrs.pmEnd));
      assert.equal(img.dataset.sdImageId, block.attrs.sdImageId);
      assert.equal(img.dataset.nodeType, 'image');
      assert.equal(img.className, 'superdoc-table-image');
    }
  } finally { dom.window.close(); }
});

test('table painter refuses malformed PM identities and leaves other image surfaces unchanged', async () => {
  const paint = await renderer(), dom = new JSDOM('<!doctype html><body></body>');
  try {
    for (const attrs of [{}, { pmStart: -1, pmEnd: 0 }, { pmStart: 3, pmEnd: 8 }, { pmStart: 3.5, pmEnd: 4.5 }]) {
      const img = paint({ doc: dom.window.document, block: { src: 'shared', attrs }, className: 'superdoc-table-image' });
      assert.equal(img.hasAttribute('data-pm-start'), false);
    }
    const image = paint({ doc: dom.window.document, block: { src: 'shared', attrs: { pmStart: 0, pmEnd: 1, sdImageId: 'image' } } });
    assert.equal(image.hasAttribute('data-pm-start'), false, 'top-level fragment identity remains on its native wrapper');
  } finally { dom.window.close(); }
});

test('native table image hit-testing uses its own PM range even when the floating object has no text line hit', async () => {
  const dom = new JSDOM('<div id="host"><div class="superdoc-page"><div class="superdoc-fragment superdoc-table-fragment"><img class="superdoc-table-image" data-pm-start="31" data-pm-end="32"></div></div></div>');
  try {
    const host=dom.window.document.querySelector('#host'), image=host.querySelector('img'), table=image.parentElement, page=table.parentElement;
    const hit=await pointerHit([image,table,page]);
    assert.equal(hit(host,20,30),31);
    image.dataset.pmStart='80'; image.dataset.pmEnd='81'; assert.equal(hit(host,20,30),80);
    image.dataset.pmEnd='999'; assert.equal(hit(host,20,30),null);
  } finally { dom.window.close(); }
});

test('native table image hit recovery does not steal overlaid text or another editor surface', async () => {
  const dom = new JSDOM('<div id="host"><div class="superdoc-page"><div class="superdoc-fragment superdoc-table-fragment"><span>text</span><img class="superdoc-table-image" data-pm-start="31" data-pm-end="32"></div></div></div><div id="other"><div class="superdoc-page"></div></div>');
  try {
    const host=dom.window.document.querySelector('#host'), image=host.querySelector('img'), table=image.parentElement, page=table.parentElement;
    const textHit=await pointerHit([host.querySelector('span'),image,table,page]); assert.equal(textHit(host,20,30),null);
    const foreignHit=await pointerHit([image,table,page]); assert.equal(foreignHit(dom.window.document.querySelector('#other'),20,30),null);
  } finally { dom.window.close(); }
});

test('native image paint versions change for floating anchor offsets and wrapping without changing image dimensions',async()=>{
  const chunks=new URL('../node_modules/superdoc/dist/chunks/',import.meta.url),files=await fs.readdir(chunks);
  const source=await fs.readFile(new URL(files.find(name=>/^src-.*\.es\.js$/.test(name)),chunks),'utf8');
  const start=source.indexOf('var renderedBlockImageVersion = '),end=source.indexOf('var renderedInlineImageRunVersion = ',start);
  const version=Function('imageLuminanceVersion','imageAlphaModFixVersion','imageHyperlinkVersion','resolveBlockClipPath','resolveBlockShapeClipPath',source.slice(start,end)+'\nreturn renderedBlockImageVersion;')(()=>'',()=>'',()=>'',()=>'',()=>'');
  const image={src:'shared',width:200,height:100,anchor:{isAnchored:true,offsetH:0,offsetV:0},wrap:{type:'Square'}};
  assert.notEqual(version(image),version({...image,anchor:{...image.anchor,offsetH:30}}));
  assert.notEqual(version(image),version({...image,anchor:{...image.anchor,offsetV:40}}));
  assert.notEqual(version(image),version({...image,wrap:{type:'None',behindDoc:true}}));
});
