// 剧情日期按月表计算。
export const BUILTIN_MONTH_DAYS = Object.freeze([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

export function calendarDate(year, month, day) {
    const missingYear = year == null || typeof year === 'boolean' || (typeof year === 'string' && !year.trim());
    const numericYear = typeof year === 'number' || typeof year === 'string' ? Number(year) : NaN;
    return { year: missingYear ? null : numericYear, month: Number(month), day: Number(day) };
}

export function validateCalendarDescriptor(calendar) {
    if (isBuiltinCalendar(calendar)) return true;
    if (!Array.isArray(calendar?.months) || !calendar.months.length || calendar.months.length > 60) return false;
    if (!calendar.months.every(m => Number.isInteger(Number(m?.days)) && Number(m.days) > 0 && Number(m.days) <= 60)) return false;
    const total = calendar.months.reduce((n, m) => n + Number(m.days), 0);
    return total > 0 && total <= 2000 && (calendar.weekdayCycle == null || (Number.isInteger(Number(calendar.weekdayCycle)) && Number(calendar.weekdayCycle) > 0));
}

export function weekdayFor(date, calendar = null, reference = {}) {
    const ordinal = ordinalOf(date, calendar); if (ordinal == null) return null;
    const cycle = Number(calendar?.weekdayCycle || 7);
    const epochYear = calendar?.epochYear ?? reference.epochYear ?? date.year;
    const epochOrdinal = calendar?.epochOrdinal ?? reference.ordinal ?? 1;
    const epochWeekday = calendar?.epochWeekday ?? reference.weekday;
    if (!Number.isInteger(epochWeekday)) return null;
    const absoluteOrdinal = ordinal - epochOrdinal + (date.year == null ? 0 : date.year - epochYear) * yearLength(calendar);
    return ((epochWeekday + absoluteOrdinal) % cycle + cycle) % cycle;
}

export function isBuiltinCalendar(calendar, allowOldFebruary = true) {
    if (calendar == null) return true;
    const { kind, id, months } = calendar;
    if (kind === 'custom') return false;
    if (kind !== 'gregorian' && id !== 'default-gregorian') return !kind && !id && months == null;
    if (calendar.weekdayCycle != null && calendar.weekdayCycle !== 7 || calendar.absoluteCycle
        || [calendar.epochYear, calendar.epochOrdinal, calendar.epochWeekday].some(Number.isInteger)) return false;
    // 旧内置表保存过二月 29 天；改过月名或其他月长的旧表仍按自己的月份。
    return months == null || Array.isArray(months) && months.length === BUILTIN_MONTH_DAYS.length
        && months.every((month, i) => (Number(month?.days) === BUILTIN_MONTH_DAYS[i] || allowOldFebruary && i === 1 && Number(month?.days) === 29)
            && (month.name == null || month.name === `${i + 1}月`));
}

export function calendarIdentity(calendar, allowOldFebruary = true) {
    const kind = isBuiltinCalendar(calendar, allowOldFebruary) ? 'gregorian' : 'custom';
    const id = String(calendar?.id || '').trim();
    const fallback = kind === 'gregorian' ? 'default-gregorian' : 'custom-calendar';
    return { kind, id: id && (kind === 'gregorian' || id !== 'default-gregorian') ? id : fallback };
}

export function builtinMonthTable(calendar, months) {
    return isBuiltinCalendar({ ...calendar, months })
        ? months.map((month, i) => ({ ...month, days: BUILTIN_MONTH_DAYS[i] })) : months;
}

// 时间戳、锚点、点日程和楼层快照使用相同的故事年份范围。
export function normalizeStoryYear(value, calendar) {
    if (typeof value !== 'number' && typeof value !== 'string' || typeof value === 'string' && !value.trim()) return null;
    const year = Number(value);
    return Number.isInteger(year) && year >= 0 && year <= (isBuiltinCalendar(calendar) ? 9999 : 99999) ? year : null;
}

const monthLengths = calendar => isBuiltinCalendar(calendar) ? BUILTIN_MONTH_DAYS : (calendar?.months ?? []).map(month => Number(month.days));
export function daysInMonth(calendar, month) {
    return monthLengths(calendar)[month - 1] || 0;
}
export function yearLength(calendar) {
    return monthLengths(calendar).reduce((sum, days) => sum + days, 0);
}

export function validateCalendarDate(date, calendar = null) {
    if (!date || !Number.isInteger(date.month) || !Number.isInteger(date.day) || date.month < 1 || date.day < 1) return false;
    if (date.year != null && (!Number.isInteger(date.year) || normalizeStoryYear(date.year, calendar) == null)) return false;
    return date.day <= daysInMonth(calendar, date.month);
}

export function ordinalOf(date, calendar) {
    if (!validateCalendarDate(date, calendar)) return null;
    return monthLengths(calendar).slice(0, date.month - 1).reduce((n, days) => n + days, date.day);
}

export function dateFromOrdinal(ordinal, calendar, year = null) {
    if (year != null && normalizeStoryYear(year, calendar) == null) return null;
    if (!Number.isInteger(ordinal) || ordinal < 1) return null;
    let n = ordinal;
    for (const [i, days] of monthLengths(calendar).entries()) {
        if (n <= days) return calendarDate(year, i + 1, n);
        n -= days;
    }
    return null;
}

export function addCalendarDays(date, delta, calendar) {
    const start = ordinalOf(date, calendar); if (start == null || !Number.isInteger(delta)) return null;
    const total = yearLength(calendar);
    const turn = Math.floor((start - 1 + delta) / total);
    if (turn && (date.year == null || !isBuiltinCalendar(calendar) && !calendar?.absoluteCycle && !Number.isInteger(calendar?.epochYear))) return null;
    const ordinal = ((start - 1 + delta) % total + total) % total + 1;
    const year = date.year == null ? null : date.year + turn;
    return dateFromOrdinal(ordinal, calendar, year);
}

export function parseCalendarDate(text, calendar = null) {
    const m = /^(\d{4,5}|null)-(\d{1,2})-(\d{1,2})$/.exec(String(text || '').trim());
    if (!m || (m[1].length === 5 && isBuiltinCalendar(calendar))) return null;
    const date = calendarDate(m[1] === 'null' ? null : +m[1], +m[2], +m[3]);
    return validateCalendarDate(date, calendar) ? date : null;
}

export function formatCalendarDate(date) {
    if (!date || !Number.isInteger(date.month) || !Number.isInteger(date.day)) return null;
    const year = date.year == null ? 'null' : String(date.year).padStart(4, '0');
    return `${year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}
