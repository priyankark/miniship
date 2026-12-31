#!/usr/bin/env node
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { project, plan, assert, inspect, lock, mkdir, optional, runner } from './core.js'
import { build } from './build.js'
import { generateKey, sdkTools, keySettings } from './android.js'
import { smoke } from './smoke.js'
import * as flows from './journeys.js'
import { terminal, openReview } from './report.js'
import { submit } from './submit.js'

process.umask(0o077)
const help =
  'MiniShip · local React Native releases\n\n' +
  [
    'miniship                              Interactive journey runner (TTY)',
    'miniship journeys [--init]            Read player goals or create a starter journey',
    'miniship check [NAME]                 Test all journeys or one ID on a fresh preview',
    '  --platform ios|android              Default ios, inferred with --build ID',
    '  --build ID                          Reuse a specific local preview for iteration',
    '  --serial DEVICE                     Simulator UDID or Android emulator serial',
    'miniship review [RUN]                 Open the local report (or --json)',
    'miniship accept RUN                   Use reviewed screenshots as local baselines',
    'miniship ship ios|android             Test, build and sign locally, then stop before upload',
    '  --rehearse                          Android only · sign a non-uploadable test AAB',
    'miniship doctor                       Check local tools and signing setup',
    'miniship init                         Create private config outside the app',
    'miniship plan ios|android|all         Preview profile settings without building',
    'miniship build ios|android|all        Build a Release artifact locally',
    '  --testflight-internal               Build an iOS archive for internal TestFlight upload',
    '  --preview                           Simulator ZIP or temporary-key APK',
    '  --profile NAME                      eas.json build profile (default production)',
    '  --number N                          Set and seed the local build number',
    '  --install                           Reinstall dependencies from lockfile',
    '  --prebuild                          Regenerate native project with Expo in scratch space',
    '  --allow-provisioning                Permit Xcode to contact Apple and manage profiles',
    'miniship keygen --new-app             Generate an Android upload key for a new app',
    'miniship list                         Show local build history and location',
    'miniship smoke ID [--serial emulator-5554]   Check launch on a clean simulator or emulator',
    'miniship submit ID                    Preview store upload offline',
    '  --confirm APP_ID                    Upload this exact build',
    '  --track internal|alpha|beta|production   Play track (default internal)',
    '  --production                        Also required for Play production',
    '  --draft                             Save a draft release on Play',
    'Use --json with journeys, check, review, ship, plan, build or list.',
    'Use --project DIR to select an app from anywhere.',
  ].join('\n')

function doctor(p) {
  console.log('Node', process.version, '·', process.arch)
  let failures = 0
  function check(name, value) {
    console.log(value ? '✓' : '×', name, value || 'missing')
    if (!value) failures++
  }
  for (const cmd of [
    'rsync',
    'zip',
    'unzip',
    'java',
    'javac',
    'keytool',
    'jarsigner',
    'pod',
    'xcodebuild',
    'xcrun',
    'codesign',
    'ditto',
  ]) {
    check(cmd, inspect('which', [cmd]))
  }
  check('Xcode', inspect('xcodebuild', ['-version'])?.split('\n')[0])
  check('Java', inspect('/usr/libexec/java_home', []))
  try {
    const { bin, sdk } = sdkTools()
    check('Android SDK', sdk)
    for (const file of ['apksigner', 'zipalign', 'aapt'])
      check(file, fs.existsSync(join(bin, file)) && join(bin, file))
  } catch (e) {
    check(e.message)
  }
  console.log(
    inspect('which', ['axe']) ? '✓ AXe for iOS taps' : '– Optional AXe missing for iOS taps',
  )
  const ids = inspect('security', ['find-identity', '-v', '-p', 'codesigning']) || ''
  console.log(
    /Apple Distribution:|iPhone Distribution:/.test(ids)
      ? '✓ Apple distribution identity'
      : '– No local Apple distribution identity detected',
  )
  if (p) {
    console.log(
      'App',
      p.root,
      '\nConfig',
      p.config,
      fs.existsSync(p.config) ? '' : '(run miniship init)',
    )
    console.log(
      'React Native',
      p.pkg.dependencies?.['react-native'] || 'unknown',
      '· Expo',
      p.pkg.dependencies?.expo || 'none',
    )
    console.log('Profiles', Object.keys(p.eas.build || {}).join(', ') || 'production (implicit)')
    for (const platform of ['ios', 'android']) {
      console.log(
        platform,
        fs.existsSync(join(p.root, platform)) ? 'native project' : 'requires Expo prebuild',
      )
    }
    const { android = {}, ios = {} } = p.settings
    for (const [name, ready] of Object.entries({
      'Android upload key': fs.existsSync(keySettings(p).path),
      'Play service account': fs.existsSync(resolve(p.dir, android.serviceAccount || 'play.json')),
      'Apple team': ios.teamId,
      'App Store Connect API key':
        ios.keyId && ios.issuerId && ios.keyPath && fs.existsSync(resolve(p.dir, ios.keyPath)),
    }))
      console.log(ready ? '✓' : '–', name, ready ? 'configured' : 'not configured')
  }
  if (failures) process.exitCode = 1
}
function init(p) {
  mkdir(p.dir)
  const settings = {
    ios: {
      appId: p.app.ios?.bundleIdentifier || '',
      teamId: p.app.ios?.appleTeamId || '',
      scheme: '',
      keyId: '',
      issuerId: '',
      keyPath: 'AuthKey.p8',
    },
    android: {
      appId: p.app.android?.package || '',
      credentialsFile: '',
      keystore: 'upload.p12',
      alias: 'upload',
      sha256: '',
      serviceAccount: 'play.json',
    },
  }
  if (!fs.existsSync(p.config))
    fs.writeFileSync(p.config, JSON.stringify(settings, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
  fs.closeSync(fs.openSync(join(p.dir, 'build.env'), 'a', 0o600))
  console.log('Private config:', p.config, '\nLocal build variables:', join(p.dir, 'build.env'))
}
function buildRecord(p, id) {
  const dir = join(p.runs, id)
  const b = optional(join(dir, 'build.json'))
  if (!b.id) return
  return {
    id,
    platform: b.platform,
    profile: b.profile,
    status: b.status,
    format: b.format,
    store: b.store,
    rehearsal: !!b.rehearsal,
    appId: b.appId ?? null,
    version: b.version ?? null,
    number: b.number ?? null,
    sha256: b.sha256 ?? null,
    artifact: b.artifact ? join(dir, b.artifact) : null,
    log: join(dir, 'build.log'),
    smokePassedAt: optional(join(dir, 'smoke.json')).passedAt ?? null,
    submission: optional(join(dir, 'submission.json')).result ?? null,
  }
}
async function main() {
  const flag = { type: 'boolean' },
    str = { type: 'string' }
  const {
    values: o,
    positionals: [cmd, arg, ...extra],
  } = parseArgs({
    allowPositionals: true,
    options: {
      serial: str,
      platform: str,
      build: str,
      init: flag,
      rehearse: flag,
      json: flag,
      help: { ...flag, short: 'h' },
      project: str,
      profile: str,
      number: str,
      preview: flag,
      install: flag,
      prebuild: flag,
      'allow-provisioning': flag,
      'testflight-internal': flag,
      'new-app': flag,
      confirm: str,
      track: str,
      production: flag,
      draft: flag,
    },
  })
  const interactive = !cmd && process.stdin.isTTY && process.stdout.isTTY && !o.json && !o.help
  if ((!cmd && !interactive) || o.help || cmd === 'help') return console.log(help)
  const valid = {
    terminal: ['profile', 'serial', 'platform'],
    journeys: ['json', 'init'],
    check: ['profile', 'serial', 'build', 'platform', 'json'],
    review: ['json'],
    accept: [],
    ship: [
      'rehearse',
      'serial',
      'profile',
      'number',
      'json',
      'testflight-internal',
      'allow-provisioning',
    ],
    doctor: [],
    init: [],
    list: ['json'],
    smoke: ['serial'],
    plan: ['testflight-internal', 'json', 'profile', 'preview', 'number', 'prebuild'],
    build: [
      'testflight-internal',
      'json',
      'preview',
      'profile',
      'number',
      'install',
      'prebuild',
      'allow-provisioning',
    ],
    submit: ['allow-provisioning', 'confirm', 'track', 'production', 'draft'],
    keygen: ['new-app'],
  }
  assert(
    interactive || (cmd !== 'terminal' && Object.hasOwn(valid, cmd)),
    'Unknown command. Run miniship --help.',
  )
  assert(
    !extra.length &&
      (!arg ||
        ['build', 'submit', 'plan', 'smoke', 'check', 'review', 'accept', 'ship'].includes(cmd)),
    'Unexpected argument.',
  )
  for (const k of Object.keys(o))
    assert(
      k === 'project' || valid[cmd || 'terminal'].includes(k),
      'Invalid flag for ' + cmd + ': --' + k,
    )
  assert(!o['testflight-internal'] || arg === 'ios', '--testflight-internal requires ios.')
  const root = resolve(o.project || '.')
  if (cmd === 'doctor')
    return doctor(!o.project && !fs.existsSync(join(root, 'package.json')) ? null : project(root))
  const p = project(root)
  if (interactive) return terminal(p, o, flows)
  if (cmd === 'journeys') {
    if (o.init) return flows.scaffold(p)
    const c = flows.config(p)
    return console.log(o.json ? JSON.stringify(c) : flows.outline(c))
  }
  if (cmd === 'review') {
    const r = flows.review(p, arg)
    return o.json ? console.log(JSON.stringify(r)) : openReview(p, r.id)
  }
  if (cmd === 'accept') return flows.accept(p, arg)
  if (cmd === 'ship' || cmd === 'check') {
    const result = await flows.runFlow(p, cmd, arg, o)
    if (result.status !== 'passed') process.exitCode = 1
    return
  }
  if (cmd === 'init') return init(p)
  if (cmd === 'list') {
    const ids = fs.existsSync(p.runs) ? fs.readdirSync(p.runs).sort().reverse() : []
    const builds = ids.map((id) => buildRecord(p, id)).filter(Boolean)
    if (o.json) return console.log(JSON.stringify(builds))
    console.log(p.runs)
    for (const b of builds)
      console.log(
        b.id,
        b.status,
        b.profile,
        b.format,
        b.appId || '',
        b.number || '',
        b.smokePassedAt ? 'launched' : '',
        b.submission || '',
      )
    return
  }
  if (cmd === 'plan') {
    const plans = []
    assert(arg, 'Specify ios, android or all.')
    for (const platform of arg === 'all' ? ['ios', 'android'] : [arg]) {
      const spec = plan(p, platform, o)
      const prior = optional(join(p.dir, platform + '-number.json')).number
      const number = o.number ?? (spec.auto ? (prior ? prior + 1 : 'seed with --number') : 'native')
      const native = !o.prebuild && fs.existsSync(join(p.root, platform))
      if (o.json) {
        plans.push({
          platform,
          profile: spec.name,
          format: spec.format,
          appId: spec.expected ?? null,
          store: spec.store,
          prebuild: !native,
          autoIncrement: spec.auto,
          needsNumber: !o.number && spec.auto && !prior,
          number: o.number ?? (spec.auto && prior ? String(prior + 1) : null),
          environmentKeys: Object.keys(spec.env).sort(),
        })
        continue
      }
      console.log(platform, '·', spec.name, '·', spec.format, '·', spec.expected || 'ID from build')
      console.log(
        ' ',
        native ? 'Native project' : 'Expo prebuild',
        '· build',
        number,
        '·',
        spec.store ? 'store' : 'local or internal',
      )
      if (spec.format === 'xcarchive.zip') console.log('  Internal TestFlight only')
      if (spec.format === 'ipa') console.log('  Xcode export', spec.method)
      console.log('  Profile and private variables:', Object.keys(spec.env).join(', ') || 'none')
    }
    if (o.json) console.log(JSON.stringify(plans))
    return
  }
  if (cmd === 'build') {
    assert(arg, 'Specify ios, android or all.')
    const results = []
    for (const platform of arg === 'all' ? ['ios', 'android'] : [arg]) {
      const id = await build(p, platform, o)
      if (o.json) results.push(buildRecord(p, id))
    }
    if (o.json) console.log(JSON.stringify(results))
    return
  }
  const unlock = lock(p.dir)
  try {
    if (cmd === 'smoke') return await smoke(p, arg, o)
    if (cmd === 'submit') return await submit(p, arg, o)
    assert(
      o['new-app'],
      'For existing apps, reuse the original upload key. For new apps pass --new-app.',
    )
    assert(
      !p.settings.android?.credentialsFile && !fs.existsSync(keySettings(p).path),
      'A key is already configured. Reuse it.',
    )
    assert(
      !p.settings.android?.keystore || p.settings.android.keystore === 'upload.p12',
      'New keys require the default upload.p12 path.',
    )
    assert(
      !p.settings.android?.alias || p.settings.android.alias === 'upload',
      'New keys require the default upload alias.',
    )
    const pass = process.env.MINISHIP_STORE_PASSWORD
    assert(pass?.length >= 12, 'Set MINISHIP_STORE_PASSWORD (at least 12 characters).')
    const path = join(p.dir, 'upload.p12')
    await generateKey(path, 'upload', pass, runner())
    console.log('Back up this key and the password separately:', path)
  } finally {
    unlock()
  }
}
main().catch((e) => {
  console.error('MiniShip:', e.message)
  process.exitCode = 1
})
