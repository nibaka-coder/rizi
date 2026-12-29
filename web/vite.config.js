import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';

// 同版本重建也要产生新入口；完整首页摘要由发布方在构建后独立登记。
function releaseMeta() {
  return {
    name: 'rizi-release',
    apply: 'build',
    transformIndexHtml() {
      const version = process.env.RIZI_RELEASE_NAME || 'local';
      if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(version)) throw new Error('版本名称无效');
      return [{ tag:'meta', attrs:{ name:'rizi-release', content:`${version}:${randomUUID()}` }, injectTo:'head' }];
    },
  };
}

export default defineConfig({
  plugins: [react(), releaseMeta()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  build: {
    outDir: 'dist',
  },
});
