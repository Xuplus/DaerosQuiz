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
  // 5173 = Impostor, 5174 = ElNuevos dashboard.
  server: { port: 5175 },
});
