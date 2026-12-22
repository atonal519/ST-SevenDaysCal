// 完整纪年 ordinal，纯函数、无宿主依赖。
import { calendarDate, normalizeStoryYear, ordinalOf, yearLength } from '../calendar/date.js';

export function calendarDayOrdinal(date, cal) {
    const year = normalizeStoryYear(date?.year, cal);
    if (year == null) return null;
    const ordinal = ordinalOf(calendarDate(year, date.month, date.day), cal);
    return ordinal == null ? null : year * yearLength(cal) + ordinal - 1;
}
export function daysBetweenCalendarDates(from, to, cal) {
    const a = calendarDayOrdinal(from, cal), b = calendarDayOrdinal(to, cal);
    return a == null || b == null ? null : b - a;
}
