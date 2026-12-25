// utils/cn-date.js — 无状态的中文日期解析与格式化函数。


export const _CN_NUM_MAP = { 零:0, 〇:0, 一:1, 二:2, 两:2, 兩:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10, 百:100, 千:1000, 万:10000, 萬:10000, 廿:20, 卄:20, 卅:30, 卌:40,
    壹:1, 贰:2, 貳:2, 叁:3, 參:3, 叄:3, 肆:4, 伍:5, 陆:6, 陸:6, 柒:7, 捌:8, 玖:9, 拾:10, 佰:100, 仟:1000 };

export const _CN_MONTH_ALIAS = { 正:1, 冬:11, 腊:12, 臘:12 };
export function normalizeCnDateDigits(value) { return String(value ?? '').replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xFF10)); }

const CN_DIGITS = '零〇一二两兩三四五六七八九壹贰貳叁參叄肆伍陆陸柒捌玖';
const CN_NUMERALS = CN_DIGITS + '十百千廿卄卅卌拾佰仟万萬亿億';
export const DATE_NUMERAL = '[0-9０-９' + CN_NUMERALS + ']+';
const CN_DIGIT_RE = new RegExp('[' + CN_DIGITS + ']', 'g');

export function _cnToNumber(s) {
    if (!s) return null;
    if (s === '元') return 1;
    const text = normalizeCnDateDigits(s)
        .replace(CN_DIGIT_RE, ch => _CN_NUM_MAP[ch])
        .replace(/[廿卄卅卌]/g, ch => (_CN_NUM_MAP[ch] / 10) + '十');
    if (/^\d+$/.test(text)) return Number(text);

    // 单位逐位递减。允许“二千零24”这样的混写，尾数不能超过上一位。
    let total = 0, digits = '', previousUnit = Infinity;
    for (const ch of text) {
        if (/\d/.test(ch)) {
            digits += ch;
            continue;
        }
        const unit = _CN_NUM_MAP[ch];
        const coefficient = digits ? Number(digits) : 1;
        if (!unit || unit >= previousUnit || coefficient < 1 || coefficient > 9) return null;
        total += coefficient * unit;
        previousUnit = unit;
        digits = '';
    }
    const tail = Number(digits);
    return tail < previousUnit ? total + tail : null;
}

// 防止把“二千零24年”截成“24年”，或把“初二三更”“十六12:00”的时辰读成日数。
const ARABIC_DATE = new RegExp('(?<![0-9０-９' + CN_NUMERALS + '])(\\d{2,})\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})');
const CN_DAY = '初[' + CN_DIGITS + '十拾]|[' + CN_NUMERALS + ']+|初?[0-9０-９]{1,2}';
const CN_DATE = new RegExp('(元|' + DATE_NUMERAL + ')\\s*年\\s*(正|冬|腊|臘|' + DATE_NUMERAL + ')\\s*月\\s*(' + CN_DAY + ')');

export function extractDayFromTime(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return null;
    let m;
    // 阿拉伯：YYYY年M月D日
    if ((m = timeStr.match(ARABIC_DATE))) return `${+m[1]}-${+m[2]}-${+m[3]}`;
    // 阿拉伯：YYYY/M/D、YYYY-M-D、YYYY.M.D
    if ((m = timeStr.match(/(\d{2,})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/))) return `${+m[1]}-${+m[2]}-${+m[3]}`;
    // 纪元年名 + 数字月/日：如「天河四十二年/03/19」「大梁三年-12-5」——年是非数字纪元名（前两条数字年
    // 已先行匹配），故只截其后的数字 M/D，年当无（cn- 占位 0）。年后须紧跟标点分隔符，挡掉「去年 3/4」这类。
    if ((m = timeStr.match(/年\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})/))) return `cn-0-${+m[1]}-${+m[2]}`;
    // 相对天数：第N天/日
    if ((m = timeStr.match(/第\s*(\d+)\s*[天日]/))) return `day-${+m[1]}`;
    // day N
    if ((m = timeStr.match(/day\s*(\d+)/i))) return `day-${+m[1]}`;
    // 旧正文和摘要中的混合写法也使用时间戳的年月日数字。
    m = timeStr.match(CN_DATE);
    if (m) {
        const year  = _cnToNumber(m[1]);
        const month = (m[2] in _CN_MONTH_ALIAS) ? _CN_MONTH_ALIAS[m[2]] : _cnToNumber(m[2]);
        const day   = _cnToNumber(m[3].replace(/^初/, ''));
        if (year != null && month != null && day != null) return `cn-${year}-${month}-${day}`;
    }
    return null;
}
