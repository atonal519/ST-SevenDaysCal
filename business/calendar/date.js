// 纯 CalendarDate/CalendarEngine：自定义历法绝不经过 JS Date。
export const GREGORIAN_MONTH_DAYS = Object.freeze([31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

export function calendarDate(year, month, day) {
    const missingYear = year == null || typeof year === 'boolean' || (typeof year === 'string' && !year.trim());
    const numericYear = typeof year === 'number' || typeof year === 'string' ? Number(year) : NaN;
    return { year: missingYear ? null : numericYear, month: Number(month), day: Number(day) };
}

export function validateCalendarDescriptor(calendar) {
    if (isGregorian(calendar)) return true;
    if (!Array.isArray(calendar?.months) || !calendar.months.length || calendar.months.length > 60) return false;
    if (!calendar.months.every(m => Number.isInteger(Number(m?.days)) && Number(m.days) > 0 && Number(m.days) <= 60)) return false;
    const total = calendar.months.reduce((n, m) => n + Number(m.days), 0);
    return total > 0 && total <= 2000 && (calendar.weekdayCycle == null || (Number.isInteger(Number(calendar.weekdayCycle)) && Number(calendar.weekdayCycle) > 0));
}

export function weekdayFor(date, calendar = null, reference = { ordinal: 1, weekday: 1 }) {
    if (date?.year != null && normalizeStoryYear(date.year, calendar) == null) return null;
    if (isGregorian(calendar) && Number.isInteger(date?.year)) {
        const d = new Date(0); d.setUTCHours(0, 0, 0, 0); d.setUTCFullYear(date.year, date.month - 1, date.day);
        return d.getUTCDay();
    }
    if (!isGregorian(calendar) && Number.isInteger(date?.year) && !Number.isInteger(calendar?.epochYear) && !Number.isInteger(reference?.epochYear)) return null;
    const ordinal = ordinalOf(date, calendar); if (ordinal == null) return null;
    const cycle = Number(calendar?.weekdayCycle || 7);
    const yearLength = calendar.months.reduce((n, m) => n + Number(m.days), 0);
    if (date.year == null) return ((Number(reference.weekday || 0) + ordinal - Number(reference.ordinal || 1)) % cycle + cycle) % cycle;
    const epochYear = Number.isInteger(calendar?.epochYear) ? calendar.epochYear : reference.epochYear;
    const epochOrdinal = Number.isInteger(calendar?.epochOrdinal) ? calendar.epochOrdinal : Number(reference.ordinal || 1);
    const epochWeekday = Number.isInteger(calendar?.epochWeekday) ? calendar.epochWeekday : Number(reference.weekday || 0);
    const absoluteOrdinal = ordinal - epochOrdinal + (date.year - epochYear) * yearLength;
    return ((epochWeekday + absoluteOrdinal) % cycle + cycle) % cycle;
}

export function isGregorian(calendar) {
    if (calendar == null) return true;
    const { kind, id, months, weekdayCycle } = calendar;
    if (kind === 'custom') return false;
    if (kind !== 'gregorian' && id !== 'default-gregorian') return !kind && !id && months == null;
    if (weekdayCycle != null && weekdayCycle !== 7 || calendar.absoluteCycle === true
        || Number.isInteger(calendar.epochYear) || Number.isInteger(calendar.epochOrdinal) || Number.isInteger(calendar.epochWeekday)) return false;
    // 从默认表开始编辑时，旧版本会保留原 kind/id。月名、月长决定其实际规则。
    return months == null || Array.isArray(months) && months.length === GREGORIAN_MONTH_DAYS.length
        && months.every((month, i) => Number(month?.days) === GREGORIAN_MONTH_DAYS[i]
            && (month.name == null || month.name === `${i + 1}月`));
}

export function calendarIdentity(calendar) {
    const kind = isGregorian(calendar) ? 'gregorian' : 'custom';
    const id = String(calendar?.id || '').trim();
    const fallback = kind === 'gregorian' ? 'default-gregorian' : 'custom-calendar';
    return { kind, id: id && (kind === 'gregorian' || id !== 'default-gregorian') ? id : fallback };
}

// 时间戳、锚点、点日程和楼层快照使用相同的故事年份范围。
export function normalizeStoryYear(value, calendar) {
    if (typeof value !== 'number' && typeof value !== 'string' || typeof value === 'string' && !value.trim()) return null;
    const year = Number(value);
    return Number.isInteger(year) && year >= 0 && year <= (isGregorian(calendar) ? 9999 : 99999) ? year : null;
}

export function daysInMonth(calendar, month, year = null) {
    if (isGregorian(calendar)) {
        if (month === 2) return Number.isInteger(year) && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
        return GREGORIAN_MONTH_DAYS[month - 1] || 0;
    }
    return Number(calendar?.months?.[month - 1]?.days || 0);
}

export function validateCalendarDate(date, calendar = null) {
    if (!date || !Number.isInteger(date.month) || !Number.isInteger(date.day) || date.month < 1 || date.day < 1) return false;
    if (date.year != null && (!Number.isInteger(date.year) || normalizeStoryYear(date.year, calendar) == null)) return false;
    if (isGregorian(calendar)) {
        return Number.isInteger(date.year) && date.day <= daysInMonth(calendar, date.month, date.year);
    }
    return date.month <= calendar.months.length && date.day <= daysInMonth(calendar, date.month, date.year);
}

export function ordinalOf(date, calendar) {
    if (!validateCalendarDate(date, calendar)) return null;
    let n = date.day; for (let m = 1; m < date.month; m++) n += daysInMonth(calendar, m, date.year); return n;
}

export function dateFromOrdinal(ordinal, calendar, year = null) {
    if (year != null && normalizeStoryYear(year, calendar) == null) return null;
    const total = isGregorian(calendar) ? (Number.isInteger(year) && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365) : calendar.months.reduce((n, m) => n + Number(m.days), 0);
    if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > total) return null;
    const months = isGregorian(calendar) ? 12 : calendar.months.length;
    let n = ordinal; for (let m = 1; m <= months; m++) { const d = daysInMonth(calendar, m, year); if (n <= d) return calendarDate(year, m, n); n -= d; }
    return null;
}

export function addCalendarDays(date, delta, calendar) {
    const start = ordinalOf(date, calendar); if (start == null || !Number.isInteger(delta)) return null;
    if (isGregorian(calendar) && Number.isInteger(date.year)) {
        const utc = new Date(0); utc.setUTCHours(0, 0, 0, 0); utc.setUTCFullYear(date.year, date.month - 1, date.day);
        utc.setUTCDate(utc.getUTCDate() + delta);
        const result = calendarDate(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
        return validateCalendarDate(result, calendar) ? result : null;
    }
    const total = isGregorian(calendar) ? (Number.isInteger(date.year) && date.year % 4 === 0 && (date.year % 100 !== 0 || date.year % 400 === 0) ? 366 : 365) : calendar.months.reduce((n, m) => n + Number(m.days), 0);
    if (date.year == null && Math.floor((start - 1 + delta) / total) !== 0) return null;
    if (!isGregorian(calendar) && date.year != null && Math.floor((start - 1 + delta) / total) !== 0 && !calendar?.absoluteCycle && !Number.isInteger(calendar?.epochYear)) return null;
    const ordinal = ((start - 1 + delta) % total + total) % total + 1;
    const year = date.year == null ? null : date.year + Math.floor((start - 1 + delta) / total);
    const result = dateFromOrdinal(ordinal, calendar, year);
    return validateCalendarDate(result, calendar) ? result : null;
}

export function parseCalendarDate(text, calendar = null) {
    const m = /^(\d{4,5}|null)-(\d{1,2})-(\d{1,2})$/.exec(String(text || '').trim());
    if (!m || (m[1].length === 5 && isGregorian(calendar))) return null;
    const date = calendarDate(m[1] === 'null' ? null : +m[1], +m[2], +m[3]);
    return validateCalendarDate(date, calendar) ? date : null;
}

export function formatCalendarDate(date) {
    if (!date || !Number.isInteger(date.month) || !Number.isInteger(date.day)) return null;
    const year = date.year == null ? 'null' : String(date.year).padStart(4, '0');
    return `${year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}
