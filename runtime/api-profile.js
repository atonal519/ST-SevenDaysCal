// 共享预设按 ID 读取。主配置独立保存在构画原有字段中。
export const mainApiKeys = {
    url: 'apiUrl',
    key: 'apiKey',
    model: 'apiModel',
    excludeParams: 'apiExcludeParams',
    spAdditionalParams: 'apiAdditionalParams',
    timeoutSec: 'apiTimeoutSec',
    stream: 'apiStream',
};

export function apiProfile(value) {
    const timeout = Number(value.timeoutSec);
    return {
        url: value.url || '',
        key: value.key || '',
        model: value.model || '',
        excludeParams: Array.isArray(value.excludeParams) ? [...value.excludeParams] : [],
        spAdditionalParams: value.spAdditionalParams || '',
        timeoutSec: Number.isInteger(timeout) && timeout >= 5 && timeout <= 600 ? timeout : 180,
        stream: value.stream === true,
    };
}

export function resolveApiProfile(settings, role = 'content') {
    const presets = Array.isArray(settings.apiPresets) ? settings.apiPresets : [];
    const find = id => id && presets.find(item => item?.id === id);
    const activeId = settings.apiPresetActiveId || '';
    const auxiliaryId = role === 'utility' ? settings.utilityPresetId : role === 'theater' ? settings.theaterPresetId : '';
    const auxiliary = find(auxiliaryId);
    // 分流预设不完整时跟随内容。内容预设缺字段时仍指向它，方便就地补全。
    const preset = auxiliary?.url && auxiliary.key ? auxiliary : find(activeId);
    if (preset) {
        return {
            target: { kind: 'preset', presetId: preset.id },
            profile: apiProfile(preset),
            name: preset.name || '未命名',
        };
    }
    const main = Object.fromEntries(Object.entries(mainApiKeys).map(([field, key]) => [field, settings[key]]));
    return { target: { kind: 'content', presetId: '', activeId }, profile: apiProfile(main), name: '主配置' };
}
