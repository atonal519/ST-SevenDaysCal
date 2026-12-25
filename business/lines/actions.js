import { deleteLine, togglePin, editLineFields } from './mutations.js';
import { parseLines } from './schema.js';
import { manualLineStore } from './version-history.js';
import { createDeadlineSignal, LINES_TIME_LIMITS, waitForSignal } from '../../runtime/deadline.js';

export function createLinesActions(env = {}) {
    let preparing = null;
    let editing = false;
    let editToken = null;
    const refresh = () => { env.setCached?.(env.render?.(env.readRaw?.() || '')); env.refreshPanel?.(); env.refreshInline?.(); };
    const runExclusive = async (silent, options) => {
        if (env.canGenerate?.(silent) === false) return;
        if (preparing || editing || env.isBusy?.()) { if (!silent) env.onBusy?.(); return; }
        const reservation = env.beginPreflight?.() || Object.freeze({ token: Symbol('lines-preflight') });
        preparing = reservation;
        let preflightFailure = null;
        const preparationDeadline = createDeadlineSignal({
            signal: reservation.controller?.signal,
            deadlineAt: reservation.preparationDeadlineAt || reservation.deadlineAt || Date.now() + LINES_TIME_LIMITS.totalMs,
            timeoutMs: env.timeLimits?.preparationMs ?? LINES_TIME_LIMITS.preparationMs,
            reason: 'lines-preparation-timeout',
        });
        try {
            const precheck = await waitForSignal(env.precheck?.({ signal: preparationDeadline.signal, deadlineAt: preparationDeadline.deadlineAt, operationToken: reservation.token, participantIdentity: reservation.participantIdentity, contextSnapshot: reservation.contextSnapshot }), preparationDeadline.signal);
            if (!precheck) return;
            if (preparing !== reservation || env.preflightCurrent?.(reservation) === false) return { status: 'cancelled', reason: 'stale-preflight' };
            if (precheck.proceed === false) { preflightFailure = precheck.memoryError; return { status: 'failed', reason: 'memory-precheck' }; }
            if (env.canGenerate?.(silent) === false) return;
            // Generation inherits this same absolute preparation deadline; do not restart it here.
            preparationDeadline.dispose();
            return await env.runGenerate?.(silent, options, null, reservation, precheck?.memorySnapshot ? { memorySnapshot: precheck.memorySnapshot, memoryOperationToken: reservation.token } : null);
        } catch (error) {
            if (preparing !== reservation || env.preflightCurrent?.(reservation) === false) return { status: 'cancelled', reason: 'stale-preflight' };
            if (reservation.controller?.signal?.aborted && !reservation.controller.signal.reason?.code) return { status: 'cancelled', reason: 'aborted' };
            if (error?.name === 'TimeoutError' || error?.code === 'operation-timeout') {
                preflightFailure = '准备线素材超时，请重试';
                return { status: 'failed', reason: 'preparation-timeout', error };
            }
            preflightFailure = '记忆读取失败，请重试';
            return { status: 'failed', reason: 'memory-precheck' };
        } finally {
            preparationDeadline.dispose();
            if (preparing === reservation) {
                preparing = null;
                env.finishPreflight?.(reservation, preflightFailure);
            }
        }
    };
    return {
        async edit(index) {
            if (env.isBusy?.()) return;
            const saved = env.readSaved?.(); const raw = saved?.raw || ''; const target = parseLines(raw)[Number(index)];
            if (!target) return env.toast?.('这条线已不存在，请刷新面板', true);
            if (editing || env.editing?.()) return;
            const token = Symbol('line-edit'); editToken = token; editing = true;
            env.setEditing?.(true);
            let value;
            try { value = env.promptFields ? await env.promptFields({ title: `编辑「${target.name || '未命名'}」`, fields: [{ name: 'desc', label: '当前描述', value: target.desc || '', rows: 3 }, { name: 'next', label: '下一步', value: target.next || '', rows: 2 }] }) : await env.promptTextarea?.({ title: `编辑「${target.name || '未命名'}」`, initialValue: target.desc || '' }); }
            finally { if (editToken === token) { editToken = null; editing = false; env.setEditing?.(false); } }
            if (value === null || value === undefined) return;
            const latest = env.readSaved?.(); if (latest?.raw !== raw || latest?.ts !== saved?.ts) return env.toast?.('线已变化，请重新打开编辑', true);
            const result = editLineFields(raw, Number(index), typeof value === 'object' ? value : { desc: value }); if (!result.ok) return env.toast?.('编辑失败，请刷新后重试', true);
            env.write?.(manualLineStore(saved, result.raw).value); refresh(); env.toast?.('已保存线描述');
        },
        async delete(index) {
            if (env.isBusy?.()) return;
            const saved = env.readSaved?.(); const raw = saved?.raw || '';
            const target = parseLines(raw)[Number(index)];
            if (!target) return env.toast?.('这条线已不存在，请刷新面板', true);
            if (!(await env.confirm?.({ title: '删除这条线', body: `将删除「${target.name || '未命名'}」这一条，其它事件线保留。此操作不可撤销。`, confirmText: '删除', cancelText: '取消' }))) return;
            const latest = env.readSaved?.();
            if (latest?.raw !== raw || latest?.ts !== saved?.ts) return env.toast?.('线已变化，请重新确认删除', true);
            const result = deleteLine(raw, Number(index));
            if (!result.ok) return env.toast?.('删除失败：条目错位，请刷新后重试', true);
            env.write?.(manualLineStore(saved, result.raw).value);
            if (!result.raw) env.resetCounter?.();
            refresh(); env.toast?.(result.raw ? '已删除这条线' : '已删除，事件线已清空');
        },
        pin(index) {
            const saved = env.readSaved?.(); const result = togglePin(saved?.raw || '', Number(index));
            if (!result.ok) return env.toast?.('这条线已不存在，请刷新面板', true);
            env.write?.(manualLineStore(saved, result.raw).value); refresh(); env.toast?.(result.model[Number(index)]?.pin ? '已锁定这条线' : '已解锁这条线');
        },
        async generate() { return runExclusive(false, { reroll: true }); },
        // This action is bound only to explicit advance buttons; panel visibility must not mute its feedback.
        async advance() { return runExclusive(false, undefined); },
        async reroll() { return runExclusive(false, { reroll: true }); },
        isEditing: () => editing,
        invalidatePreflight(reason = 'manual-abort') {
            const reservation = preparing;
            preparing = null;
            if (reservation) env.invalidatePreflight?.(reason, reservation);
            return !!reservation;
        },
        isPreparing: () => !!preparing,
    };
}
