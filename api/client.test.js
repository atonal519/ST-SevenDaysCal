import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const host = 'data:text/javascript,' + encodeURIComponent(`
export const extension_settings = globalThis.promptTestSettings;
export const getContext = () => globalThis.promptTestContext;
export const saveSettingsDebounced = () => {};
export const substituteParams = value => String(value);
`);
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/extensions.js') || specifier.endsWith('/script.js')) return { url: ${JSON.stringify(host)}, shortCircuit: true };
    return nextResolve(specifier, context);
}
`));
globalThis.promptTestSettings = { 'schedule-planner': { apiUrl: 'https://model.fixture/v1', apiKey: 'fixture', apiModel: 'fixture-model', customPrompt: 'LEGACY_WRITING_RULE' } };
globalThis.promptTestContext = { name1: 'User', name2: 'Character', chatMetadata: {}, getRequestHeaders: () => ({}) };
const client = await import('./client.js');
const apiSettings = await import('../runtime/settings.js');
const { updateSharedProcessingPrompt } = await import('../utils/shared-processing-prompt.js');
const { buildSpaceChatSystemPrompt } = await import('../business/space/prompts.js');
const settings = globalThis.promptTestSettings['schedule-planner'];
const requests = [];
let completion = 'fixture reply';
globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/backends/chat-completions/generate');
    const body = JSON.parse(options.body);
    requests.push(body);
    if (body.stream) return new Response('data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: completion } }] }), { headers: { 'content-type': 'application/json' } });
};
const cfg = { url: 'https://model.fixture/v1', key: 'fixture', model: 'fixture-model' };
client.bindApiClient({ enabled: () => true, buildMessages: (_ctx, prompt) => [{ role: 'system', content: 'TASK {{char}}' }, { role: 'user', content: prompt }] });

test('TT marks both internal generation modes quiet and routes failure to the transport error', async t => {
    const previousFetch = globalThis.fetch;
    t.after(() => { delete globalThis.__TAURITAVERN__; globalThis.fetch = previousFetch; });
    const messages = [{ role: 'user', content: 'task' }];
    await client.postChatCompletion({ cfg, messages });
    assert.equal(Object.hasOwn(requests.at(-1), 'type'), false);

    globalThis.__TAURITAVERN__ = { abiVersion: 1 };
    const seen = [];
    globalThis.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        seen.push([body.type, body.stream]);
        if (body.type !== 'quiet') return new Response(JSON.stringify({ choices: [{ message: { content: 'host error shown as completion' } }] }));
        return new Response('unavailable', { status: 502 });
    };
    for (const stream of [false, true]) {
        await assert.rejects(client.postChatCompletion({ cfg: { ...cfg, stream, excludeParams: ['type'] }, messages }), error => error.status === 502);
    }
    assert.deepEqual(seen, [...Array(3).fill(['quiet', false]), ...Array(3).fill(['quiet', true])]);
});

test('first text dispatch inherits the QQJ effective prompt once and ignores former GouHua local fields', async () => {
    delete settings.processingPrompt;
    settings.jailbreakPrompt = 'LEGACY_LOCAL_RULE';
    globalThis.promptTestSettings.qianqianjie = { processingPrompt: '  INHERITED_RULE\n' };
    await client.postChatCompletion({ cfg, messages: [{ role: 'user', content: 'task' }] });
    assert.equal(settings.processingPrompt, '  INHERITED_RULE\n');
    assert.equal(requests.at(-1).messages[0].content, '  INHERITED_RULE\n\n\n' + client.RESPONSE_STYLE_GUIDE);
    globalThis.promptTestSettings.qianqianjie.processingPrompt = 'LATER_QQJ_LEGACY_RULE';
    await client.postChatCompletion({ cfg, messages: [{ role: 'user', content: 'task' }] });
    assert.equal(requests.at(-1).messages[0].content, '  INHERITED_RULE\n\n\n' + client.RESPONSE_STYLE_GUIDE);
    assert.ok(!JSON.stringify(requests.at(-1)).includes('LEGACY_LOCAL_RULE'));
    assert.ok(!JSON.stringify(requests.at(-1)).includes('LEGACY_WRITING_RULE'));
    assert.equal(settings.customPrompt, 'LEGACY_WRITING_RULE');
    delete settings.processingPrompt;
    delete globalThis.promptTestSettings.qianqianjie;
    await client.postChatCompletion({ cfg, messages: [{ role: 'user', content: 'task' }] });
    assert.equal(settings.processingPrompt, client.BASE_PROCESSING_PROMPT);
    assert.deepEqual(requests.at(-1).messages, [{ role: 'system', content: client.BASE_PROCESSING_PROMPT + '\n\n' + client.RESPONSE_STYLE_GUIDE }, { role: 'user', content: 'task' }]);
});

test('empty or whitespace shared prompt uses the common default without restoring either legacy custom prompt', async () => {
    globalThis.promptTestSettings.qianqianjie = { processingPrompt: 'OLD_QQJ_RULE' };
    settings.jailbreakPrompt = 'OLD_LOCAL_RULE';
    for (const value of ['', ' \n ']) {
        apiSettings.setProcessingPrompt(value);
        apiSettings.getSettings();
        assert.equal(settings.processingPrompt, value);
        await client.postChatCompletion({ cfg, messages: [{ role: 'user', content: 'task' }] });
        assert.deepEqual(requests.at(-1).messages, [{ role: 'system', content: client.BASE_PROCESSING_PROMPT + '\n\n' + client.RESPONSE_STYLE_GUIDE }, { role: 'user', content: 'task' }]);
        await client.postChatCompletion({ cfg, messages: [{ role: 'system', content: 'BUSINESS_RULE' }, { role: 'user', content: 'task' }] });
        assert.deepEqual(requests.at(-1).messages, [{ role: 'system', content: client.BASE_PROCESSING_PROMPT + '\n\n' + client.RESPONSE_STYLE_GUIDE + '\n\nBUSINESS_RULE' }, { role: 'user', content: 'task' }]);
        assert.equal(settings.processingPrompt, value);
    }
});

test('direct, custom, memory and theater requests prepend shared and local expression rules once', async () => {
    apiSettings.setProcessingPrompt('SHARED_RULE {{user}} / {{char}}');
    const messages = [{ role: 'system', content: 'TASK {{char}}' }, { role: 'user', content: 'ask {{user}}' }];
    const callers = [
        () => client.postChatCompletion({ cfg, messages, userName: 'User', charName: 'Character' }),
        () => client.callCustomApi(globalThis.promptTestContext, 'ask {{user}}', cfg, 'User', 'Character'),
        () => client.callMemoryApi(messages),
        () => client.callTheaterApi(messages),
    ];
    for (const call of callers) {
        const before = requests.length;
        assert.equal(await call(), 'fixture reply');
        assert.equal(requests.length, before + 1);
        const sent = requests.at(-1).messages;
        assert.equal(sent.length, 2);
        assert.equal(sent[0].content, 'SHARED_RULE User / Character\n\n' + client.RESPONSE_STYLE_GUIDE + '\n\nTASK Character');
        assert.equal(sent[1].content, 'ask User');
        assert.equal((JSON.stringify(sent).match(/【表达规则】/g) || []).length, 1);
        assert.equal(settings.processingPrompt, 'SHARED_RULE {{user}} / {{char}}');
        assert.ok(!JSON.stringify(sent).includes('LEGACY_WRITING_RULE'));
        assert.ok(!JSON.stringify(sent).includes('sanctuary_override_directive'));
    }
    assert.equal(messages[0].content, 'TASK {{char}}');
    const parts = [{ type: 'text', text: 'unchanged {{user}}' }];
    await client.postChatCompletion({ cfg, messages: [{ role: 'system', content: 'FIRST' }, { role: 'system', content: 'SECOND' }, { role: 'user', content: parts }] });
    const sent = requests.at(-1).messages;
    assert.equal(sent[0].content, 'SHARED_RULE User / Character\n\n' + client.RESPONSE_STYLE_GUIDE + '\n\nFIRST');
    assert.equal(sent[1].content, 'SECOND');
    assert.deepEqual(sent[2].content, parts);
});

test('local expression rules cover advisor and character styles once without changing their source messages', async () => {
    apiSettings.setProcessingPrompt('STYLE_CUSTOM_RULE');
    for (const persona of [{}, { personaOverride: '简洁回答' }, { useCharacterPersona: true }]) {
        const system = buildSpaceChatSystemPrompt({ userName: 'User', charName: 'Character', ...persona });
        const messages = [{ role: 'system', content: system }, { role: 'user', content: '讨论已有剧情' }];
        const original = structuredClone(messages), start = requests.length;
        await client.postChatCompletion({ cfg, messages });
        const sent = requests.at(-1).messages;
        assert.equal(requests.length, start + 1);
        assert.equal(sent[0].content, 'STYLE_CUSTOM_RULE\n\n' + client.RESPONSE_STYLE_GUIDE + '\n\n' + system);
        assert.equal((JSON.stringify(sent).match(/【表达规则】/g) || []).length, 1);
        assert.deepEqual(messages, original);
        assert.equal(settings.processingPrompt, 'STYLE_CUSTOM_RULE');
    }
});

test('the first string system gets the prefix while multimodal and later systems stay intact', async () => {
    apiSettings.setProcessingPrompt('MULTIMODAL_RULE');
    const parts = [{ type: 'text', text: '原文 {{user}}' }, { type: 'image_url', image_url: { url: 'fixture.png' } }];
    for (const stringSystems of [[], [{ role: 'system', content: 'FIRST_STRING' }, { role: 'system', content: 'LATER_STRING' }]]) {
        const messages = [{ role: 'system', content: parts }, ...stringSystems, { role: 'user', content: parts }];
        const original = structuredClone(messages), start = requests.length;
        await client.postChatCompletion({ cfg, messages });
        const sent = requests.at(-1).messages, prefix = 'MULTIMODAL_RULE\n\n' + client.RESPONSE_STYLE_GUIDE;
        const expected = stringSystems.length
            ? [{ role: 'system', content: parts }, { role: 'system', content: prefix + '\n\nFIRST_STRING' }, { role: 'system', content: 'LATER_STRING' }, { role: 'user', content: parts }]
            : [{ role: 'system', content: prefix }, ...original];
        assert.equal(requests.length, start + 1);
        assert.deepEqual(sent, expected);
        assert.equal((JSON.stringify(sent).match(/【表达规则】/g) || []).length, 1);
        assert.deepEqual(messages, original);
    }
});

test('an explicitly requested avatar reaches the model without retaining image bytes in diagnostics', async t => {
    const { registerChatStorageContext, getChatDiagnostics } = await import('../runtime/chat-storage.js');
    const chat = { chatId: 'avatar-fixture', chat: [{ mes: 'fixture source' }], chatMetadata: { 'sp-store': { version: 1, data: {} } } };
    registerChatStorageContext(() => chat);
    t.after(() => { registerChatStorageContext(() => null); client.bindApiClient({ setLastDebugPayload() {} }); });
    let displayed;
    client.bindApiClient({ setLastDebugPayload: value => { displayed = value; } });
    const avatar = { type: 'image_url', image_url: { url: 'data:image/png;base64,ZmFrZQ==' } };
    const messages = [{ role: 'user', content: [{ type: 'text', text: '看看头像' }, avatar] }];
    await client.postChatCompletion({ cfg, messages, diagnosticModule: 'space', redactDiagnosticImages: true });
    assert.deepEqual(requests.at(-1).messages.at(-1).content, messages[0].content);
    assert.match(JSON.stringify(displayed), /头像图像未写入诊断/);
    assert.match(JSON.stringify(getChatDiagnostics()[0].attempts.space.messages), /头像图像未写入诊断/);
    assert.doesNotMatch(JSON.stringify([displayed, chat.chatMetadata]), /ZmFrZQ/);
});

test('JSON tasks retain machine instructions, quoted expressions and the exact returned structure', async () => {
    apiSettings.setProcessingPrompt('JSON_RULE');
    const messages = [{ role: 'system', content: '只返回JSON，缺失值固定为未知。' }, { role: 'user', content: '原文引用：没有证据表明其已离开，不代表他仍在场。' }];
    const original = structuredClone(messages), start = requests.length;
    const json = '{"items":[],"missing":"未知","quote":"没有证据表明其已离开，不代表他仍在场"}';
    completion = json;
    try {
        assert.equal(await client.postChatCompletion({ cfg, messages }), json);
        assert.equal(requests.length, start + 1);
        assert.deepEqual(requests.at(-1).messages, [{ role: 'system', content: 'JSON_RULE\n\n' + client.RESPONSE_STYLE_GUIDE + '\n\n' + messages[0].content }, messages[1]]);
        assert.deepEqual(messages, original);
    } finally { completion = 'fixture reply'; }
});

test('a requester assembling messages uses the shared setting in effect at its actual dispatch', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    client.bindApiClient({ buildMessages: async () => { await gate; return [{ role: 'user', content: 'task' }]; } });
    apiSettings.setProcessingPrompt('EARLIER_RULE');
    const pending = client.callCustomApi(globalThis.promptTestContext, 'task', cfg, 'User', 'Character');
    updateSharedProcessingPrompt(globalThis.promptTestSettings, 'LATEST_RULE');
    release();
    await pending;
    assert.equal(requests.at(-1).messages[0].content, 'LATEST_RULE\n\n' + client.RESPONSE_STYLE_GUIDE);
    assert.equal(settings.processingPrompt, 'LATEST_RULE');
});

const { createTheaterGeneration } = await import('../business/theater/generation.js');
const { buildWriteMessages, buildBeautifyMessages } = await import('../business/theater/prompts.js');
const { createApiEditorActions } = await import('../runtime/api-editor.js');
const presetEditor = createApiEditorActions({
    getSettings: () => settings, saveSettings: async () => {}, validateAdditional: apiSettings.parseAdditionalParams,
});
const theaterMessages = [{ role: 'user', content: '独立短篇' }];
function resetRoutes() {
    Object.assign(settings, { apiUrl: 'https://content.fixture/v1', apiKey: 'content-key', apiModel: 'content-model', apiAdditionalParams: '', apiExcludeParams: [], apiTimeoutSec: 180, apiStream: false, apiPresets: [], apiPresetActiveId: '', theaterPresetId: '', utilityPresetId: '' });
}

test('a shared preset replacement reaches the next content, mechanical and theater requests', async () => {
    resetRoutes();
    const id = await presetEditor.create('共享', {
        url: 'https://first.fixture/v1', key: 'first-key', model: 'first-model',
        spAdditionalParams: '{"temperature":0.25}',
    });
    await presetEditor.select('content', id);
    await presetEditor.select('utility', id);
    await client.callCustomApi(globalThis.promptTestContext, 'task', apiSettings.loadCfg());
    assert.equal(requests.at(-1).model, 'first-model');

    // 千千结保存时替换共享记录，保留构画专属参数。
    settings.apiPresets = [{
        ...settings.apiPresets[0], url: 'https://second.fixture/v1', key: 'second-key', model: 'second-model',
        qqjTemperature: 0, qqjAdditionalParams: '{"temperature":0.9}',
    }];
    const start = requests.length;
    await client.callCustomApi(globalThis.promptTestContext, 'task', apiSettings.loadCfg());
    await client.callMemoryApi(theaterMessages);
    await client.callTheaterApi(theaterMessages);
    const sent = requests.slice(start);
    assert.deepEqual(sent.map(r => r.model), ['second-model', 'second-model', 'second-model']);
    for (const request of sent) {
        assert.equal(request.custom_url, 'https://second.fixture/v1');
        assert.equal(JSON.parse(request.custom_include_headers).Authorization, 'Bearer second-key');
        assert.equal(JSON.parse(request.custom_include_body).temperature, 0.25);
    }
    await presetEditor.select('content', '');
    assert.equal(apiSettings.loadCfg().model, 'content-model');
    assert.equal(apiSettings.loadTheaterCfg().model, 'content-model');
    assert.equal(apiSettings.loadUtilityCfg().model, 'second-model');
});

test('theater defaults to the saved content route and leaves the utility route independent', async () => {
    resetRoutes();
    const id = await presetEditor.create('机械', { url: 'https://utility.fixture/v1', key: 'utility-key', model: 'utility-model' });
    settings.utilityPresetId = id;
    await client.callTheaterApi(theaterMessages);
    assert.equal(requests.at(-1).reverse_proxy, 'https://content.fixture/v1');
    assert.equal(requests.at(-1).model, 'content-model');
    await client.callMemoryApi(theaterMessages);
    assert.equal(requests.at(-1).reverse_proxy, 'https://utility.fixture/v1');
    assert.equal(requests.at(-1).model, 'utility-model');
});

test('theater selected preset reaches final transport with its additional, excluded, streaming and timeout parameters', async t => {
    resetRoutes();
    let debug;
    client.bindApiClient({ setLastDebugPayload: value => { debug = value; } });
    const preset = { url: 'https://theater.fixture/v1', key: 'theater-key', model: 'theater-model', spAdditionalParams: '{"temperature":0,"max_tokens":987,"top_p":0.8}', excludeParams: ['frequency_penalty', 'top_p'], timeoutSec: 27, stream: true };
    settings.theaterPresetId = await presetEditor.create('小剧场', preset);
    const timeouts = [];
    const originalTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => { timeouts.push(ms); return originalTimeout(fn, ms, ...args); });
    assert.equal(await client.callTheaterApi(theaterMessages), 'fixture reply');
    const sent = requests.at(-1);
    assert.equal(sent.chat_completion_source, 'custom');
    assert.equal(sent.custom_url, 'https://theater.fixture/v1');
    assert.deepEqual(JSON.parse(sent.custom_include_headers), { Authorization: 'Bearer theater-key' });
    assert.equal(sent.model, 'theater-model');
    assert.deepEqual(JSON.parse(sent.custom_include_body), { temperature: 0, max_tokens: 987 });
    assert.equal(debug.outputLimit, 987);
    assert.equal(debug.outputLimitOmitted, false);
    assert.equal(sent.stream, true);
    assert.equal('frequency_penalty' in sent, false);
    assert.ok(timeouts.includes(27000));
    assert.equal(settings.apiModel, 'content-model');
});

test('theater reads saved preset changes on the next dispatch and follows content after deletion or invalid selection', async () => {
    resetRoutes();
    const id = await presetEditor.create('小剧场', { url: 'https://first.fixture/v1', key: 'first-key', model: 'first-model' });
    settings.theaterPresetId = id;
    await client.callTheaterApi(theaterMessages);
    assert.equal(requests.at(-1).model, 'first-model');
    await presetEditor.save({ kind: 'preset', presetId: id }, { url: 'https://second.fixture/v1', key: 'second-key', model: 'second-model' }, '改名后');
    await client.callTheaterApi(theaterMessages);
    assert.equal(requests.at(-1).reverse_proxy, 'https://second.fixture/v1');
    assert.equal(requests.at(-1).model, 'second-model');
    await presetEditor.remove(id);
    assert.equal(settings.theaterPresetId, '');
    await client.callTheaterApi(theaterMessages);
    assert.equal(requests.at(-1).model, 'content-model');
    settings.apiPresets.push({ id: 'incomplete', name: '缺密钥', url: 'https://invalid.fixture/v1', key: '', model: 'invalid-model' });
    for (const invalid of ['missing', 'incomplete']) {
        settings.theaterPresetId = invalid;
        await client.callTheaterApi(theaterMessages);
        assert.equal(requests.at(-1).model, 'content-model');
    }
});

test('valid theater preset works without a content API connection', async () => {
    resetRoutes();
    settings.apiUrl = ''; settings.apiKey = '';
    settings.theaterPresetId = await presetEditor.create('独立', { url: 'https://independent.fixture/v1', key: 'independent-key', model: 'independent-model' });
    assert.equal(await client.callTheaterApi(theaterMessages), 'fixture reply');
    assert.equal(requests.at(-1).reverse_proxy, 'https://independent.fixture/v1');
    assert.equal(requests.at(-1).model, 'independent-model');
});

test('theater generation and regeneration read the current route separately for writing and beautifying', async () => {
    resetRoutes();
    const id = await presetEditor.create('写作', { url: 'https://write.fixture/v1', key: 'write-key', model: 'write-model' });
    settings.theaterPresetId = id;
    const generate = createTheaterGeneration({ write: client.callTheaterApi, beautify: client.callTheaterApi, buildWriteMessages, buildBeautifyMessages, sanitize: value => value, plainTextFallback: value => value });
    for (const input of ['初次要求', '沿用要求重新生成']) {
        completion = '离线正文';
        await presetEditor.save({ kind: 'preset', presetId: id }, { url: 'https://write.fixture/v1', key: 'write-key', model: 'write-model' }, '写作');
        const start = requests.length;
        const result = await generate(input, { userName: '用户', charName: '角色', onStage(stage) {
            if (stage === '渲染') {
                completion = '<div class="sp-theater-prose"><p>离线正文</p></div>';
                Object.assign(settings.apiPresets.find(preset => preset.id === id), {
                    name: '美化', url: 'https://beautify.fixture/v1', key: 'beautify-key', model: 'beautify-model',
                });
            }
        } });
        assert.equal(requests.length, start + 2);
        assert.equal(requests[start].model, 'write-model');
        assert.equal(requests[start + 1].model, 'beautify-model');
        assert.equal(result.request, input);
        assert.equal(result.html, '<div class="sp-theater-prose"><p>离线正文</p></div>');
    }
    completion = 'fixture reply';
});

test('reasoning default request avoids unsupported automatic sampling fields with one dispatch', async t => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        if (['temperature', 'presence_penalty', 'frequency_penalty'].some(key => Object.hasOwn(body, key))) return Response.json({ error: { message: 'Unsupported parameter for reasoning model' } }, { status: 400 });
        return Response.json({ choices: [{ message: { content: 'ok' } }] });
    });
    assert.equal(await client.postChatCompletion({ cfg: { ...cfg, model: 'gpt-6-luna' }, messages: [{ role: 'user', content: 'offline task' }], temperature: 1 }), 'ok');
    assert.equal(calls, 1);
});

test('known reasoning families omit automatic sampling without adding output limits across JSON and SSE', async t => {
    for (const model of ['gpt-5', 'gpt-5.2-mini', 'gpt-6-luna', 'openai/gpt-6-luna', 'o1-preview', 'o3-mini', 'openai/o4-mini', 'gpt-4o-mini', 'private-model', 'gpt-50', 'o10']) {
        for (const stream of [false, true]) await t.test(`${model}/${stream}`, async () => {
            const start = requests.length;
            await client.postChatCompletion({ cfg: { ...cfg, model, stream }, messages: theaterMessages, temperature: 1 });
            assert.equal(requests.length, start + 1);
            const body = requests.at(-1), known = !['gpt-4o-mini', 'private-model', 'gpt-50', 'o10'].includes(model);
            for (const field of ['max_tokens', 'max_completion_tokens']) assert.equal(Object.hasOwn(body, field), false);
            for (const field of ['temperature', 'presence_penalty', 'frequency_penalty']) assert.equal(Object.hasOwn(body, field), !known);
            if (!known) assert.deepEqual([body.temperature, body.presence_penalty, body.frequency_penalty], [1, 0, 0]);
            assert.equal(body.stream, stream);
        });
    }
});

test('excluded advanced parameters stay excluded and explicit reasoning values reach the custom upstream', async t => {
    const cases = [
        { name: 'legacy only', additional: { max_tokens: 987 }, expected: { max_tokens: 987 } },
        { name: 'completion zero', additional: { max_completion_tokens: 0 }, expected: { max_completion_tokens: 0 } },
        { name: 'legacy null', additional: { max_tokens: null }, expected: { max_tokens: null } },
        { name: 'both prefer completion', additional: { max_tokens: 987, max_completion_tokens: 654 }, expected: { max_completion_tokens: 654 } },
        { name: 'exclude completion first', additional: { max_tokens: 987, max_completion_tokens: 654 }, excluded: ['max_completion_tokens'], expected: { max_tokens: 987 } },
        { name: 'exclude both', additional: { max_tokens: 987, max_completion_tokens: 654 }, excluded: ['max_tokens', 'max_completion_tokens'], expected: {} },
        { name: 'reasoning none', additional: { reasoning_effort: 'none' }, expected: { temperature: 1 } },
        { name: 'excluded none', additional: { reasoning_effort: 'none' }, excluded: ['reasoning_effort'], expected: {} },
        { name: 'explicit temperature zero', additional: { temperature: 0 }, expected: { temperature: 0 } },
        { name: 'explicit temperature null', additional: { temperature: null }, expected: { temperature: null } },
        { name: 'explicit penalties', additional: { presence_penalty: 0.4, frequency_penalty: null }, expected: { presence_penalty: 0.4, frequency_penalty: null } },
        { name: 'explicit zero penalties with none', additional: { reasoning_effort: 'none', presence_penalty: 0, frequency_penalty: 0 }, expected: { temperature: 1, presence_penalty: 0, frequency_penalty: 0 } },
        { name: 'excluded sampling fields', additional: { reasoning_effort: 'none', temperature: 0, presence_penalty: 0.4, frequency_penalty: 0.5 }, excluded: ['temperature', 'presence_penalty', 'frequency_penalty'], expected: {} },
    ];
    const fields = ['max_tokens', 'max_completion_tokens', 'temperature', 'presence_penalty', 'frequency_penalty'];
    for (const row of cases) for (const stream of [false, true]) await t.test(`${row.name}/${stream}`, async () => {
        const start = requests.length;
        await client.postChatCompletion({ cfg: { ...cfg, model: 'gpt-6-luna', stream, spAdditionalParams: JSON.stringify(row.additional), excludeParams: row.excluded ?? [] }, messages: theaterMessages, temperature: 1 });
        const body = requests.at(-1), additional = JSON.parse(body.custom_include_body ?? '{}'), upstream = { ...body, ...additional };
        assert.equal(requests.length, start + 1);
        assert.deepEqual(Object.fromEntries(fields.filter(key => Object.hasOwn(upstream, key)).map(key => [key, upstream[key]])), row.expected);
        for (const key of row.excluded ?? []) { assert.equal(Object.hasOwn(body, key), false); assert.equal(Object.hasOwn(additional, key), false); }
        if (Object.keys(additional).length) assert.equal(body.chat_completion_source, 'custom');
    });
});

test('content utility and theater use their current models through the same reasoning compatibility', async () => {
    resetRoutes(); settings.apiModel = 'gpt-6-luna'; settings.apiAdditionalParams = '';
    settings.utilityPresetId = await presetEditor.create('机械', { ...cfg, model: 'openai/gpt-5.2', stream: true });
    settings.theaterPresetId = await presetEditor.create('剧场', { ...cfg, model: 'o3-mini', spAdditionalParams: '{"temperature":0}' });
    const start = requests.length;
    await client.callCustomApi(globalThis.promptTestContext, 'offline task', apiSettings.loadCfg());
    await client.callMemoryApi(theaterMessages);
    await client.callTheaterApi(theaterMessages);
    const sent = requests.slice(start);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent.map(body => body.model), ['gpt-6-luna', 'openai/gpt-5.2', 'o3-mini']);
    assert.equal(sent[1].stream, true);
    assert.equal(Object.hasOwn(sent[0], 'temperature'), false); assert.equal(Object.hasOwn(sent[1], 'temperature'), false);
    assert.equal(JSON.parse(sent[2].custom_include_body).temperature, 0);
});
