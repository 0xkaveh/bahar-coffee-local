import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';import path from 'node:path';
export default defineConfig({root:path.resolve('desktop/renderer'),base:'./',plugins:[react()],publicDir:path.resolve('public'),build:{outDir:path.resolve('desktop-dist'),emptyOutDir:true}});
