import { builtinMonthTable, calendarIdentity } from './date.js';

// 历法正式校验标准；轴数据层与 snapshot/runtime 共用，避免快照口径漂移。
export function validateCalendarDescriptor(raw, { editing = false } = {}) {
    const displayStyle = raw?.displayStyle === 'classical' ? 'classical' : 'numeric';
    const era = String(raw?.era || '').trim();
    if (era.length > 24) return { error: '纪年名过长' };
    const title = String(raw?.title || '').trim();
    if (title.length > 24) return { error: '历法时间戳名称最多 24 个字' };
    const months = Array.isArray(raw?.months) ? raw.months : [];
    if (!months.length) return { error: '至少需要一个月份' };
    if (months.length > 60) return { error: '月份数量超限' };
    const out = [];
    for (let i = 0; i < months.length; i++) { const name = String(months[i]?.name || '').trim(); const days = Number(months[i]?.days); if (!name || name.length > 12 || !Number.isInteger(days) || days < 1 || days > 60) return { error: '月份定义无效' }; out.push({ name, days }); }
    if (out.reduce((sum, m) => sum + m.days, 0) > 2000) return { error: '全年总天数超限' };
    const epoch = {};
    for (const key of ['epochYear', 'epochOrdinal', 'epochWeekday']) if (Number.isInteger(raw?.[key])) epoch[key] = raw[key];
    if (raw?.absoluteCycle === true) epoch.absoluteCycle = true;
    const weekdayCycle = Number.isInteger(raw?.weekdayCycle) && raw.weekdayCycle > 0 ? raw.weekdayCycle : 7;
    const identity = calendarIdentity({ ...raw, months: out, weekdayCycle }, !editing);
    return { value: { ...identity, revision: Number.isInteger(raw?.revision) && raw.revision > 0 ? raw.revision : 1, weekdayCycle, era, title, displayStyle,
        months: builtinMonthTable(identity, out), ...epoch } };
}
