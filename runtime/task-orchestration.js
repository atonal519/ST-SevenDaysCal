// 点异步任务的纯逻辑生命周期判定。宿主只负责执行判定结果，不在各分支重复拼接竞态条件。
export function evaluateTaskLifecycle({ manager, owner, chatId, chatRevision, signal = null, pluginEnabled = true, allowPendingFollowup = true, pending = null, phase = 'task' } = {}) {
    const ownerCurrent = !!manager?.isCurrent(owner);
    const ownerOwned = !!manager?.isOwner(owner);
    const externallyAborted = !!signal?.aborted;
    const ownerAborted = !!owner?.controller?.signal?.aborted;
    const canCommit = !!(pluginEnabled && ownerCurrent && !externallyAborted && !ownerAborted);
    const canCleanup = !!(ownerOwned && owner?.channel);
    const canFollowup = !!(pluginEnabled && canCommit && allowPendingFollowup && pending && pending.owner === owner && pending.chatId === (chatId ?? owner?.chatId) && pending.chatRevision === (chatRevision ?? owner?.chatRevision));
    const canCallback = phase === 'callback' && !!(pluginEnabled && manager?.isValid(owner));
    return { canCommit, canCleanup, canFollowup, canCallback };
}
