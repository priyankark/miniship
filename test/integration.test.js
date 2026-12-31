import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { androidKey, generateKey, signAndroid } from '../src/android.js'
import { digest, json, mkdir, runner, save } from '../src/core.js'

function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'miniship test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function fixture(t) {
  const dir = scratch(t)
  const root = mkdir(join(dir, 'demo app'))
  save(join(root, 'package.json'), { name: 'example' })
  const env = { ...process.env, MINISHIP_HOME: join(dir, 'home') }
  function cli(...args) {
    return execFileSync(process.execPath, [resolve('src/cli.js'), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    })
  }
  cli('init')
  const apps = join(env.MINISHIP_HOME, 'apps')
  const app = join(apps, fs.readdirSync(apps)[0])
  return { dir, root, env, cli, app }
}

test('local CLI config stays private and profile previews hide values', (t) => {
  const { cli, root, app } = fixture(t)
  const file = join(app, 'config.json')
  save(file, { ios: { teamId: 'ABC' } })
  cli('init')
  assert.equal(json(file).ios.teamId, 'ABC')
  assert.equal(fs.statSync(file).mode & 0o077, 0)
  assert.deepEqual(fs.readdirSync(root), ['package.json'])
  fs.writeFileSync(join(app, 'build.env'), 'A_SECRET=some-test-value\n')
  const out = cli('plan', 'all', '--preview')
  assert.match(out, /A_SECRET/)
  assert.doesNotMatch(out, /some-test-value/)
  assert.match(out, /apk/)
  assert.match(out, /app/)
  assert.throws(() => cli('build', 'ios', '--confirm', 'org.example.app'))
})
test('failed native builds leave a log, release the lock and preserve the project', (t) => {
  const { cli, root, app } = fixture(t)
  mkdir(join(root, 'node_modules'))
  mkdir(join(root, 'ios'))
  assert.throws(() => cli('build', 'ios', '--preview'))
  const runs = join(app, 'runs')
  const path = join(runs, fs.readdirSync(runs)[0])
  assert.equal(json(join(path, 'build.json')).status, 'failed')
  assert(fs.existsSync(join(path, 'build.log')))
  assert(!fs.existsSync(join(path, 'work')))
  assert(!fs.existsSync(join(app, 'ios/busy')))
  assert.deepEqual(fs.readdirSync(join(root, 'ios')), [])
})
test('Apple submission builds arguments for altool only on exact confirmation', async (t) => {
  const { cli, dir, app, env } = fixture(t)
  const fake = join(dir, 'xcrun')
  fs.writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS"\n', { mode: 0o700 })
  env.PATH = dir + ':' + env.PATH
  env.ARGS = join(dir, 'args')
  const run = mkdir(join(app, 'runs', 'demo'))
  const file = join(run, 'app.ipa')
  fs.writeFileSync(file, 'fixture')
  fs.writeFileSync(join(app, 'mock.p8'), 'dummy-key-material')
  save(join(app, 'config.json'), { ios: { keyId: 'mock', issuerId: 'demo', keyPath: 'mock.p8' } })
  save(join(run, 'build.json'), {
    platform: 'ios',
    appId: 'com.example.app',
    number: '9',
    status: 'built',
    store: true,
    format: 'ipa',
    artifact: 'app.ipa',
    sha256: await digest(file),
  })
  cli('submit', 'demo')
  assert(!fs.existsSync(env.ARGS))
  cli('submit', 'demo', '--confirm', 'com.example.app')
  const args = fs.readFileSync(env.ARGS, 'utf8')
  assert.match(args, /altool\n--upload-package\n/)
  assert.match(args, /--p8-file-path\n/)
  assert.doesNotMatch(args, /dummy-key-material/)
  assert.equal(json(join(run, 'submission.json')).result, 'uploaded')
})
test('JDK signs and verifies a synthetic bundle using exported EAS credentials', async (t) => {
  const dir = scratch(t)
  const pass = randomBytes(16).toString('hex')
  const log = join(dir, 'log')
  const run = runner(log)
  await generateKey(join(dir, 'release.p12'), 'demo', pass, run)
  await assert.rejects(generateKey(join(dir, 'release.p12'), 'demo', pass, run), /overwrite/)
  save(join(dir, 'credentials.json'), {
    android: {
      keystore: {
        keystorePath: 'release.p12',
        keystorePassword: pass,
        keyAlias: 'demo',
        keyPassword: pass,
      },
    },
  })
  const p = { dir, settings: { android: { credentialsFile: 'credentials.json' } } }
  const key = await androidKey(p, {}, dir, run)
  assert.equal(key.fingerprint.length, 64)
  fs.writeFileSync(join(dir, 'file'), 'sample')
  execFileSync('zip', ['-q', 'app.aab', 'file'], { cwd: dir })
  const signed = join(dir, 'signed.aab')
  await signAndroid(join(dir, 'app.aab'), signed, key, null, run)
  assert(!fs.readFileSync(log, 'utf8').includes(pass))
  await assert.rejects(
    signAndroid(signed, join(dir, 'twice.aab'), key, null, run),
    /existing signature/,
  )
  fs.writeFileSync(join(dir, 'file'), 'changed')
  execFileSync('zip', ['-q', 'signed.aab', 'file'], { cwd: dir })
  assert.notEqual(spawnSync('jarsigner', ['-verify', signed]).status, 0)
})
test('smoke refuses to replace an existing iOS app', async (t) => {
  const { cli, dir, app, env } = fixture(t)
  const fake = join(dir, 'xcrun')
  fs.writeFileSync(
    fake,
    [
      '#!/bin/sh',
      'echo "$2" >> "$CALLS"',
      'case "$2" in',
      'list) echo \x27{"devices":{"SimRuntime.iOS-27-0":[{"udid":"booted"}]}}\x27 ;;',
      'listapps) echo \x27{"com.example.app" = {};}\x27 ;;',
      '*) exit 8 ;;',
      'esac',
    ].join('\n'),
    { mode: 0o700 },
  )
  env.PATH = dir + ':' + env.PATH
  env.CALLS = join(dir, 'calls')
  const run = mkdir(join(app, 'runs', 'demo'))
  const file = join(run, 'app.zip')
  fs.writeFileSync(file, 'fixture')
  save(join(run, 'build.json'), {
    appId: 'com.example.app',
    status: 'built',
    format: 'app',
    artifact: 'app.zip',
    sha256: await digest(file),
  })
  assert.throws(() => cli('smoke', 'demo'), /existing app/)
  assert.equal(fs.readFileSync(env.CALLS, 'utf8'), 'list\nlistapps\n')
})

test('signing passwords do not appear in the log or failure summary', async (t) => {
  const log = join(scratch(t), 'build.log')
  const run = runner(log)
  const password = randomBytes(12).toString('hex')
  await assert.rejects(
    run(process.execPath, ['-e', 'console.error(process.env.MS_KEY);process.exit(1)'], {
      env: { MS_KEY: password },
    }),
    (err) => err.message.includes('[redacted]') && !err.message.includes(password),
  )
  assert(!fs.readFileSync(log, 'utf8').includes(password))
})

test('agents can read plans and build history without parsing logs or exposing values', (t) => {
  const { root, app, cli } = fixture(t)
  save(join(root, 'eas.json'), {
    build: { production: { autoIncrement: true, env: { URL: 'private-test-value' } } },
  })
  const plans = JSON.parse(cli('plan', 'all', '--json'))
  assert.deepEqual(
    plans.map((x) => x.format),
    ['ipa', 'aab'],
  )
  assert(plans.every((x) => x.needsNumber))
  assert(!JSON.stringify(plans).includes('private-test-value'))
  assert.deepEqual(plans[0].environmentKeys, ['URL'])
  assert.deepEqual(JSON.parse(cli('list', '--json')), [])
  const dir = mkdir(join(app, 'runs', 'abc'))
  save(join(dir, 'build.json'), {
    id: 'abc',
    format: 'apk',
    status: 'built',
    artifact: 'sample.apk',
    sha256: 'test',
  })
  save(join(dir, 'smoke.json'), { passedAt: '2026-01-01' })
  const [entry] = JSON.parse(cli('list', '--json'))
  assert.equal(entry.artifact, join(dir, 'sample.apk'))
  assert.equal(entry.smokePassedAt, '2026-01-01')
  assert.equal(entry.submission, null)
  assert.throws(() => cli('submit', 'abc', '--json'))
})

test('skip Xcode DerivedData in the app root while preserving source directories', async (t) => {
  const { root, dir } = fixture(t)
  const { workspace } = await import('../src/workspace.js')
  const work = mkdir(join(dir, 'work'))
  mkdir(join(root, 'node_modules'))
  mkdir(join(root, 'android'))
  const derived = mkdir(join(root, 'build-device'))
  mkdir(join(derived, 'Build', 'Intermediates.noindex'))
  fs.writeFileSync(join(derived, 'info.plist'), 'generated')
  mkdir(join(root, 'build-helpers'))
  fs.writeFileSync(join(root, 'build-helpers', 'source.js'), 'source')
  await workspace({ root, work, platform: 'android', run: runner() })
  assert(!fs.existsSync(join(work, 'source', 'build-device')))
  assert(fs.existsSync(join(work, 'source', 'build-helpers', 'source.js')))
  assert(fs.existsSync(join(derived, 'info.plist')))
})

test(
  'build --json writes only the resulting artifact records to stdout',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, dir, env, cli } = fixture(t)
    mkdir(join(root, 'node_modules'))
    mkdir(join(root, 'ios', 'Example.xcodeproj'))
    fs.writeFileSync(
      join(dir, 'xcodebuild'),
      [
        '#!/bin/sh',
        'set -eu',
        'while [ "$1" != "-derivedDataPath" ]; do shift; done',
        'app="$2/Build/Products/Release-iphonesimulator/Example.app"',
        'mkdir -p "$app"',
        'plutil -create xml1 "$app/Info.plist"',
        'plutil -insert CFBundleIdentifier -string com.example.demo "$app/Info.plist"',
        'plutil -insert CFBundleVersion -string 7 "$app/Info.plist"',
      ].join('\n'),
      { mode: 0o700 },
    )
    env.PATH = dir + ':' + env.PATH
    const results = JSON.parse(cli('build', 'ios', '--preview', '--json'))
    assert.equal(results.length, 1)
    const [built] = results
    assert.equal(built.status, 'built')
    assert.equal(built.appId, 'com.example.demo')
    assert.equal(built.store, false)
    assert.equal(built.sha256, await digest(built.artifact))
    assert.deepEqual(JSON.parse(cli('list', '--json')), results)
  },
)

test('internal TestFlight requires a device store build', (t) => {
  const { cli, root } = fixture(t)
  const flag = '--testflight-internal'
  const [spec] = JSON.parse(cli('plan', 'ios', flag, '--json'))
  assert.equal(spec.format, 'xcarchive.zip')
  assert.equal(spec.store, true)
  for (const platform of ['android', 'all']) assert.throws(() => cli('build', platform, flag))
  assert.throws(() => cli('plan', 'ios', flag, '--preview'))
  for (const ios of [{ simulator: true }, { distribution: 'internal' }]) {
    save(join(root, 'eas.json'), { build: { production: { ios } } })
    assert.throws(() => cli('plan', 'ios', flag))
  }
})

test(
  'Xcode uploads only the verified archive for internal testing after confirmation',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const { cli, root, app, dir, env } = fixture(t)
    mkdir(join(root, 'node_modules'))
    mkdir(join(root, 'ios', 'Example.xcodeproj'))
    const id = 'com.example.app'
    const teamId = 'ABC1234567'
    save(join(app, 'config.json'), { ios: { teamId, appId: id } })
    env.PATH = dir + ':' + env.PATH
    env.PLIST = join(dir, 'options.json')
    fs.writeFileSync(join(dir, 'codesign'), '#!/bin/sh\necho TeamIdentifier=ABC1234567\n', {
      mode: 0o700,
    })
    fs.writeFileSync(
      join(dir, 'xcodebuild'),
      [
        '#!/bin/sh',
        'set -eu',
        'if [ "$1" = -exportArchive ]; then',
        '  if [ -n "${MOCK_ACCOUNT_ERROR:-}" ]; then echo "error: exportArchive Failed to Use Accounts" >&2; exit 70; fi',
        '  test "$8" = -allowProvisioningUpdates',
        '  test -d "$3/Products/Applications/Example.app"',
        '  plutil -convert json -o "$PLIST" "$7"',
        '  exit 0',
        'fi',
        'while [ "$1" != "-archivePath" ]; do shift; done',
        'app="$2/Products/Applications/Example.app"',
        'mkdir -p "$app"',
        'plutil -create xml1 "$app/Info.plist"',
        'plutil -insert CFBundleIdentifier -string com.example.app "$app/Info.plist"',
        'plutil -insert CFBundleVersion -string 7 "$app/Info.plist"',
        'plutil -insert CFBundleShortVersionString -string 1.1 "$app/Info.plist"',
      ].join('\n'),
      { mode: 0o700 },
    )
    const [b] = JSON.parse(cli('build', 'ios', '--testflight-internal', '--json'))
    assert.equal(b.version, '1.1')
    assert.equal(b.format, 'xcarchive.zip')
    assert.match(cli('submit', b.id), /internal only/)
    const confirm = ['submit', b.id, '--allow-provisioning', '--confirm']
    assert.throws(() => cli(...confirm, 'com.other'))
    assert.throws(() => cli(...confirm, id, '--track', 'internal'))
    assert.throws(() => cli('submit', b.id, '--confirm', id))
    save(join(app, 'config.json'), { ios: { teamId: 'DEF1234567', appId: id } })
    assert.throws(() => cli(...confirm, id))
    save(join(app, 'config.json'), { ios: { teamId, appId: id } })
    assert(!fs.existsSync(env.PLIST))
    cli(...confirm, id)
    assert.deepEqual(json(env.PLIST), {
      method: 'app-store-connect',
      teamID: teamId,
      signingStyle: 'automatic',
      destination: 'upload',
      manageAppVersionAndBuildNumber: false,
      uploadSymbols: true,
      testFlightInternalTestingOnly: true,
    })
    assert.throws(() => cli(...confirm, id))
    assert.equal(json(join(app, 'runs', b.id, 'submission.json')).result, 'uploaded')
    const [other] = JSON.parse(cli('build', 'ios', '--testflight-internal', '--json'))
    env.MOCK_ACCOUNT_ERROR = 'yes'
    assert.throws(
      () => cli('submit', other.id, '--allow-provisioning', '--confirm', id),
      /Apple Accounts/,
    )
    assert.equal(
      json(join(app, 'runs', other.id, 'submission.json')).result,
      'check store before retry',
    )
    delete env.MOCK_ACCOUNT_ERROR
    assert.throws(
      () => cli('submit', other.id, '--allow-provisioning', '--confirm', id),
      /submission record/,
    )
  },
)
