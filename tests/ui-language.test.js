import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { attachUiLanguage, toolbarTexts } from '../src/ui-language.js';
import en from '../src/locales/en-US.js';

test('Chinese toolbar catalog covers every retained English toolbar key', () => {
  const zh = toolbarTexts('zh-CN');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en.toolbar).sort());
  for (const value of Object.values(zh)) assert.match(value, /[\u4e00-\u9fff]/);
  assert.equal(toolbarTexts('en-US').italic, 'Italic');
});

test('only generated image hints translate inside painted pages; user alt/name/title and text remain original',async()=>{
  const dom=new JSDOM('<body><div id="toolbar"></div><div class="superdoc-page"><img data-node-type="image" data-pm-start="1" title="Image" alt="Picture 1"><img data-node-type="image" data-pm-start="2" title="Title" alt="Title"><span>Image Title</span></div></body>');
  const doc=dom.window.document,control=attachUiLanguage({document:doc,toolbar:doc.querySelector('#toolbar')});
  assert.equal(doc.querySelector('img').title,'图片');assert.equal(doc.querySelector('img').alt,'Picture 1');
  assert.equal(doc.querySelectorAll('img')[1].title,'Title');assert.equal(doc.querySelector('span').textContent,'Image Title');
  control.destroy();dom.window.close();
});

test('translation is confined to UI labels, not document contents, font values or saved style ids', async () => {
  const dom = new JSDOM('<body><div id="toolbar-area"><button aria-label="Italic" title="Italic">I</button><div data-item="btn-linkedStyles"><span class="sd-button-label">Title</span></div><div data-item="btn-fontFamily"><input aria-label="Font family" value="Times New Roman"></div></div><div class="superdoc-page"><span>Italic Title Normal</span></div><div class="sd-tooltip">Insert table</div></body>');
  const doc=dom.window.document, control=attachUiLanguage({document:doc,toolbar:doc.querySelector('#toolbar-area')});
  assert.equal(doc.querySelector('button').title,'斜体');assert.equal(doc.querySelector('button').getAttribute('aria-label'),'斜体');
  assert.equal(doc.querySelector('.sd-button-label').textContent,'标题');
  assert.equal(doc.querySelector('input').value,'Times New Roman');
  assert.equal(doc.querySelector('input').getAttribute('aria-label'),'字体');
  assert.equal(doc.querySelector('.superdoc-page').textContent,'Italic Title Normal');
  assert.equal(doc.querySelector('.sd-tooltip').textContent,'插入表格');
  const late=doc.createElement('div');late.className='sd-tooltip-content';late.textContent='Undo';doc.body.append(late);
  await new Promise(resolve=>dom.window.setTimeout(resolve,0));assert.equal(late.textContent,'撤销');
  control.setLocale('en-US');assert.equal(doc.querySelector('button').title,'Italic');assert.equal(doc.querySelector('.sd-button-label').textContent,'Title');
  assert.equal(doc.querySelector('.superdoc-page').textContent,'Italic Title Normal');control.destroy();dom.window.close();
});

test('native teleported dropdowns translate controls and attributes while font names and user input stay untouched',async()=>{
  const dom=new JSDOM('<body><div id="toolbar"></div><div class="sd-toolbar-dropdown-menu"><span>Link details</span><button>Edit link</button><input placeholder="Type or paste a link" value="https://example.test/Title"><input placeholder="Text" value="Italic"></div><div class="sd-font-combobox__listbox" aria-label="Font family"><div data-item="btn-fontFamily-option" aria-label="Font family - Times New Roman">Times New Roman</div></div></body>');
  const doc=dom.window.document,control=attachUiLanguage({document:doc,toolbar:doc.querySelector('#toolbar')});
  assert.equal(doc.querySelector('span').textContent,'链接详情');assert.equal(doc.querySelector('button').textContent,'编辑链接');
  assert.equal(doc.querySelector('input').placeholder,'输入或粘贴链接');assert.equal(doc.querySelector('input').value,'https://example.test/Title');
  assert.equal(doc.querySelector('.sd-font-combobox__listbox').getAttribute('aria-label'),'字体');assert.equal(doc.querySelector('[data-item]').textContent,'Times New Roman');
  control.destroy();dom.window.close();
});

test('a later native custom label replaces cached source instead of being reverted on locale change',async()=>{
  const dom=new JSDOM('<body><div id="toolbar"><button title="Italic">Title</button></div></body>');
  const doc=dom.window.document,control=attachUiLanguage({document:doc,toolbar:doc.querySelector('#toolbar')});
  doc.querySelector('button').firstChild.nodeValue='Appendix';doc.querySelector('button').title='Custom command';
  await new Promise(resolve=>dom.window.setTimeout(resolve,0));control.setLocale('en-US');
  assert.equal(doc.querySelector('button').textContent,'Appendix');assert.equal(doc.querySelector('button').title,'Custom command');
  control.destroy();dom.window.close();
});
