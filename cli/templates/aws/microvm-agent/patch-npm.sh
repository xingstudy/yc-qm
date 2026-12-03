#!/bin/sh
set -eu

npm install --global --ignore-scripts npm@12.0.2
hash -r
npm install --prefix /tmp/npm-fixes --ignore-scripts --omit=dev \
  brace-expansion@5.0.12 ip-address@10.7.5 http-cache-semantics@4.3.0 undici@6.29.1 \
  glob@14.0.7 minimatch@11.0.10 path-scurry@3.0.0 \
  @isaacs/nonrecursive-glob-match@1.1.0 postcss-selector-parser@7.1.6 tar@8.0.2
npm_site="$(npm root -g)/npm/node_modules"
for name in brace-expansion ip-address http-cache-semantics undici glob minimatch path-scurry @isaacs/nonrecursive-glob-match postcss-selector-parser tar; do
  rm -rf "$npm_site/$name"
  mkdir -p "$(dirname "$npm_site/$name")"
  cp -a "/tmp/npm-fixes/node_modules/$name" "$npm_site/$name"
done
NPM_SITE="$npm_site" node -e 'for (const [name, version] of Object.entries({"brace-expansion":"5.0.12","ip-address":"10.7.5","http-cache-semantics":"4.3.0",undici:"6.29.1",glob:"14.0.7",minimatch:"11.0.10","path-scurry":"3.0.0","postcss-selector-parser":"7.1.6","@isaacs/nonrecursive-glob-match":"1.1.0",tar:"8.0.2"})) { const installed = require(`${process.env.NPM_SITE}/${name}/package.json`).version; if (installed !== version) throw new Error(`${name}: ${installed}`); }'
NPM_ROOT="${npm_site%/node_modules}" node <<'JS'
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { createRequire } = require('node:module')

const globRequire = createRequire(join(process.env.NPM_ROOT, 'node_modules/glob/package.json'))
const { version } = globRequire('minimatch/package.json')
if (version !== '11.0.10') throw new Error('Unexpected minimatch version in npm glob: ' + version)

function update(relativePath, original, replacement) {
  const path = join(process.env.NPM_ROOT, relativePath)
  const source = readFileSync(path, 'utf8')
  if (!(typeof original === 'string' ? source.includes(original) : original.test(source))) throw new Error('Unexpected npm source in ' + relativePath)
  writeFileSync(path, source.replace(original, replacement))
}

update('node_modules/pacote/lib/dir.js',
  'const source = tar.c(options, files)',
  "const source = require('node:stream').Readable.fromWeb(tar.create(options, files))")
update('node_modules/pacote/lib/dir.js',
  /    options\.onWriteEntry = \(entry\) => \{[\s\S]*?entry\.stat\.nlink = 1/,
  '    const setMode = options.onWriteEntry\n' +
  '    options.onWriteEntry = (entry) => {\n' +
  '      setMode(entry)\n' +
  "      if (entry.path === 'package.json') {\n" +
  '        entry.body = Buffer.from(stripped)\n' +
  '        entry.size = size\n' +
  '        entry.nlink = 1')
update('node_modules/pacote/lib/util/tar-create-options.js',
  /filter: \(path, stat\) => \{\n    if \(isPackageBin\(manifest, path\)\) \{\n      stat\.mode \|= 0o111\n    \}\n    return true/,
  'onWriteEntry: entry => {\n' +
  '    if (isPackageBin(manifest, entry.path)) {\n' +
  '      entry.mode |= 0o111\n' +
  '    }')

update('node_modules/pacote/lib/fetcher.js',
  /  #extract \(dest, tarball\) \{[\s\S]*?\n  \}\n/,
  '  async #extract (dest, tarball) {\n' +
  '    try {\n' +
  '      await tar.extract({ ...this.#tarxOptions({ cwd: dest }), input: tarball })\n' +
  '    } catch (er) {\n' +
  "      log.warn('tar', er.message)\n" +
  "      log.silly('tar', er)\n" +
  '      throw er\n' +
  '    }\n' +
  '    return {\n' +
  '      resolved: this.resolved,\n' +
  '      integrity: this.integrity && String(this.integrity),\n' +
  '      from: this.from,\n' +
  '    }\n' +
  '  }\n')

update('lib/utils/tar.js',
  '  const stream = tar.t({\n    onentry (entry) {',
  '  await tar.list({\n    input: tarball,\n    onEntry (entry) {')
update('lib/utils/tar.js', '\n  stream.end(tarball)\n', '\n')

update('lib/commands/stage/download.js',
  /    const stream = tar\.t\(\{[\s\S]*?    stream\.end\(tarballData\)/,
  '    await tar.list({\n' +
  '      input: tarballData,\n' +
  '      async onEntry (entry) {\n' +
  "        if (entry.path === 'package/package.json') {\n" +
  '          manifestJson = JSON.parse(await entry.text())\n' +
  '        }\n' +
  '      },\n' +
  '    })')

update('node_modules/libnpmdiff/lib/tarball.js',
  'tar.c(tarCreateOptions(manifest), files).concat()',
  "require('node:stream/consumers').buffer(tar.create(tarCreateOptions(manifest), files))")
update('node_modules/libnpmdiff/lib/untar.js',
  'const untar = ({ files, refs }, { filterFiles, item, prefix }) => {\n  tar.list({\n    filter: (path, entry) => {',
  'const untar = async ({ files, refs }, { filterFiles, item, prefix }) => {\n' +
  '  await tar.list({\n' +
  '    input: item,\n' +
  '    async onEntry (entry) {\n' +
  '      const { path } = entry')
update('node_modules/libnpmdiff/lib/untar.js', 'content = entry.concat()', 'content = Buffer.from(await entry.bytes())')
update('node_modules/libnpmdiff/lib/untar.js', /    \.on\('error',[\s\S]*?\.end\(item\)\n/, '')
update('node_modules/libnpmdiff/lib/untar.js', '    untar({', '    await untar({')

update('node_modules/node-gyp/lib/install.js',
  '              tar.extract({\n                strip: 1,',
  '              input => tar.extract({\n                input,\n                strip: 1,')
JS

smoke_dir="$(mktemp -d)"
trap 'rm -rf "$smoke_dir"' EXIT
(
  cd "$smoke_dir"
  mkdir fixture
  printf '%s\n' '{"name":"qm-npm-archive-smoke","version":"1.0.0","bin":"cli.js","patchedDependencies":{}}' > fixture/package.json
  printf '%s\n' '#!/usr/bin/env node' > fixture/cli.js
  npm pack ./fixture
  npm install --prefix ./installed --ignore-scripts --no-audit --no-fund ./qm-npm-archive-smoke-1.0.0.tgz
  test -x installed/node_modules/qm-npm-archive-smoke/cli.js
  node -e 'const { readFileSync } = require("node:fs"); const installed = "./installed/node_modules/qm-npm-archive-smoke"; if (!readFileSync(installed + "/cli.js").equals(readFileSync("./fixture/cli.js")) || "patchedDependencies" in require(installed + "/package.json")) process.exit(1)'
)
npm --version
npx --version
rm -rf /tmp/npm-fixes /root/.npm
