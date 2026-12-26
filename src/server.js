import fs from 'node:fs';
import path from 'node:path';
import { createServer, build as viteBuild } from 'vite';
import { FRAMEWORK, loadConfig, generate, findWidgets } from './site.js';

// macOS disks are case-insensitive but Vite is not: allow both the path as typed by the
// user and the real one (e.g. ~/Documents/misc and ~/Documents/MIsc)
const variants = (p) => [...new Set([p, fs.realpathSync.native(p)])];

// Vite configuration shared by dev and build: the root is the generated folder,
// the project's widgets import 'texweb/client' and the framework's dependencies.
// The dev server has the 'vite' cache for itself: another Vite on the same folder would delete
// the dependencies it is serving, and its widgets would stop loading
function viteConfig(root, cfg, { server, plugins = [], cache = 'vite', ...extra } = {}) {
  return {
    root: cfg.siteDir,
    base: './',
    configFile: false,
    cacheDir: path.join(cfg.cacheDir, cache), // no stray .vite/ in the notes folder
    logLevel: 'warn',
    appType: 'mpa',
    resolve: { alias: { 'texweb/client': path.join(FRAMEWORK, 'client', 'index.js') } },
    server: { fs: { allow: [...variants(root), ...variants(FRAMEWORK)] }, ...server },
    plugins: [frameworkDeps(), ...plugins],
    ...extra,
  };
}

// the sources are texweb's business: it regenerates the site and only then tells the page.
// Without this Vite would reload the page by itself as soon as a widget changes,
// before the site is regenerated
function quietSources(isSource) {
  return {
    name: 'texweb:quiet-sources',
    hotUpdate({ file }) {
      if (isSource(path.normalize(file))) return [];
    },
  };
}

// notes projects have no node_modules: widget dependencies (katex, three, ...)
// are resolved from the framework's
function frameworkDeps() {
  const anchor = path.join(FRAMEWORK, 'client', 'index.js');
  return {
    name: 'texweb:deps',
    enforce: 'pre',
    async resolveId(id, importer, opts) {
      if (!importer || id.startsWith('.') || id.startsWith('/') || id.startsWith('\0') || id.includes(':')) return null;
      if (importer.startsWith(FRAMEWORK)) return null;
      const own = await this.resolve(id, importer, { ...opts, skipSelf: true });
      if (own) return own;
      return this.resolve(id, anchor, { ...opts, skipSelf: true });
    },
  };
}

function report(result, root) {
  const { diag, pages, ms } = result;
  const out = diag.format();
  if (out) console.log(out);
  const e = diag.errors.length, w = diag.items.length - e;
  console.log(`  ${pages.length} pages in ${ms} ms${e || w ? ` · ${e} errors, ${w} warnings` : ''}`);
}

// a model or a video saved again by the program that makes it
const isMedia = (f) => /\.(glb|gltf|mp4|webm|mov)$/i.test(f);

export async function dev(root, { port = 5180, overrides = {} } = {}) {
  root = path.resolve(root);
  let cfg = await loadConfig(root, overrides);
  fs.mkdirSync(cfg.siteDir, { recursive: true });

  // regenerate when a .tex, a .bib, the configuration or a widget changes
  const watched = (f) => !f.startsWith(cfg.cacheDir) && !f.includes(`${path.sep}node_modules${path.sep}`)
    && (/\.(tex|bib|sty)$/.test(f) || (isMedia(f) && !f.startsWith(cfg.outDir)) || f.endsWith('texweb.config.js') || f.startsWith(cfg.widgetsDir) || f === cfg.pdfFile);
  // the generated site is not watched: texweb writes it, and tells the page when it is complete
  const generated = variants(cfg.cacheDir);
  const isGenerated = (f) => generated.some((d) => f === d || f.startsWith(d + path.sep));
  const server = await createServer(viteConfig(root, cfg, {
    server: { port, watch: { ignored: [isGenerated] } },
    plugins: [quietSources(watched)],
  }));

  const entry = () => { try { return fs.readFileSync(path.join(cfg.siteDir, 'entry.js'), 'utf8'); } catch { return null; } };
  const regen = async () => {
    server.moduleGraph.invalidateAll();
    try {
      report(await generate(root, cfg, server, { dev: true }), root);
      return true;
    } catch (e) {
      console.error(`  generation failed: ${e.stack ?? e}`);
      return false;
    } finally {
      // what the browser loaded during the generation must be read again
      server.moduleGraph.invalidateAll();
    }
  };
  // listen first, then generate: loading widgets that import CSS needs a running server
  await server.listen();
  await regen();
  const url = server.resolvedUrls.local[0];
  console.log(`\n  texweb ready at ${url}\n`);

  // Saves that arrive during a generation are collected and generated right after it;
  // the page is told only at the end, when every file is written. It swaps in the new
  // content without reloading (client/live.js); it reloads only when the code of a widget
  // has changed, because a module already loaded cannot be replaced.
  let timer = null, running = false, reload = false;
  const changed = new Set();
  const flush = async () => {
    if (running || !changed.size) return;
    running = true;
    const files = [...changed];
    changed.clear();
    for (const f of files) console.log(`  changed ${path.relative(root, f)}`);
    let ok = false;
    try {
      if (files.some((f) => f.endsWith('texweb.config.js'))) cfg = await loadConfig(root, overrides);
      reload ||= files.some((f) => f.startsWith(cfg.widgetsDir) || isMedia(f));
      const before = entry();
      ok = await regen();
      reload ||= entry() !== before;
    } catch (e) {
      console.error(`  texweb.config.js: ${e.message ?? e}`);
    } finally {
      running = false;
    }
    if (changed.size) {
      clearTimeout(timer);
      timer = setTimeout(flush, 80);
      return;
    }
    if (ok) server.ws.send({ type: 'custom', event: 'texweb:update', data: { reload } });
    reload = false;
  };
  server.watcher.add(root);
  server.watcher.on('all', (_event, file) => {
    if (!watched(file)) return;
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(flush, 80);
  });
  return server;
}

export async function build(root, { force = false, overrides = {} } = {}) {
  root = path.resolve(root);
  const cfg = await loadConfig(root, overrides);
  fs.mkdirSync(cfg.siteDir, { recursive: true });
  // a server without HTTP, only to load the widget definitions
  const loader = await createServer(viteConfig(root, cfg, { cache: 'vite-build', server: { middlewareMode: true, hmr: false }, appType: 'custom' }));
  const result = await generate(root, cfg, loader, { dev: false });
  await loader.close();
  report(result, root);
  if (result.diag.errors.length && !force) {
    console.error('\n  build stopped because of the errors above (use --force to ignore them)');
    process.exitCode = 1;
    return;
  }
  const input = Object.fromEntries(fs.readdirSync(cfg.siteDir).filter((f) => f.endsWith('.html')).map((f) => [f.replace(/\.html$/, ''), path.join(cfg.siteDir, f)]));
  await viteBuild(viteConfig(root, cfg, {
    cache: 'vite-build',
    // the largest file is the 3D viewer, loaded only by the pages with a model
    build: { outDir: cfg.outDir, emptyOutDir: true, chunkSizeWarningLimit: 800, rollupOptions: { input } },
  }));
  // Vite copies only what the pages import: the PDF is only linked, and models are loaded by JavaScript
  for (const f of result.assets) {
    fs.mkdirSync(path.dirname(path.join(cfg.outDir, f)), { recursive: true });
    fs.copyFileSync(path.join(cfg.siteDir, f), path.join(cfg.outDir, f));
  }
  if (result.pdf) fs.copyFileSync(path.join(cfg.siteDir, result.pdf), path.join(cfg.outDir, result.pdf));
  console.log(`  site ready in ${path.relative(process.cwd(), cfg.outDir) || cfg.outDir}`);
}

// checks the sources against the dialect without writing anything: useful on an existing project
export async function check(root) {
  root = path.resolve(root);
  const cfg = await loadConfig(root);
  const hasWidgets = findWidgets(cfg.widgetsDir).length > 0;
  const loader = hasWidgets
    ? await createServer(viteConfig(root, cfg, { cache: 'vite-check', root, server: { middlewareMode: true, hmr: false }, appType: 'custom' }))
    : null;
  const result = await generate(root, cfg, loader, { check: true });
  await loader?.close();
  report(result, root);
  console.log(`  ${result.tikz} TikZ figures to compile, ${result.widgets.size} widgets`);
  if (result.diag.errors.length) process.exitCode = 1;
}
