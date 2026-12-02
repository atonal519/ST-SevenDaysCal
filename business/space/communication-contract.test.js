import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSpaceChatSystemPrompt, buildSpaceHelpText } from './prompts.js';

test('关系讨论同样区分正式规划与已经发生的正文事实', () => {
    const prompt = buildSpaceChatSystemPrompt({ userName: '我', charName: 'TA', intent: { action: 'semantic-route' } });
    assert.match(prompt, /关系分析也要区分已发生证据、约定和未来规划/);
    assert.match(prompt, /编号用于定位方案，保存、应用和追踪阶段记录构画中的管理状态/);
    assert.match(prompt, /以正文、出处明确的记忆或用户明确确认的剧情为依据/);
    assert.match(prompt, /世界书、角色卡和用户明确给定的设定可用于确认其中明确写出的规则、背景与动机/);
    assert.match(prompt, /先前的回复、与用户的头脑风暴和历史卡片候选仍属于讨论材料/);
});

test('间保留混合记录的来源与日期、兑现、收藏正文的区别', () => {
    const prompt = buildSpaceChatSystemPrompt({
        storyDate: '十月十一日', ledgerList: '承诺还信，今日到期', almanacText: '十月十一日庆典',
        qqjMaterial: '第 12 楼曾约定还信', materialText: '已有的收藏索引或冷知识',
    });
    assert.match(prompt, /【当前故事日期参考】/);
    assert.match(prompt, /刻度记录[^\n]*履约/);
    assert.match(prompt, /日历记载[^\n]*行动是否发生仍看剧情/);
    assert.match(prompt, /千千结[^\n]*出处|按原资料的出处和语气/);
    assert.match(prompt, /坐标索引和便签[^\n]*楼层原文/);
    assert.match(prompt, /冷知识[^\n]*补充设想/);
});

test('刻度能力说明不提供实际不存在的手工新增或粘贴录入入口', () => {
    const help = buildSpaceHelpText({});
    assert.match(help, /新增只通过「标注」从剧情捞取/);
    assert.match(help, /没有直接手工新建或粘贴文字新增的入口/);
    assert.match(help, /编辑只修改已有条目/);
});
