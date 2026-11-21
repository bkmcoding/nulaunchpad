import { describe, expect, it } from 'vitest';
import {
    serviceIdFromData,
    tabFromData,
    tabParamFromData,
    type ExtensionScreenData,
} from '../src/client/routing';

function route(search: unknown): ExtensionScreenData {
    return { params: { service: '7' }, search, pathname: '/panel/launchpad-links/7' };
}

describe('extension routing', () => {
    it('reads a tab from the parsed search object the Panel passes to screens', () => {
        expect(tabParamFromData(route({ tab: 'gateway' }))).toBe('gateway');
        expect(tabFromData(route({ tab: 'gateway' }))).toBe('gateway');
    });

    it('still accepts a query-string search value', () => {
        expect(tabParamFromData(route('?tab=access'))).toBe('access');
        expect(tabFromData(route('tab=access'))).toBe('access');
    });

    it('rejects unknown or malformed tabs', () => {
        expect(tabFromData(route({ tab: 'unknown' }))).toBeNull();
        expect(tabFromData(route({ tab: 3 }))).toBeNull();
        expect(tabFromData(route(null))).toBeNull();
    });

    it('requires a positive safe service id', () => {
        expect(serviceIdFromData(route({}))).toBe(7);
        expect(serviceIdFromData({ params: { service: '0' } })).toBeNull();
        expect(serviceIdFromData({ params: { service: 'abc' } })).toBeNull();
    });
});
