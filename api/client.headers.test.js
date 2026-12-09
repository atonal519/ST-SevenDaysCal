import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// 「附加参数」里的 headers 块作为 HTTP 请求头发送，不并入请求体。
// 部分端点要求自定义请求头（例如 opencode 要求 x-opencode-session），否则拒绝请求。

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
globalThis.promptTestSettings = { 'schedule-planner': { apiUrl: 'https://model.fixture/v1', apiKey: 'fixture', apiModel: 'fixture-model' } };
globalThis.promptTestContext = { name1: 'User', name2: 'Character', chatMetadata: {}, getRequestHeaders: () => ({}) };
const client = await import('./client.js');
const { parseAdditionalParams } = await import('../runtime/settings.js');

const requests = [];
globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'fixture reply' } }] }), { headers: { 'content-type': 'application/json' } });
};
client.bindApiClient({ enabled: () => true });

const HEADERS = { 'User-Agent': 'my-coding-agent/1.0', 'x-opencode-session': '11111111-2222-4333-8444-555555555555' };
const cfg = extra => ({ url: 'https://model.fixture/v1', key: 'fixture-key', model: 'fixture-model', spAdditionalParams: JSON.stringify(extra) });
const send = extra => client.postChatCompletion({ cfg: cfg(extra), messages: [{ role: 'user', content: 'task' }] });

test('只有 headers 时走自定义通道，并作为请求头发送', async () => {
    assert.equal(await send({ headers: HEADERS }), 'fixture reply');
    const sent = requests.at(-1);
    assert.equal(sent.chat_completion_source, 'custom');
    assert.equal(sent.custom_url, 'https://model.fixture/v1');
    assert.deepEqual(JSON.parse(sent.custom_include_headers), { Authorization: 'Bearer fixture-key', ...HEADERS });
    assert.deepEqual(JSON.parse(sent.custom_include_body), {});
    assert.equal('reverse_proxy' in sent, false);
    assert.equal('proxy_password' in sent, false);
});

test('headers 与模型参数并存时各走各的', async () => {
    await send({ headers: HEADERS, temperature: 0.2, max_tokens: 64 });
    const sent = requests.at(-1);
    assert.deepEqual(JSON.parse(sent.custom_include_headers), { Authorization: 'Bearer fixture-key', ...HEADERS });
    assert.deepEqual(JSON.parse(sent.custom_include_body), { temperature: 0.2, max_tokens: 64 });
});

test('Authorization 始终取本配置的 Key', async () => {
    await send({ headers: { ...HEADERS, Authorization: 'Bearer other' } });
    assert.deepEqual(JSON.parse(requests.at(-1).custom_include_headers), { Authorization: 'Bearer fixture-key', 'User-Agent': HEADERS['User-Agent'], 'x-opencode-session': HEADERS['x-opencode-session'] });
});

test('headers 不是「请求头名到字符串」的平铺对象时拒绝', () => {
    for (const extra of ['{"headers":"x-opencode-session: 1"}', '{"headers":{"x-opencode-session":11591}}', '{"headers":[1]}', '{"headers":null}']) {
        assert.throws(() => parseAdditionalParams(extra), /headers/, extra);
    }
});

test('headers 含非法请求头名或控制字符时拒绝', () => {
    for (const extra of ['{"headers":{"X Session":"1"}}', '{"headers":{"":"1"}}', '{"headers":{"X-Session":"a\\nb"}}']) {
        assert.throws(() => parseAdditionalParams(extra), /headers/, extra);
    }
});

test('除 headers 外的连接类保留键仍被拒绝', () => {
    for (const extra of ['{"custom_include_headers":{"x-opencode-session":"1"}}', '{"model":"other"}', '{"messages":[]}']) {
        assert.throws(() => parseAdditionalParams(extra), /附加参数不能覆盖/, extra);
    }
});
