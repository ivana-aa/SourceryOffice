const test = require('node:test'), assert = require('node:assert/strict');
const { needsCjkPartialWrap } = require('../scripts/superdoc-cjk-wrap.cjs');

test('a continuous Chinese run can consume the rest of a partially filled line', () => {
  assert.equal(needsCjkPartialWrap('使用相同文本仍可能给出不同关键词，至少说明两个原因。', { width: 148, maxWidth: 516 }, 388, false), true);
  assert.equal(needsCjkPartialWrap('中文１２３。', { width: 75, maxWidth: 100 }, 60, false), true);
});

test('CJK wrapping preserves native word and tab grouping when no CJK partial break is needed', () => {
  for (const [text, line, width, activeTab] of [
    ['ordinaryLatinWord', { width: 148, maxWidth: 516 }, 388, false],
    ['123456', { width: 148, maxWidth: 516 }, 388, false],
    ['中文', { width: 148, maxWidth: 516 }, 100, false],
    ['中文', { width: 0, maxWidth: 516 }, 600, false],
    ['中文', null, 600, false],
    ['中文', { width: 148, maxWidth: 516 }, 388, true],
    
  ]) assert.equal(needsCjkPartialWrap(text, line, width, activeTab), false);
});

test('mixed Chinese and Latin runs wrap without splitting Latin words',()=>{const {safeCjkCut}=require('../scripts/superdoc-cjk-wrap.cjs');assert.equal(needsCjkPartialWrap('中文BiLSTM模型',{width:148,maxWidth:516},388,false),true);assert.equal(safeCjkCut('中文BiLSTM模型',5),2);assert.equal(safeCjkCut('中文BiLSTM模型',8),8);});
