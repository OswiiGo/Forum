// Run after npm ci with Node.js 24 and Info-ZIP zip/unzip installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { build } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (file) => readFileSync(join(root, file), 'utf8');
const { name, version, engines, scripts } = JSON.parse(read('package.json'));
assert.equal(name, 'oswiigo-forum-free');
assert.match(version, /^\d+\.\d+\.\d+$/);
const release = 'OsWiiGo-Forum-' + version;
const archive = release + '.zip';
const outputDir = process.argv[2] ? resolve(process.argv[2]) : join(root, 'release');
const stage = mkdtempSync(join(tmpdir(), 'oswiigo-free-'));
const app = join(stage, release);
const files = [];

// Only explicitly selected files enter the archive. Ignore working-copy data, env files and prior builds.
function add(file, data) {
  if (typeof data === 'string') {
    const forbidden = /sourceMappingURL|sourceURL=|BEGIN [^-\n]*PRIVATE KEY|\/api\/demo|X-Demo-Tab/;
    assert(!forbidden.test(data) && !data.includes(root), 'Unexpected development material in ' + file);
  }
  const target = join(app, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data, { flag: 'wx' });
  // Normalize file permissions and times even when the builder uses a restrictive umask.
  chmodSync(target, 0o644);
  const stamp = new Date('2000-01-01T00:00:00Z');
  utimesSync(target, stamp, stamp);
  files.push(release + '/' + file);
}

async function client() {
  for (const file of ['favicon.svg', 'fonts/dm-sans-OFL.txt', 'fonts/sora-OFL.txt']) {
    add('dist/' + file, read('public/' + file));
  }
  for (const family of ['dm-sans', 'sora']) {
    const path = 'fonts/' + family + '-latin.woff2';
    const font = readFileSync(join(root, 'public', path));
    assert.equal(font.subarray(0, 4).toString(), 'wOF2');
    add('dist/' + path, font);
  }
  const outDir = join(stage, 'ui');
  process.env.NODE_ENV = 'production';
  await build({
    root,
    mode: 'production',
    envDir: false,
    publicDir: join(app, 'dist'),
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      copyPublicDir: false,
      minify: true,
      cssMinify: true,
      sourcemap: false,
    },
  });
  add('dist/index.html', readFileSync(join(outDir, 'index.html'), 'utf8'));
  const assets = readdirSync(join(outDir, 'assets'), { withFileTypes: true });
  assert(assets.some((f) => f.name.endsWith('.js')) && assets.some((f) => f.name.endsWith('.css')));
  for (const file of assets) {
    assert(file.isFile() && /^(?:index|Console)-[\w-]+\.(js|css)$/.test(file.name), 'Unexpected asset');
    add('dist/assets/' + file.name, readFileSync(join(outDir, 'assets', file.name), 'utf8'));
  }
}

async function backend(file) {
  // Keep workers at their original paths. The SQL drivers load only inside the database worker.
  const drivers = file === 'database-worker';
  const path = 'server/' + file + '.mjs';
  const bundle = await rolldown({
    input: join(root, path),
    platform: 'node',
    external: drivers ? ['pg-native'] : [],
  });
  try {
    const { output } = await bundle.generate({
      format: 'esm',
      codeSplitting: false,
      minify: true,
      sourcemap: false,
      comments: false,
    });
    assert.equal(output.length, 1);
    const [entry] = output;
    assert(entry.isEntry && !entry.map && !entry.dynamicImports.length);
    // Optional native bindings and diagnostic formatting are not required by the JS drivers.
    const optional = drivers ? ['pg-native', 'cardinal'] : [];
    assert(entry.imports.every((dependency) => isBuiltin(dependency) || optional.includes(dependency)));
    if (file === 'index')
      assert(entry.code.includes('import.meta.url') && entry.code.includes('process.argv[1]'));
    add(path, entry.code);
    execFileSync(process.execPath, ['--check', join(app, path)]);
  } finally {
    await bundle.close();
  }
}

function notices() {
  let text = read('THIRD-PARTY-NOTICES.md');
  for (const [dir, pkg] of Object.entries(JSON.parse(read('package-lock.json')).packages)) {
    if (!dir || pkg.dev || dir.startsWith('node_modules/@types/') || dir === 'node_modules/undici-types')
      continue;
    assert(/^node_modules\/[\w.-]+$/.test(dir));
    const file = readdirSync(join(root, dir)).find((f) => /^license(\.md|\.txt)?$/i.test(f));
    const license = file ? read(dir + '/' + file) : read(dir + '/README.md').split(/## license\s+/i)[1];
    assert(license && license.length > 100, dir + ' has no license');
    text += '\n## ' + dir.slice(13) + ' ' + pkg.version + '\n\n' + license.trim() + '\n';
  }
  return text;
}

function runtime() {
  const manifest = {
    name,
    version,
    private: true,
    type: 'module',
    engines,
    scripts: { start: scripts.start },
  };
  add('package.json', JSON.stringify(manifest, null, 2) + '\n');
  const compose = read('compose.yaml').replace(
    /    build:\n      context: \.\n      target: [^\n]*/,
    '    build: .',
  );
  assert(compose.includes('    build: .\n') && compose.includes('forum-data:/app/data'));
  assert(!/^\s+(?:\w*SECRET\w*|\w*KEY\w*|\w*TOKEN\w*): (?!["']?\$\{\w+:-\}["']?$)/m.test(compose));
  add('compose.yaml', compose);
  add(
    'Dockerfile',
    [
      'FROM node:24-alpine',
      'WORKDIR /app',
      'ENV NODE_ENV=production HOST=0.0.0.0 PORT=4180 DATA_DIR=/app/data',
      'RUN mkdir -p /app/data && chown node:node /app/data && chmod 0700 /app/data',
      'COPY server/index.mjs server/database-worker.mjs server/read-worker.mjs ./server/',
      'COPY dist ./dist',
      'USER node',
      'EXPOSE 4180',
      'HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch(\'http://127.0.0.1:4180/api/health\').then(r=>r.json()).then(v=>process.exit(v.ok?0:1)).catch(()=>process.exit(1))"]',
      'CMD ["node", "server/index.mjs"]',
      '',
    ].join('\n'),
  );
  add(
    '.dockerignore',
    '**\n!server/\n!server/index.mjs\n!server/database-worker.mjs\n!server/read-worker.mjs\n!dist/\n!dist/**\n**/.env*\n**/.DS_Store\n',
  );
  add('THIRD-PARTY-NOTICES.md', notices());
  add('DATABASES.md', read('docs/DATABASES.md'));
  add('README.md', instructions());
}

function instructions() {
  return `# OsWiiGo Forum ${version} · Free Edition

This package includes the built application and SQLite, PostgreSQL and MySQL support. No dependency installation or compilation is needed.

## New installation

Extract the full archive into a new directory. Choose one method.

- **Node.js 24 or later** — In the directory containing package.json, run **npm start**. The data directory defaults to ./data. Stop the service with Ctrl+C.
- **Docker Compose** — Run **docker compose -p oswiigo-forum-free up -d --build**. Docker needs the node:24-alpine image. Data lives in a named volume mounted at /app/data. If prompted, read the setup token privately with **docker compose -p oswiigo-forum-free exec forum cat /app/data/setup-token**.

Visit http://127.0.0.1:4180/ to create the administrator and choose a database. Open /console for administration. Keep setup private. Before exposing the forum, configure a reverse proxy with HTTPS, set PUBLIC_ORIGIN and restart the service. See [database setup and backups](DATABASES.md).

## Existing installation

Stop the service before upgrading. Back up the complete data directory, configuration and matching database together. Extract the new version into a separate folder. Reuse the same absolute DATA_DIR and database. With Docker Compose, retain the original project name and volume. Keep the same database engine. If a setup wizard appears, stop and check the data mount. Never initialize over an existing community. See [the upgrade guide](DATABASES.md#upgrade-from-a-github-installation).

## 中文安装指南

这是免费版，含 SQLite、PostgreSQL 和 MySQL 支持。完整解压后，在含 package.json 的目录使用 Node.js 24 或更高版本执行 **npm start**，无需安装依赖或编译。也可用上方 Docker Compose 命令启动。请只选择一种启动方式。访问 http://127.0.0.1:4180/ 完成安装，创建管理员后进入 /console 管理论坛。

已有站点请先停服，完整备份数据库、配置和数据目录，将新版解压至新目录，沿用原数据库、DATA_DIR 绝对路径或已有 Docker 项目名和数据卷。若看到全新安装向导，请立即停服检查挂载。详见 [升级指南](DATABASES.md)。

## Use and attribution

For noncommercial use. Retain the footer credit and link. See the [terms](https://oswiigo.com/terms.html), [third-party notices](THIRD-PARTY-NOTICES.md) and font licenses in dist/fonts/.
`;
}

try {
  await client();
  for (const file of ['index', 'read-worker', 'database-worker']) await backend(file);
  runtime();
  const options = { cwd: stage, env: { PATH: process.env.PATH, TZ: 'UTC', COPYFILE_DISABLE: '1' } };
  execFileSync('zip', ['-X', '-9', '-q', archive, ...files.sort()], options);
  execFileSync('unzip', ['-tq', archive], options);
  assert.deepEqual(execFileSync('unzip', ['-Z1', archive], options).toString().trim().split('\n'), files);
  const zip = join(stage, archive);
  const checksum = createHash('sha256').update(readFileSync(zip)).digest('hex') + '  ' + archive + '\n';
  mkdirSync(outputDir, { recursive: true });
  copyFileSync(zip, join(outputDir, archive));
  writeFileSync(join(outputDir, archive + '.sha256'), checksum);
  console.log(checksum.trim());
} finally {
  rmSync(stage, { recursive: true, force: true });
}
