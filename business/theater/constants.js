export const THEATER_KEY = 'sp-theater';
export const THEATER_SCHEMA_VERSION = 1;
export const THEATER_DRAFT_CAP = 10;
export const THEATER_TEMPLATE_BOOK = '构画-棱-小剧场模板';
export const legacyDraftKey = chatId => `sp-cache-${String(chatId ?? '')}-theater-draft-user`;
export const DRAFT_PREFIX = 'sp-cache-theater-draft-v2-';
export function theaterDraftKey(chatId, context) {
    const { groupId, avatarId, characterId, characters } = context || {};
    const owner = groupId != null
        ? ['group', String(groupId)]
        : ['character', avatarId || characters?.[characterId]?.avatar || String(characterId ?? '')];
    return DRAFT_PREFIX + JSON.stringify([...owner, String(chatId ?? '')]);
}
