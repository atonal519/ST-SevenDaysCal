import test from 'node:test';
import assert from 'node:assert/strict';
import { bindInputKeys, isComposingKey } from '../modal.js';

test('输入法选词不提交，编辑按键留在弹窗，正常 Esc 可以退出', () => {
    assert.equal(isComposingKey({ key: 'Enter', originalEvent: { isComposing: true } }), true);
    assert.equal(isComposingKey({ key: 'Enter', keyCode: 229 }), true);
    assert.equal(isComposingKey({ key: 'Enter' }), false);
    let keydown, count = 0;
    bindInputKeys({ addEventListener(_, fn) { keydown = fn; } });
    const input = { target: { tagName: 'INPUT' }, stopPropagation() { count++; } };
    keydown({ ...input, key: 'ArrowRight' });
    keydown({ ...input, key: 'Escape', isComposing: true });
    keydown({ ...input, key: 'Escape' });
    keydown({ ...input, target: { tagName: 'SELECT' }, key: 'ArrowLeft' });
    assert.equal(count, 3);
});
