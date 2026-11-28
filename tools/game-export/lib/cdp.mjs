// Minimal Chrome DevTools Protocol client for the game's WebView. Read-only: it evaluates side-effect-free
// expressions and reads page resources. It never calls the game's save endpoints or changes game state.
import fs from 'node:fs';
import path from 'node:path';

export const redact = (s) => s.replace(/token=[^&"'\s]+/g, 'token=REDACTED');

export class Cdp {
  static async open(wsUrl) {
    const c = new Cdp();
    c.ws = new WebSocket(wsUrl);
    c.id = 0; c.pending = new Map(); c.scripts = [];
    c.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && c.pending.has(m.id)) { c.pending.get(m.id)(m); c.pending.delete(m.id); }
      else if (m.method === 'Debugger.scriptParsed') c.scripts.push(m.params);
    };
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('Timed out opening the DevTools connection.')), 10000);
      c.ws.onopen = () => { clearTimeout(t); res(); };
      c.ws.onerror = () => { clearTimeout(t); rej(new Error('Could not open the DevTools connection.')); };
    });
    return c;
  }

  // Large reads (the whole map) can take a while; nothing should take minutes.
  send(method, params = {}, timeoutMs = 180000) {
    return new Promise((res, rej) => {
      const i = ++this.id;
      const t = setTimeout(() => { this.pending.delete(i); rej(new Error(`${method} timed out; is the game still open?`)); }, timeoutMs);
      this.pending.set(i, (m) => { clearTimeout(t); res(m); });
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }

  close() { this.ws.close(); }

  // exprs: {label: "js expression"}. Returns {data: {label: value}, missing: [labels that threw]}.
  async evaluate(exprs) {
    const expression = `(() => {
      const exprs = ${JSON.stringify(exprs)};
      const out = {}, missing = [];
      for (const [n, src] of Object.entries(exprs)) {
        let v;
        try { v = (0, eval)(src); } catch (e) { missing.push(n); continue; }
        const seen = new WeakSet();
        if (v === undefined) { out[n] = null; continue; }
        out[n] = JSON.parse(JSON.stringify(v, (k, x) => {
          if (typeof x === 'function') return '[fn]';
          if (x && typeof x === 'object') { if (seen.has(x)) return '[circular]'; seen.add(x); }
          return x;
        }));
      }
      return JSON.stringify({ out, missing });
    })()`;
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    if (!r.result || r.result.exceptionDetails) throw new Error('Evaluation failed: ' + JSON.stringify(r).slice(0, 500));
    const { out, missing } = JSON.parse(r.result.result.value);
    return { data: out, missing };
  }

  // Content of the first page resource whose URL matches re. (Looked up in the page's resource list, not the debugger's
  // script list: a script with "//# sourceURL=" comments is listed there under its last such name, not its real URL.)
  async resourceSource(re) {
    await this.send('Page.enable');
    const tree = (await this.send('Page.getResourceTree')).result.frameTree;
    const find = (ft) => {
      const r = (ft.resources || []).find((x) => re.test(x.url));
      if (r) return { frameId: ft.frame.id, url: r.url };
      for (const ch of ft.childFrames || []) { const f = find(ch); if (f) return f; }
      return null;
    };
    const hit = find(tree);
    if (!hit) return null;
    const c = await this.send('Page.getResourceContent', hit);
    if (!c.result) return null;
    const source = c.result.base64Encoded ? Buffer.from(c.result.content, 'base64').toString('utf8') : c.result.content;
    return { url: redact(hit.url), source };
  }

  // Full page dump: resources, scripts and web storage. Session tokens are redacted from URLs and the page HTML.
  async dump(outDir) {
    const safeName = (u) => {
      let url; try { url = new URL(u); } catch { return 'other/' + u.replace(/[^A-Za-z0-9._-]/g, '_'); }
      let p = url.hostname + url.pathname;
      if (p.endsWith('/')) p += 'index.html';
      return p.replace(/[<>:"|?*]/g, '_');
    };
    await this.send('Page.enable');
    await this.send('Debugger.enable');
    await new Promise((r) => setTimeout(r, 1500));
    const manifest = [];
    const tree = (await this.send('Page.getResourceTree')).result.frameTree;
    const walk = async (ft) => {
      for (const r of [{ url: ft.frame.url, type: 'Document', mimeType: 'text/html' }, ...(ft.resources || [])]) {
        if (!/^https?:/.test(r.url)) continue;
        const c = await this.send('Page.getResourceContent', { frameId: ft.frame.id, url: r.url });
        const relPath = path.join('resources', safeName(r.url));
        if (c.result) {
          fs.mkdirSync(path.join(outDir, path.dirname(relPath)), { recursive: true });
          let buf = c.result.base64Encoded ? Buffer.from(c.result.content, 'base64') : Buffer.from(c.result.content);
          if (r.type === 'Document') buf = Buffer.from(redact(buf.toString()));
          fs.writeFileSync(path.join(outDir, relPath), buf);
        }
        manifest.push({ url: redact(r.url), type: r.type, mime: r.mimeType, saved: c.result ? relPath : null });
      }
      for (const ch of ft.childFrames || []) await walk(ch);
    };
    await walk(tree);
    for (const s of this.scripts) {
      if (s.url && /googleads|doubleclick/.test(s.url)) continue;
      const src = await this.send('Debugger.getScriptSource', { scriptId: s.scriptId });
      if (!src.result) continue;
      const relPath = path.join('scripts', s.url ? safeName(s.url) : `inline_${s.scriptId}.js`);
      fs.mkdirSync(path.join(outDir, path.dirname(relPath)), { recursive: true });
      fs.writeFileSync(path.join(outDir, relPath), src.result.scriptSource);
      manifest.push({ url: redact(s.url || ''), type: 'Script', saved: relPath });
    }
    const origin = new URL(tree.frame.url).origin;
    const storage = {};
    for (const isLocal of [true, false]) {
      const r = await this.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage: isLocal } });
      storage[isLocal ? 'localStorage' : 'sessionStorage'] = r.result ? r.result.entries : r.error;
    }
    fs.writeFileSync(path.join(outDir, 'storage.json'), JSON.stringify(storage, null, 2));
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest.length;
  }
}
