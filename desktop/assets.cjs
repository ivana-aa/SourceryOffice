const fs = require('node:fs/promises');
const path = require('node:path');
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.png': 'image/png', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

function createAssetHandler(root) {
  return async request => {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    try {
      const url = new URL(request.url);
      if (url.protocol !== 'app:' || !['officelab', 'draft'].includes(url.host)) return new Response(null, { status: 403 });
      const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      if (url.host === 'draft' && name !== '/draft.html' && !name.startsWith('/assets/')) return new Response(null, { status: 403 });
      const docs = name.startsWith('/docs/');
      const base = path.join(root, docs ? 'docs' : 'dist');
      const file = path.resolve(base, docs ? name.slice(6) : name.slice(1));
      if (!file.startsWith(base + path.sep)) return new Response(null, { status: 403 });
      if (!(await fs.stat(file)).isFile()) return new Response(null, { status: 404 });
      const bytes = await fs.readFile(file);
      return new Response(request.method === 'HEAD' ? null : bytes, { headers: {
        'content-type': types[path.extname(file)] ?? 'application/octet-stream',
        'content-security-policy': url.host === 'draft'
          ? CSP.replace("frame-ancestors 'self'", 'frame-ancestors app://officelab http://127.0.0.1:5198')
          : CSP.replace("frame-src 'self'", "frame-src 'self' app://draft"),
        'cache-control': 'no-store',
      } });
    } catch (error) { return new Response(null, { status: error instanceof URIError ? 400 : 404 }); }
  };
}
module.exports = { createAssetHandler };
