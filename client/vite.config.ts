import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// BASE_PATH lets the app be served under a sub-path like /daerosquiz (set at
// build time). Unset = served at the domain root (dev default).
//   BASE_PATH=/daerosquiz npm run build  ->  assets + routes under /daerosquiz/
const raw = process.env.BASE_PATH?.replace(/^\/+|\/+$/g, '');
const base = raw ? `/${raw}/` : '/';

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    // 5173 = Impostor, 5174 = ElNuevos dashboard.
    port: 5175,
    // Proxy the API and socket to the dev server (:3002) so the browser sees one
    // origin, exactly like production — session cookies just work.
    proxy: {
      '/api': 'http://localhost:3002',
      // Uploaded images (same origin, so the cover editor can read them back from a canvas).
      '/media': 'http://localhost:3002',
      '/socket.io': { target: 'http://localhost:3002', ws: true },
    },
  },
});
