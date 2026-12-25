import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiEditorActions } from './api-editor.js';
function setup(settings={}){let saves=0,fail;const api=createApiEditorActions({getSettings:()=>settings,saveSettings:async()=>{saves++;await fail?.();},validateAdditional:value=>{if(value.trim())JSON.parse(value);},createId:()=>`new-${saves}`});return{settings,api,saves:()=>saves,fail:value=>{fail=value;}};}
const connection=(id='a')=>({id,name:id,url:`https://${id}.invalid`,key:`${id}-key`,model:`${id}-model`,excludeParams:['seed'],timeoutSec:90,stream:true,foreign:{keep:true},qqjTemperature:0});
test('global create stays unbound until selected, and selection leaves the main fields alone', async () => {
 const t = setup({ apiPresets: [], apiUrl: '', apiKey: '', apiModel: '', apiPresetActiveId: '', utilityPresetId: '', theaterPresetId: '' });
 await assert.rejects(t.api.create('新连接', { url: 'https://new.invalid', key: '', model: 'm' }), /Key|密钥/);
 assert.equal(t.saves(), 0);
 const id = await t.api.create('新连接', { url: 'https://new.invalid', key: 'new-key', model: 'm', timeoutSec: 180 });
 assert.equal(t.settings.apiPresetActiveId, '');
 assert.equal(t.api.capture('content').profile.url, '');
 assert.equal(setup(t.settings).api.capture('content').profile.url, '');
 assert.equal(t.settings.utilityPresetId, '');
 await t.api.select('content', id);
 assert.equal(t.settings.apiPresetActiveId, id);
 assert.equal(t.settings.apiUrl, '');
 assert.equal(t.settings.apiKey, '');
 assert.equal(t.api.capture('content').profile.key, 'new-key');
 assert.equal(setup(t.settings).api.capture('content').profile.url, 'https://new.invalid');
});

test('an open preset editor keeps its original target after a switch, and never recreates a deleted record', async () => {
 const t = setup({ apiPresets: [connection('a'), connection('b')], apiPresetActiveId: 'a', apiUrl: 'https://main.invalid', apiKey: 'main-key', apiModel: 'main-model' });
 const original = t.api.capture('content');
 assert.deepEqual(t.api.capture('utility'), original);
 assert.equal(original.profile.url, 'https://a.invalid');
 await t.api.select('content', 'b');
 await t.api.save(original.target, { url: 'https://edited-a.invalid', model: 'changed', key: '' }, '改名A');
 assert.equal(t.api.capture('content').profile.url, 'https://b.invalid');
 assert.equal(t.api.capture('content').profile.key, 'b-key');
 assert.equal(t.settings.apiPresetActiveId, 'b');
 assert.equal(t.settings.apiPresets[0].url, 'https://edited-a.invalid');
 assert.deepEqual(t.settings.apiPresets[0].foreign, { keep: true });
 t.settings.utilityPresetId = 'a';
 await t.api.save(t.api.capture('utility').target, { url: 'https://utility-a.invalid', key: '' }, '机械A');
 assert.equal(t.settings.apiPresetActiveId, 'b');
 assert.equal(t.settings.apiUrl, 'https://main.invalid');
 assert.equal(t.settings.utilityPresetId, 'a');
 t.settings.apiPresets = t.settings.apiPresets.filter(p => p.id !== 'a');
 await assert.rejects(t.api.save(original.target, { model: 'stale' }, '不复活'), /不存在/);
});

test('copy and deletion preserve drafts/foreign fields without rebinding and failure preserves concurrent changes',async()=>{
 const t=setup({apiPresets:[connection(),null,'opaque'],apiPresetActiveId:'a',apiUrl:'https://main.invalid',apiKey:'main-key',apiModel:'main-model',utilityPresetId:'a',theaterPresetId:'a'}),captured=t.api.capture('utility');
 const id=await t.api.create('副本',{...captured.profile,key:''},captured.target);assert.notEqual(id,'a');assert.equal(t.settings.apiPresetActiveId,'a');assert.deepEqual(t.settings.apiPresets.find(p=>p?.id===id).foreign,{keep:true});
 t.fail(()=>{const p=t.settings.apiPresets.find(p=>p?.id==='a');p.name='外部改名';t.settings.apiPresets.push({id:'other',from:'other-plugin'});t.settings.unrelated='late';throw Error('offline');});
 await assert.rejects(t.api.save(captured.target,{url:'https://draft.invalid'},'本轮名'),/offline/);assert.equal(t.settings.apiPresets[0].url,'https://a.invalid');assert.equal(t.settings.apiPresets[0].name,'外部改名');assert.ok(t.settings.apiPresets.includes(null));assert.ok(t.settings.apiPresets.includes('opaque'));assert.ok(t.settings.apiPresets.some(p=>p?.id==='other'));assert.equal(t.settings.unrelated,'late');
 t.fail(null);await t.api.remove('a');assert.equal(t.settings.apiPresetActiveId,'');assert.equal(t.settings.utilityPresetId,'');assert.equal(t.settings.theaterPresetId,'');assert.equal(t.settings.apiKey,'main-key');assert.equal(t.api.capture('content').profile.model,'main-model');assert.ok(t.settings.apiPresets.some(p=>p?.id===id));
});

test('missing presets fall back to an editable main configuration until the selection changes', async () => {
 const t = setup({ apiPresets: [], apiPresetActiveId: 'gone', apiUrl: 'https://own.invalid', apiKey: 'own-key', apiModel: 'own' });
 const captured = t.api.capture('content');
 await t.api.save(captured.target, { model: 'edited' }, '主配置');
 assert.equal(t.settings.apiModel, 'edited');
 assert.equal(t.settings.apiPresetActiveId, 'gone');
 t.settings.apiPresets.push(connection('b'));
 await t.api.select('content', 'b');
 await assert.rejects(t.api.save(captured.target, { model: 'stale' }, '主配置'), /已切换/);
 assert.equal(t.api.capture('content').profile.model, 'b-model');
 assert.equal(t.settings.apiModel, 'edited');
});

test('editing a shared preset from any role leaves main fields and other plugins’ options intact', async () => {
 const main = { apiUrl: 'https://main.invalid', apiKey: 'main-key', apiModel: 'main-model' };
 const t = setup({ apiPresets: [connection()], apiPresetActiveId: 'a', utilityPresetId: 'a', theaterPresetId: '', ...main });
 await t.api.save(t.api.capture('utility').target, { model: 'aux-model' }, 'A');
 const follow = t.api.capture('theater');
 assert.deepEqual(follow, t.api.capture('content'));
 assert.equal(follow.profile.model, 'aux-model');
 t.settings.apiPresets[0].name = '外部新名';
 await t.api.save(follow.target, { model: 'content-edited' });
 assert.equal(t.settings.apiPresets[0].name, '外部新名');
 assert.equal(t.api.capture('content').profile.model, 'content-edited');
 await t.api.save(follow.target, { model: 'renamed' }, '明确改名');
 assert.equal(t.settings.apiPresets[0].name, '明确改名');
 assert.equal(t.settings.apiPresets[0].qqjTemperature, 0);
 for (const [key, value] of Object.entries(main)) assert.equal(t.settings[key], value);
});

test('an incomplete content preset remains editable while incomplete auxiliary choices follow content', async () => {
 const broken = { ...connection(), key: '' };
 const t = setup({ apiPresets: [null, broken, connection('b')], apiPresetActiveId: 'b', apiKey: 'main-key', utilityPresetId: 'a', theaterPresetId: 'gone' });
 assert.equal(t.api.capture('utility').profile.key, 'b-key');
 assert.equal(t.api.capture('theater').profile.key, 'b-key');
 await t.api.select('content', 'a');
 const selected = t.api.capture('content');
 assert.equal(selected.profile.key, '');
 assert.equal(selected.target.presetId, 'a');
 await t.api.save(selected.target, { key: 'fixed' });
 assert.equal(t.api.capture('content').profile.key, 'fixed');
 assert.equal(t.settings.apiKey, 'main-key');
});
