import { defineConfig } from 'vite';
// Split third-party code into stable vendor chunks so no single file exceeds the 500 kB warning limit and
// app-only rebuilds keep vendor files cached in the browser.
const vendorGroups = [
  { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
  { name: 'vendor-remotion', test: /node_modules[\\/](remotion|@remotion)[\\/]/, priority: 20 },
  { name: 'vendor', test: /node_modules[\\/]/, priority: 10 },
  // Shared editing/film engine code from packages/ that the editor screen uses.
  { name: 'engine', test: (id: string) => !id.includes('node_modules') && /[\\/]packages[\\/](editor|photofilm|timeline|scenes)[\\/]/.test(id), priority: 5 }
];
export default defineConfig({
  root: 'apps/web',
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    rolldownOptions: {
      output: { codeSplitting: { groups: vendorGroups } },
      // @remotion/player ships a React Server Components "use client" directive; it has no meaning in this
      // client-only bundle, so the rolldown notice about dropping it is noise.
      onLog(level, log, handler) {
        if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('use client')) return;
        handler(level, log);
      }
    }
  },
  server: { host: '127.0.0.1' }
});
