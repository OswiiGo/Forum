// Run after npm ci with Node.js 24, Go 1.26+ and Info-ZIP zip/unzip installed.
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
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (file) => readFileSync(join(root, file), 'utf8');
const { name, version } = JSON.parse(read('package.json'));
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
  chmodSync(target, file === 'start.sh' || file.startsWith('bin/') ? 0o755 : 0o644);
  const stamp = new Date('2000-01-01T00:00:00Z');
  utimesSync(target, stamp, stamp);
  files.push(file);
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
  add('install.html', readFileSync(join(outDir, 'install.html'), 'utf8'));
  add('dist/index.html', readFileSync(join(outDir, 'index.html'), 'utf8'));
  const assets = readdirSync(join(outDir, 'assets'), { withFileTypes: true });
  assert(assets.some((f) => f.name.endsWith('.js')) && assets.some((f) => f.name.endsWith('.css')));
  for (const file of assets) {
    assert(file.isFile() && /^(?:index|main|Console)-[\w-]+\.(js|css)$/.test(file.name), 'Unexpected asset');
    add('dist/assets/' + file.name, readFileSync(join(outDir, 'assets', file.name), 'utf8'));
  }
}

function go(args, arch = 'amd64') {
  return execFileSync('go', args, {
    cwd: join(root, 'backend'),
    encoding: 'utf8',
    env: { ...process.env, GOOS: 'linux', GOARCH: arch, CGO_ENABLED: '0', GOWORK: 'off', GOFLAGS: '' },
  }).trim();
}

function binaries() {
  for (const arch of ['amd64', 'arm64']) {
    const target = join(stage, 'oswiigo-' + arch);
    go(['build', '-mod=readonly', '-buildvcs=false', '-trimpath', '-ldflags=-s -w -buildid=', '-o', target, '.'], arch);
    const binary = readFileSync(target);
    assert.equal(binary.toString('hex', 0, 4), '7f454c46');
    assert.equal(binary.readUInt16LE(18), arch === 'amd64' ? 62 : 183);
    assert(!binary.includes(root));
    add('bin/oswiigo-linux-' + arch, binary);
  }
}

function notices() {
  let text = read('THIRD-PARTY-NOTICES.md');
  text += '\n## Go runtime and standard library\n\n' + readFileSync(join(go(['env', 'GOROOT']), 'LICENSE'), 'utf8');
  const modules = new Map();
  for (const arch of ['amd64', 'arm64']) {
    const template = '{{if .Module}}{{.Module.Path}}|{{.Module.Version}}|{{.Module.Dir}}{{end}}';
    for (const item of go(['list', '-mod=readonly', '-deps', '-f', template, '.'], arch).split('\n')) {
      const [pkg, ver, dir] = item.split('|');
      if (ver) modules.set(pkg + ' ' + ver, dir);
    }
  }
  for (const pkg of [...modules.keys()].sort()) {
    const dir = modules.get(pkg);
    const licenses = readdirSync(dir).filter(f => /^licen[sc]e/i.test(f)).sort();
    assert(licenses.length > 0, 'Missing license for ' + pkg);
    for (const f of licenses) {
      text += '\n## ' + pkg + ' · ' + f + '\n\n' + readFileSync(join(dir, f), 'utf8').trim() + '\n';
    }
  }
  return text;
}

try {
  await client();
  binaries();
  add('start.sh', read('scripts/start.sh'));
  add('Dockerfile', read('scripts/runtime.Dockerfile'));
  add('.dockerignore', '**\n!bin/\n!bin/oswiigo-linux-*\n!start.sh\n!install.html\n!dist/\n!dist/**\n');
  add('README.md', read('docs/INSTALL.md'));
  add('THIRD-PARTY-NOTICES.md', notices());
  for (const file of ['compose.yaml', '.env.example', 'docs/DATABASES.md']) add(file, read(file));
  files.sort();
  const zip = join(stage, archive);
  const env = { ...process.env, TZ: 'UTC', ZIPOPT: '', UNZIP: '' };
  execFileSync('zip', ['-X', '-q', '-9', zip, ...files], { cwd: app, env });
  execFileSync('unzip', ['-tq', zip], { env });
  const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8', env }).trim().split('\n');
  assert.deepEqual(entries, files);
  assert(entries.includes('install.html') && !entries.includes('dist/install.html'));
  const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
  mkdirSync(outputDir, { recursive: true });
  copyFileSync(zip, join(outputDir, archive));
  writeFileSync(join(outputDir, archive + '.sha256'), digest + '  ' + archive + '\n');
  console.log(name, digest, archive);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
