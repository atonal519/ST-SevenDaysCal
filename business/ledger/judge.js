import { ledgerOwnerIdentity, sameLedgerOwner } from './owner.js';
import { ledgerFailureText, logLedgerFailure, markLedgerError } from './diagnostics.js';
import { createGenerationDiagnosticScope, diagnosticMessage, makeDiagnosticError } from '../../api/diagnostics.js';
import { UI_REFRESH_FAILURE_TEXT } from '../ui/panel-failure.js';
import { addCalendarDays } from '../calendar/date.js';
import { ledgerContextThroughFloor } from './capture.js';
import { ledgerEntryWithinCutoff } from './date.js';
import { ledgerGenerationBlock } from './settings.js';
export const JUDGE_FLOORS = 3;

export function buildJudgePrompt(env, today, entries = env.listJudgeable?.() || [], maxFloor) {
    const lines = entries.map(e => env.fmtLedger?.(e, today, maxFloor)).join('\n');
    return `请暂停角色扮演，作为剧情连续性助手，只做一件事：根据下面【已登记事件】各自「距今过了多少天」和最近正文，判断哪些事件的状态**该随时间变化了**，只输出需要更新的那几条。

【已登记事件】（方括号是编号，天数已由系统算好，你不必自己算日期）
${lines || '（暂无活跃事件）'}

【怎么判断该不该变】
- 持续状态：随天数自然演变（如割伤：当天流血→两三天结痂→约一周愈合；病症、孕期同理）。到该愈合/该缓解的天数了就更新现状；已彻底痊愈/结束的标「了结」。
- 约定待办：到期或已过期还没兑现→在现状里点出「今天该…／已过 X 天未…」；正文里已兑现→标「了结」。
- 周期：到期即本轮该发生（如月经）；正文印证发生了→更新现状并标「滚周期」（系统会把下次到期顺延一个周期）。
- 退场／翻篇（跨类型通用，务必保守）：只有正文已有明确证据表明人物长期离场、不会在可预见的后续回来，或这条剧情线已经确定结束，才标「了结」。普通转场、最近暂未提及、短期离开、事情仍悬着，都不足以关闭。
- 完全没有变化的条目不要输出，也不要用「维持」占位。只有现状已有新进展、但条目仍然活跃时，才输出新现状并标「维持」。

【输出格式】只输出状态**有变化**的条目，每条一行，全角竖线「｜」分隔 4 段，顺序固定：
 编号｜新现状｜动作｜新到期
 · 编号：原样抄方括号里的（如 L3），不带方括号
 · 新现状：更新后的完整句（如「伤口已结痂，隐隐作痒。」），必须以合适的终止标点结束；若句末有闭合引号，标点写在引号内
 · 动作：维持 / 了结 / 滚周期（三选一，原样写）
 · 新到期：仅在「约定待办」改期、或有明确下次日子的周期（月经、发薪、值班）本轮滚动时填（年份明确时写完整年月日，未知时只写月日，如「第3月20日」，自定义历按其月名/月序）；永久例行周期与其余情况一律留空
- 没有任何该变的，就只回一个字：无
不要解释、不要输出表头、不要输出没变化的条目。`;
}

export function createLedgerJudgeController(options = {}) {
    const env = options;
    let busy = false;
    let abortController = null;
    const ownerOf = (maxFloor = Infinity) => {
        return ledgerOwnerIdentity(ledgerContextThroughFloor(env.context?.() || {}, maxFloor));
    };
    const sameOwner = sameLedgerOwner;
    const current = (ctrl, owner, travel, maxFloor) => abortController === ctrl && !ctrl.signal.aborted && !travel?.signal?.aborted && sameOwner(owner, ownerOf(maxFloor));
    const finish = (ctrl, owner, maxFloor) => {
        if (abortController !== ctrl) return false;
        busy = false; abortController = null;
        if (sameOwner(owner, ownerOf(maxFloor))) { try { env.render?.(); } catch {} try { env.refreshInline?.(true); } catch {} }
        return true;
    };
    const run = async (manual = false, travel = null) => {
        const diagnostic = createGenerationDiagnosticScope('ledger-judge', { background: !manual });
        if (busy) return { status: 'busy', reason: '已有刻度更新正在进行' };
        const liveCtx = env.context();
        const floorContext = env.floorContext?.();
        const floor = floorContext?.floor ?? null;
        const target = env.validDate?.(travel?.targetDate, env.calendar?.());
        const date = target || floorContext?.date;
        if (floor == null || !date) {
            if (manual) env.toast?.(floor == null ? '继续对话后，刻度会从前一条 AI 正文开始更新。' : '前一条及更早正文还没有明确日期，刻度暂时等待。');
            return { status: 'skipped', reason: floor == null ? 'no-confirmed-floor' : 'no-confirmed-date', applied: [], feedbackShown: manual };
        }
        const ctx = ledgerContextThroughFloor(liveCtx, floor);
        const owner = ownerOf(floor); owner.target = env.target?.(); const ctrl = new AbortController(); owner.guard = () => !ctrl.signal.aborted && !travel?.signal?.aborted && abortController === ctrl && sameOwner(owner, ownerOf(floor)); abortController = ctrl; busy = true; env.setFabBusy?.(true);
        let reconcile = null;
        const removeBridge = env.bridge?.(travel?.signal, ctrl) || (() => {});
        env.render?.(); env.refreshInline?.(true);
        try {
            try { reconcile = await env.reconcile?.(owner); } catch (error) { error.phase ||= 'source-scan-failed'; return { status: 'failed', reason: error.phase, reconcile: null, applied: [], error }; }
            if (reconcile?.error) {
                if ((reconcile.phase || reconcile.error.phase) === 'rollback-save-failed') return { status: 'failed', reason: 'rollback-save-failed', reconcile, applied: [], error: reconcile.error };
                if (ctrl.signal.aborted || travel?.signal?.aborted || !current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [], error: reconcile.error };
                const reason = reconcile.error?.saveResult?.reason === 'invalid-operation' ? 'invalid-operation' : reconcile.phase || reconcile.error.phase || 'source-state-invalid';
                return { status: 'failed', reason, reconcile, applied: [], error: reconcile.error, saveResult: reconcile.error.saveResult, reconcileCommitted: false };
            }
            if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [] };
            if (reconcile?.summary?.changed) { env.refreshInject?.(); env.refreshInline?.(true); env.render?.(); }
            const blocked = ledgerGenerationBlock(env.settings?.(), env.toast, manual, travel);
            if (blocked) return blocked;
            if (!env.charKey?.(ctx)) return { status: 'skipped', reason: 'no-character', reconcile, applied: [] };
            const judgeable = (env.listJudgeable?.(manual ? { includePending: true } : {}) || []).filter(entry => entry?.来源状态 !== '来源已删除' && (manual || entry?.来源状态 !== '待确认') && ledgerEntryWithinCutoff(entry, floor));
            if (reconcile?.summary) reconcile.summary.judgeable = judgeable.length;
            if (!judgeable.length) return { status: 'skipped', reason: 'no-entry', reconcile, applied: [] };
            const cfg = env.config?.();
            if (!cfg?.url || !cfg?.key) return { status: 'failed', reason: 'no-api', error: Object.assign(new Error('未配置 API'), { diagnosticCode: 'config-missing' }), reconcile, applied: [] };
            const judgePrompt = buildJudgePrompt(env, date, judgeable, floor);
            let raw;
            try { raw = await env.callApi(ctx, env.appendTravel?.(judgePrompt, travel) || judgePrompt, cfg, ctx.name1 || '用户', ctx.name2 || '角色', ctrl.signal, JUDGE_FLOORS, { ...(travel || {}), noAlmanac: true, ledgerCutoffFloor: floor, diagnosticModule: 'ledger-judge', diagnosticSink: diagnostic.sink }); }
            catch (error) { markLedgerError(error, { phase: 'judge-request' }); throw error; }
            if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [] };
            const parsed = env.parseJudge?.(raw);
            if (parsed?.status === 'none') { diagnostic.accepted({ phase: 'validation', reasonCode: 'judge-explicit-none' }); return { status: 'unchanged', reason: 'none', reconcile, applied: [] }; }
            if (parsed?.status === 'invalid') { const error = diagnostic.rejected(makeDiagnosticError('parse', { phase: 'parse' }), { phase: 'parse', reasonCode: 'judge-format-unrecognized' }); if (manual || env.settings?.()?.notifyMode === 'full') env.toast?.(`刻度判定失败：${diagnosticMessage(error)}`, null, true); return { status: 'invalid', reason: 'format', reconcile, applied: [], error, feedbackShown: manual }; }
            const cal = env.calendar?.(); const applied = [];
            const judgeableIds = new Set(judgeable.map(entry => entry?.id).filter(id => /^L\d+$/.test(String(id || ''))));
            let rejectedFormat = false;
            let rejectedSource = false;
            for (const change of parsed?.changes || []) {
                if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [] };
                if (!change || !/^L\d+$/.test(String(change.id || '')) || !['维持', '滚周期', '了结'].includes(change.动作)) { rejectedFormat = true; continue; }
                if (!judgeableIds.has(change.id)) { rejectedSource = true; continue; }
                const entry = env.getEntry?.(change.id);
                if (!entry) { rejectedSource = true; continue; }
                if (entry.状态 === '已了结' || entry.锁 === '用户锁') continue;
                if (entry.来源状态 === '来源已删除' || (entry.来源状态 === '待确认' && !manual)) { rejectedSource = true; continue; }
                if (entry.静音 === true && change.动作 === '了结') continue;
                const patch = { 现状锚: { 楼层: floor, 历日期: date } };
                if (change.现状) patch.现状 = change.现状;
                if (change.到期) patch.到期锚 = { 历日期: change.到期 };
                else if (change.动作 === '滚周期' && entry.周期长度 > 0 && entry.到期锚?.历日期) {
                    const base = entry.到期锚.历日期;
                    const next = addCalendarDays(base, entry.周期长度, cal)
                        || env.monthDayFromDoy?.(env.dayOfYear?.(base.month, base.day, cal) + entry.周期长度, cal);
                    if (next) patch.到期锚 = { 历日期: next };
                }
                applied.push({ id: entry.id, patch, close: change.动作 === '了结',事由: entry.事由 });
            }
            if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [] };
            if (!applied.length) {
                if (rejectedSource) { const error = diagnostic.rejected(makeDiagnosticError('invalid-fields', { phase: 'validation' }), { phase: 'validation', reasonCode: 'judge-source-state-invalid' }); if (manual || env.settings?.()?.notifyMode === 'full') env.toast?.(`刻度判定失败：${diagnosticMessage(error)}`, null, true); return { status: 'invalid', reason: 'source-state-invalid', reconcile, applied: [], error, feedbackShown: manual }; }
                if (rejectedFormat) { const error = diagnostic.rejected(makeDiagnosticError('invalid-fields', { phase: 'validation' }), { phase: 'validation', reasonCode: 'judge-fields-invalid' }); if (manual || env.settings?.()?.notifyMode === 'full') env.toast?.(`刻度判定失败：${diagnosticMessage(error)}`, null, true); return { status: 'invalid', reason: 'format', reconcile, applied: [], error, feedbackShown: manual }; }
                diagnostic.accepted({ phase: 'validation', reasonCode: 'judge-protected' }); return { status: 'unchanged', reason: 'protected', reconcile, applied: [] };
            }
            diagnostic.accepted({ phase: 'validation', reasonCode: 'judge-valid' });
            let saved = null;
            if (env.applyAtomic) { try { saved = await env.applyAtomic(applied, owner); } catch (error) { const savePhase = error?.phase || 'judge-save-failed'; const status = Number(error?.saveResult?.status); const saveError = makeDiagnosticError('save', { phase: savePhase, ...(Number.isInteger(status) ? { status } : {}) }); if (error?.saveResult) saveError.saveResult = error.saveResult; markLedgerError(saveError, { phase: savePhase }); diagnostic.rejected(saveError, { phase: 'save', reasonCode: savePhase }); throw saveError; } }
            if (env.applyAtomic && !saved?.ok) { const status = Number(saved?.status); const error = diagnostic.rejected(makeDiagnosticError('save', { phase: 'save', ...(Number.isInteger(status) ? { status } : {}) }), { phase: 'save', reasonCode: 'judge-save-failed' }); if (saved && typeof saved === 'object') error.saveResult = saved; if (manual || env.settings?.()?.notifyMode === 'full') env.toast?.(`刻度判定失败：${diagnosticMessage(error)}`, null, true); return { status: 'failed', reason: 'judge-save-failed', reconcile, applied: [], error, saveResult: saved, feedbackShown: manual }; }
            if (env.applyAtomic) {
                if (saved?.commitState === 'local-applied') diagnostic.locallyApplied({ reasonCode: 'judge-local-applied' });
                else if (saved?.commitState === 'confirmed') diagnostic.committed({ reasonCode: 'judge-confirmed' });
                if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'committed-but-stale', committed: true, reconcile, applied: [] };
            } else {
                if (!current(ctrl, owner, travel, floor)) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [] };
                for (const change of applied) { env.update?.(change.id, change.patch); if (change.close) env.close?.(change.id); }
                // The fallback updater has no persistence receipt to classify here.
            }
            let uiError = null;
            try { env.refreshInject?.(); env.refreshInline?.(true); env.render?.(); diagnostic.uiDisplayed({ reasonCode: 'judge-ui-applied' }); }
            catch (error) { uiError = error; diagnostic.uiFailed(error, { reasonCode: 'judge-ui-refresh-failed' }); }
            if (uiError) { try { env.toast?.(UI_REFRESH_FAILURE_TEXT, null, true); } catch {} }
            return { status: 'updated', applied: applied.map(change => change.事由), reconcile, ...(uiError ? { uiError } : {}) };
        } catch (error) {
            if (abortController !== ctrl) return { status: 'cancelled', reason: 'superseded', reconcile, applied: [], error };
            if (ctrl.signal.aborted || error?.name === 'AbortError' || travel?.signal?.aborted) return { status: 'cancelled', reason: 'aborted', reconcile, applied: [], error };
            if (!sameOwner(owner, ownerOf(floor))) return { status: 'cancelled', reason: 'source-stale-chat', reconcile, applied: [], error };
            if (error?.ledgerPhase === 'rollback-save-failed' || error?.phase === 'rollback-save-failed') { logLedgerFailure(error, { ledgerPhase: 'rollback-save-failed' }); if (!manual && env.settings?.()?.notifyMode === 'full') env.toast?.('刻度判定失败：保存状态无法确认，请检查当前聊天数据', null, true); return { status: 'failed', reason: 'rollback-save-failed', reconcile, applied: [], error }; }
            if (error?.spDisabled) return { status: 'skipped', reason: 'spDisabled', reconcile, applied: [], error };
            const reason = error?.phase || (error?.spDisabled ? 'spDisabled' : 'api-failed');
            if (reason === 'api-failed' || reason === 'judge-request' || error?.ledgerPhase === 'judge-request') {
                logLedgerFailure(error, { ledgerPhase: error?.ledgerPhase || 'judge-request' });
                if (!manual && env.settings?.()?.notifyMode === 'full') env.toast?.(ledgerFailureText('刻度判定失败', error, { phase: error?.ledgerPhase || 'judge-request' }), null, true);
            }
            return { status: 'failed', reason, error, saveResult: error?.saveResult, reconcile, reconcileCommitted: reconcile?.summary?.changed === true, applied: [] };
        } finally { finish(ctrl, owner, floor); removeBridge(); env.setFabBusy?.(false); }
    };
    return { run, abort: (reason = 'manual-abort') => abortController?.abort(reason), reset: (reason = 'reset') => { abortController?.abort(reason); busy = false; abortController = null; }, get isBusy() { return busy; }, get abortController() { return abortController; } };
}
