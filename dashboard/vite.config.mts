import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
	root,
	plugins: [react()],
	build: {
		outDir: fileURLToPath(new URL('../dist/dashboard', import.meta.url)),
		emptyOutDir: true,
	},
	server: {
		// `npm run dev:dashboard` gives hot reload; API calls go to `wrangler dev`.
		proxy: { '/api': 'http://localhost:8787', '/ask': 'http://localhost:8787' },
	},
});
