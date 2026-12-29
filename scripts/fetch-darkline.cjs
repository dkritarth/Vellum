// electron-builder beforePack hook: puts the pinned Darkline command-line tool
// for the platform being packaged in build/darkline/<platform>-<arch>, from
// where electron-builder.yml copies it into the app. To upgrade, change VERSION
// and copy the new checksums from the release's SHA256SUMS.
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const VERSION = '1.5.15'
const ASSETS = {
  'darwin-arm64': ['darwin-arm64', 'b2cca65e64f69e929beeef361b100c271e96030b2686ee5e4f3bfbde78711221'],
  // Statically linked, so it runs on any distribution.
  'linux-x64': ['linux-x64-musl', '1c5de9da3c2cbae3af64484d06c45d647964fb15a20b3c3a45b2cc602324959f'],
  'linux-arm64': ['linux-arm64-musl', '39c2ca87ffa194fe98d3b468d812e9378e0168bd5f8efeca2caf40a3ac0ae987'],
}
const ROOT = path.resolve(__dirname, '..', 'build', 'darkline')

function verify(bytes, expected, name) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) throw new Error(`${name}: SHA-256 is ${actual}, expected ${expected}`)
}

async function fetchDarkline(target, root = ROOT) {
  const asset = ASSETS[target]
  if (!asset) throw new Error(`No Darkline build is pinned for ${target}`)
  const name = `darkline-${VERSION}-${asset[0]}.tar.gz`
  const folder = path.join(root, target)
  // The archive is kept and checked every time; what it unpacks to is rebuilt.
  const archive = path.join(root, name)
  fs.mkdirSync(root, { recursive: true })
  if (!fs.existsSync(archive)) {
    const response = await fetch(`https://github.com/anomalyco/darkline/releases/download/v${VERSION}/${name}`)
    if (!response.ok) throw new Error(`${name}: download failed (${response.status})`)
    const bytes = Buffer.from(await response.arrayBuffer())
    verify(bytes, asset[1], name)
    fs.writeFileSync(archive, bytes)
  }
  verify(fs.readFileSync(archive), asset[1], name)
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder)
  execFileSync('tar', ['-xzf', archive, '-C', folder, 'darkline'])
  fs.chmodSync(path.join(folder, 'darkline'), 0o755)
  return path.join(folder, 'darkline')
}

exports.default = async function beforePack(context) {
  // electron-builder's Arch enum: 1 is x64, 3 is arm64.
  const arch = { 1: 'x64', 3: 'arm64' }[context.arch]
  await fetchDarkline(`${context.electronPlatformName}-${arch}`)
}
exports.fetchDarkline = fetchDarkline
