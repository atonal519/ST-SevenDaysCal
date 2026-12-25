import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const host = globalThis.memoryFixture = { handlers: {} };
const fixture = 'data:text/javascript,' + encodeURIComponent(`
    export const getContext = () => globalThis.memoryFixture.ctx;
    export const eventSource = { on: (key, fn) => globalThis.memoryFixture.handlers[key] = fn };
    export const event_types = new Proxy({}, { get: (_, key) => key });
`);
const hook = registerHooks({ resolve(name, ctx, next) {
    if (/\/(extensions|script)\.js$/.test(name)) return { url: fixture, shortCircuit: true };
    return next(name, ctx);
} });
const memory = await import('../memory.js');
hook.deregister();
const reply = '事件：角色在门口谈话。\n人物：甲。';
const ai = i => ({ mes: String(i) + '故事内容'.repeat(20) });
function setup(callApi, chat = [ai(1), ai(2), ai(3)], options = {}) {
    host.ctx = { chatId: 'test', chatMetadata: {}, chat, saveMetadata() {} };
    const getSettings = () => ({ memoryEnabled: true, memoryL0Group: 2, memoryL1Group: 5, memorySkipShort: 0, ...options });
    memory.initMemory({ getSettings, callApi });
    return host.ctx;
}

test('删除前方玩家楼后，重排过的摘要仍有效', async () => {
    let calls = 0;
    const ctx = setup(async () => { calls++; return reply; }, [{ is_user: true, mes: '玩家' }, ai(1), ai(2), ai(3)]);
    await memory.fillMissing();
    ctx.chat.shift();
    host.handlers.MESSAGE_DELETED(0);
    assert.equal(memory.getHealthReport().withL0, 1);
    await memory.fillMissing();
    assert.equal(calls, 1);
});

test('手动任务互斥且用户明确中止后迟到的模拟结果不会写入', async () => {
    let release;
    const ctx = setup(() => new Promise(resolve => { release = resolve; }));
    const first = memory.fillMissing();
    assert.equal(memory.isMemoryBusy(), true);
    assert.equal((await memory.rebuildAll()).busy, true);
    memory.abortRebuild();
    release(reply);
    assert.equal((await first).aborted, true);
    assert.deepEqual(ctx.chatMetadata['sp-memory'].L0, {});
    assert.equal(memory.isMemoryBusy(), false);
});

test('自动记忆连续失败三次后，已排队工作不再发送', async () => {
    let calls = 0;
    const ctx = setup(async () => { calls++; throw new Error('offline'); }, []);
    ctx.chat = Array.from({ length: 11 }, (_, i) => ai(i));
    host.handlers.CHARACTER_MESSAGE_RENDERED();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 3);
    assert.ok(memory.getHealthReport().paused);
});

test('读取旧版摘要不会清空原文或启动重建', async () => {
    const ctx = setup(() => assert.fail());
    ctx.chatMetadata['sp-memory'] = { version: 2, L0: { '0-1': { text: '旧摘要' } }, L1: [] };
    assert.equal(memory.getHealthReport().legacyNeedsRebuild, true);
    assert.equal(ctx.chatMetadata['sp-memory'].L0['0-1'].text, '旧摘要');
});

test('手动补齐与重建按本组复查正文，读取次数随楼数线性增长', async () => {
    for (const run of [memory.fillMissing, memory.rebuildAll]) {
        let reads = 0, calls = 0;
        const chat = Array.from({ length: 81 }, (_, i) => ({ get mes() { reads++; return ai(i).mes; } }));
        setup(async () => { calls++; return '事件：在门口相遇。\n人物：甲。\n关系变化：两人相识。'; }, chat);
        reads = 0;
        const result = await run();
        assert.equal(result.aborted, false);
        assert.equal(calls, 40 + 8);
        assert.ok(reads < chat.length * 20, String(reads));
    }
});

test('生成期间手改原楼，旧摘要不写回', async () => {
    const ctx = setup(async () => { ctx.chat[1].mes = '编辑后的新内容'; return reply; });
    await assert.rejects(memory.fillMissing(), /补齐失败/);
    assert.deepEqual(ctx.chatMetadata['sp-memory'].L0, {});
});

test('补齐等待期间前组手改，不保存引用旧摘要的结果', async () => {
    let calls = 0;
    const ctx = setup(async () => {
        if (++calls === 2) {
            ctx.chat[0].mes = '修改的故事内容';
            host.handlers.MESSAGE_EDITED(0);
        }
        return reply;
    }, [0, 1, 2, 3, 4].map(ai));
    await assert.rejects(memory.fillMissing(), /补齐失败/);
    assert.deepEqual(ctx.chatMetadata['sp-memory'].L0, {});
});

test('章节等待期间更改每章分组数，过期分章不入档', async () => {
    const settings = { memoryL1Group: 2 };
    let calls = 0;
    const ctx = setup(async () => {
        if (++calls === 3) settings.memoryL1Group = 3;
        return reply;
    }, [0, 1, 2, 3, 4].map(ai), settings);
    await assert.rejects(memory.fillMissing(), /L1 补齐失败/);
    assert.deepEqual(ctx.chatMetadata['sp-memory'].L1, []);
});
