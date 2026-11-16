import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

/**
 * Vite extracts imported CSS into a sibling file. The Panel loads the entry as
 * a native module, which does not fetch that file, so the entry waits for it
 * before setup. The file name is fixed by the output config below.
 */
const stylesheetLoader = `await new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('client.css', import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => { link.remove(); reject(new Error('Unable to load NuLaunchpad stylesheet: client.css')); };
    document.head.append(link);
});\n`;

export default defineConfig({
    base: './',
    plugins: [tailwindcss()],
    // This repository uses Tailwind 4 through its Vite plugin. Keep PostCSS
    // from discovering unrelated parent configuration during a local build.
    css: { postcss: { plugins: [] } },
    build: {
        target: 'es2022',
        modulePreload: false,
        lib: {
            entry: fileURLToPath(new URL('./src/client/index.tsx', import.meta.url)),
            formats: ['es'],
            fileName: () => 'client.js',
            cssFileName: 'client',
        },
        rollupOptions: {
            external: [
                'react',
                'react-dom',
                'react/jsx-runtime',
                '@pterodactyl/sdk',
                '@tanstack/react-query',
            ],
            preserveEntrySignatures: 'strict',
            output: {
                chunkFileNames: 'chunk.[name].[hash].js',
                banner: (chunk) => (chunk.isEntry ? stylesheetLoader : ''),
            },
        },
        outDir: 'dist',
        emptyOutDir: true,
    },
});
