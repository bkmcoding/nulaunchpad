import type { ServiceTabId } from './components/service/ServicePageHeader';

/**
 * The Panel passes parsed route data to extension screens. Its SDK types expose
 * this as `unknown` / a wrapper depending on version, so keep the shape local
 * and parse `search` defensively.
 */
export interface ExtensionScreenData {
    params?: Record<string, string>;
    search?: unknown;
    pathname?: string;
}

export function serviceIdFromParam(raw: string | undefined): number | null {
    if (!raw || !/^[1-9]\d*$/.test(raw)) {
        return null;
    }

    const id = Number(raw);

    return Number.isSafeInteger(id) ? id : null;
}

export function serviceIdFromData(data?: ExtensionScreenData): number | null {
    return serviceIdFromParam(data?.params?.service);
}

export function tabParamFromData(data?: ExtensionScreenData): string | null {
    const search = data?.search;

    if (!search) {
        return null;
    }

    if (typeof search === 'string') {
        return new URLSearchParams(search.replace(/^\?/, '')).get('tab');
    }

    if (typeof search === 'object') {
        const tab = (search as Record<string, unknown>).tab;

        return typeof tab === 'string' ? tab : null;
    }

    return null;
}

export function tabFromData(data?: ExtensionScreenData): ServiceTabId | null {
    const tab = tabParamFromData(data);

    return tab === 'overview'
        || tab === 'preview'
        || tab === 'gateway'
        || tab === 'models'
        || tab === 'access'
        || tab === 'connect'
        ? tab
        : null;
}
