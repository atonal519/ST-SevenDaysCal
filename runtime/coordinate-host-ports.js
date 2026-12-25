import { pathOf } from '../business/coordinate/schema.js';

function headers() { return globalThis.getContext?.()?.getRequestHeaders?.() || { 'Content-Type': 'application/json' }; }
function toBase64(value) {
    const bytes = new TextEncoder().encode(String(value ?? ''));
    let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

export function createCoordinateHostPorts(overrides = {}) {
    const context = overrides.context || (() => globalThis.getContext?.());
    const fetchImpl = (overrides.fetch || globalThis.fetch)?.bind(globalThis);
    return {
        fetch: fetchImpl,
        headers: overrides.headers || (() => context?.()?.getRequestHeaders?.() || headers()),
        context,
        pathOf: overrides.pathOf || pathOf,
        encode: overrides.encode || toBase64,
        dom: overrides.dom || (() => globalThis.document),
        settings: overrides.settings || (() => ({})),
        now: overrides.now || (() => Date.now()),
    };
}

export async function uploadJson(ports, name, value) {
    const res = await ports.fetch('/api/files/upload', { method: 'POST', headers: ports.headers(), body: JSON.stringify({ name, data: ports.encode(JSON.stringify(value)) }) });
    if (!res.ok) throw new Error(`upload ${name}: ${res.status}`);
    return (await res.json()).path;
}
export async function readJson(ports, name) {
    const res = await ports.fetch(ports.pathOf(name), { method: 'GET', cache: 'no-cache', headers: ports.headers() });
    if (res.status === 404) return { missing: true, value: null };
    if (!res.ok) throw new Error(`read ${name}: ${res.status}`);
    const value = JSON.parse(await res.text());
    return { missing: false, value };
}
export async function deleteJson(ports, name) {
    const res = await ports.fetch('/api/files/delete', { method: 'POST', headers: ports.headers(), body: JSON.stringify({ path: ports.pathOf(name) }) });
    if (!res.ok && res.status !== 404) throw new Error(`delete ${name}: ${res.status}`);
}
