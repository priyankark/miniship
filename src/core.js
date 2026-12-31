import fs from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { join, basename, resolve } from 'node:path'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'

export const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
export const optional = (file) => (fs.existsSync(file) ? json(file) : {})
export function save(file, value) {
  const tmp = file + '.' + randomBytes(6).toString('hex')
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  fs.renameSync(tmp, file)
}
export function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}
export function assert(ok, msg) {
  if (!ok) throw Error(msg)
}
export function one(files, name) {
  assert(
    files.length === 1,
    'Expected one ' + name + ', found ' + files.length + '. ' + files.join(', '),
  )
  return files[0]
}
export function files(dir, suffix) {
  return fs
    .readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(suffix))
    .map((f) => join(dir, f))
}
export function inspect(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return r.status === 0 ? r.stdout.trim() : null
}
export async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export function project(root) {
  root = fs.realpathSync(root)
  assert(
    fs.existsSync(join(root, 'package.json')),
    'Run inside an app directory or use --project DIR.',
  )
  const pkg = json(join(root, 'package.json'))
  const id =
    basename(root).replace(/[^A-Za-z0-9_-]/g, '-') +
    '-' +
    createHash('sha256').update(root).digest('hex').slice(0, 10)
  const home = resolve(process.env.MINISHIP_HOME || join(homedir(), '.local/share/miniship'))
  assert(!home.startsWith(root + '/') && home !== root, 'Keep MINISHIP_HOME outside the project.')
  const dir = join(home, 'apps', id)
  const config = join(dir, 'config.json')
  const settings = optional(config)
  const vars = join(dir, 'build.env')
  const env = fs.existsSync(vars) ? parseEnv(fs.readFileSync(vars, 'utf8')) : {}
  const app = optional(join(root, 'app.json')).expo || {}
  const eas = optional(join(root, 'eas.json'))
  return { root, dir, config, pkg, eas, app, settings, env, runs: join(dir, 'runs') }
}

export function profile(build = {}, name, chain = []) {
  if (!Object.hasOwn(build, name)) throw Error('Unknown eas.json build profile: ' + name)
  assert(!chain.includes(name), 'Cycle in eas.json profile inheritance')
  const { extends: parent, ...current } = build[name]
  const base = parent ? profile(build, parent, [...chain, name]) : {}
  const result = { ...base, ...current }
  for (const key of ['android', 'ios', 'env']) {
    result[key] = { ...base[key], ...current[key] }
    if (key !== 'env') result[key].env = { ...base[key]?.env, ...current[key]?.env }
  }
  return result
}
export function plan(p, platform, o = {}) {
  assert(['ios', 'android'].includes(platform), 'Choose ios or android.')
  const build = p.eas.build
  const name = o.profile || 'production'
  const profileData = profile(build || { production: {} }, name)
  const native = profileData[platform] || {}
  const cfg = { ...profileData, ...native }
  const env = { ...profileData.env, ...native.env, ...p.env }
  const preview = !!o.preview
  const simulator = platform === 'ios' && (preview || !!cfg.simulator)
  assert(
    !cfg.distribution || ['internal', 'store'].includes(cfg.distribution),
    'Unsupported distribution.',
  )
  assert(
    !cfg.buildType || ['apk', 'app-bundle'].includes(cfg.buildType),
    'Unsupported Android build type.',
  )
  const internal = cfg.distribution === 'internal'
  const flight = o['testflight-internal']
  assert(
    !flight || (platform === 'ios' && !internal && !simulator),
    'Internal TestFlight requires a device iOS store profile without --preview.',
  )
  const format =
    platform === 'android'
      ? preview || cfg.buildType === 'apk' || (!cfg.buildType && internal)
        ? 'apk'
        : 'aab'
      : simulator
        ? 'app'
        : flight
          ? 'xcarchive.zip'
          : 'ipa'
  const unsupported = [
    'developmentClient',
    'config',
    'gradleCommand',
    'channel',
    'prebuildCommand',
    'applicationArchivePath',
    'schemeBuildConfiguration',
  ]
  for (const k of unsupported)
    assert(!cfg[k], k + ' is unsupported. Use a standalone local Release profile.')
  assert(
    !cfg.buildConfiguration || cfg.buildConfiguration === 'Release',
    'Only Release build configurations are supported.',
  )
  assert(
    !cfg.environment || Object.keys(p.env).length,
    'Provide local variables in ' +
      join(p.dir, 'build.env') +
      ' for EAS environment ' +
      cfg.environment,
  )
  const auto = cfg.autoIncrement
  assert(
    !auto || [true, platform === 'ios' ? 'buildNumber' : 'versionCode'].includes(auto),
    'Only integer build number auto-increment is supported.',
  )
  const expected =
    p.settings[platform]?.appId ||
    p.app[platform]?.[platform === 'ios' ? 'bundleIdentifier' : 'package']
  return {
    platform,
    name,
    env,
    format,
    expected,
    auto: !!auto && !preview && !simulator,
    preview,
    scheme: native.scheme || p.settings.ios?.scheme,
    method: internal ? 'release-testing' : 'app-store-connect',
    store: !internal && !preview && ['aab', 'ipa', 'xcarchive.zip'].includes(format),
  }
}
export function numberFor(dir, platform, value, auto) {
  const file = join(dir, platform + '-number.json')
  const last = optional(file).number || 0
  if (value === undefined && !auto) return
  assert(
    value !== undefined || last,
    'Seed local numbering with --number NEXT using a number above the last store or EAS build.',
  )
  assert(value === undefined || /^\d+$/.test(value), 'Expected a positive integer build number.')
  const n = value === undefined ? last + 1 : Number(value)
  assert(
    Number.isInteger(n) && n > 0 && n <= 2100000000,
    'Expected a positive integer build number up to 2100000000.',
  )
  if (n > last) save(file, { number: n })
  return n
}
export function lock(dir) {
  const path = join(mkdir(dir), 'busy')
  try {
    fs.writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    throw Error(
      'Operation locked by PID ' + fs.readFileSync(path, 'utf8') + '. If it exited, remove ' + path,
    )
  }
  return () => fs.rmSync(path, { force: true })
}

export function runner(log, environment = {}, report = console.log) {
  const base = {
    ...process.env,
    CI: '1',
    EXPO_NO_TELEMETRY: '1',
    COCOAPODS_DISABLE_STATS: 'true',
    NODE_ENV: 'production',
    ...environment,
  }
  for (const key of Object.keys(base))
    if (/^(MINISHIP_|GOOGLE_APPLICATION_CREDENTIALS|ASC_|EXPO_TOKEN$)/.test(key)) delete base[key]
  const secrets = Object.values(environment).filter((v) => typeof v === 'string' && v.length > 5)
  return (cmd, args, { cwd, env = {}, label = basename(cmd), capture = false } = {}) =>
    new Promise((ok, fail) => {
      const sensitive = [...secrets, env.MS_STORE, env.MS_KEY].filter(Boolean)
      const scrub = (s) => sensitive.reduce((line, v) => line.replaceAll(v, '[redacted]'), s)
      report('  • ' + label)
      if (log) fs.appendFileSync(log, '\n# ' + label + '\n')
      const child = spawn(cmd, args, {
        cwd,
        env: { ...base, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const start = Date.now()
      const progress = setInterval(
        () =>
          report('    ' + label + ' · ' + Math.floor((Date.now() - start) / 1000) + 's elapsed'),
        30000,
      )
      progress.unref()
      function cancel() {
        child.kill('SIGTERM')
      }
      process.once('SIGINT', cancel)
      process.once('SIGTERM', cancel)
      child.once('close', () => {
        clearInterval(progress)
        process.removeListener('SIGINT', cancel)
        process.removeListener('SIGTERM', cancel)
      })
      let out = '',
        tail = ''
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8')
        let pending = ''
        function flush(s) {
          const clean = scrub(s)
          if (log && !capture) fs.appendFileSync(log, clean)
          tail = (tail + clean).slice(-3600)
        }
        stream.on('data', (s) => {
          if (capture && stream === child.stdout) out += s
          pending += s
          const idx = pending.lastIndexOf('\n') + 1
          if (idx) {
            flush(pending.slice(0, idx))
            pending = pending.slice(idx)
          }
        })
        stream.on('end', () => flush(pending))
      }
      child.on('error', fail)
      child.on('close', (code, signal) =>
        code === 0
          ? ok(out.trim())
          : fail(Error(label + ' failed (' + (signal || code) + ')\n' + tail)),
      )
    })
}
