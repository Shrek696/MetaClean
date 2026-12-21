import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0 },
  plugins: [
    {
      name: 'local-only',
      apply: 'build',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace(
            '<!-- privacy -->',
            `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'">`,
          ),
      },
    },
  ],
});
