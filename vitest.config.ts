import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
    root,
    resolve: {
        alias: [
            {
                find: /^@pterodactyl\/sdk$/,
                replacement: resolve(root, 'tests/sdkMock.tsx'),
            },
        ],
    },
    test: {
        environment: 'jsdom',
        setupFiles: [resolve(root, 'tests/setup.ts')],
        include: ['tests/**/*.test.{ts,tsx}'],
        clearMocks: true,
        restoreMocks: true,
    },
});
