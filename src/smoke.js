import fs from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { assert, digest, json, one, runner, save, inspect } from './core.js'
import { sdkTools } from './android.js'

async function apple(file, id, dir, run, exercise, serial) {
  const devices = JSON.parse(
    await run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { capture: true }),
  ).devices
  const target = one(
    Object.entries(devices)
      .filter(([k]) => k.includes('.iOS-'))
      .flatMap(([, v]) => v.map((x) => x.udid).filter((id) => !serial || serial === id)),
    'booted iOS simulator',
  )
  const sim = (op, ...args) =>
    run('xcrun', ['simctl', op, target, ...args], { capture: true, label: 'Simulator ' + op })
  const apps = await sim('listapps')
  assert(
    apps.startsWith('{') && !apps.includes(id),
    'Use a clean simulator. An existing app will not be replaced.',
  )
  const scratch = fs.mkdtempSync(join(dir, 'smoke-'))
  try {
    await run('ditto', ['-x', '-k', file, scratch])
    const app = join(
      scratch,
      one(
        fs.readdirSync(scratch).filter((x) => x.endsWith('.app')),
        'simulator app',
      ),
    )
    assert(
      inspect('plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        '-o',
        '-',
        join(app, 'Info.plist'),
      ]) === id,
      'Bundle ID mismatch.',
    )
    await sim('install', app)
    try {
      const output = await sim('launch', id)
      const pid = Number(output.match(/:\s*(\d+)\s*$/)?.[1])
      assert(pid > 1, 'Simulator did not return a process ID.')
      if (exercise) await exercise({ target, platform: 'ios', id })
      else await wait(8000)
      const running = await sim('spawn', 'launchctl', 'list')
      assert(
        running.split('\n').some((line) => line.startsWith(pid + '\t') && line.includes(id)),
        'App exited during launch. Check simulator logs and the UIScene lifecycle.',
      )
    } finally {
      await sim('uninstall', id)
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
async function android(file, id, serial, run, exercise) {
  assert(
    /^emulator-\d+$/.test(serial || ''),
    'Choose an emulator with --serial emulator-5554 (see adb devices).',
  )
  const adb = (...args) =>
    run('adb', ['-s', serial, ...args], {
      capture: true,
      label: 'Emulator ' + args.slice(0, 2).join(' '),
    })
  assert((await adb('shell', 'getprop', 'ro.kernel.qemu')) === '1', 'Expected an Android emulator.')
  const packages = await adb('shell', 'pm', 'list', 'packages')
  assert(
    packages.includes('package:android') && !packages.split(/\r?\n/).includes('package:' + id),
    'Use a clean emulator. An existing app will not be replaced.',
  )
  const info = await run(join(sdkTools().bin, 'aapt'), ['dump', 'badging', file], { capture: true })
  assert(info.includes("package: name='" + id + "'"), 'APK package mismatch.')
  const activity = info.match(/launchable-activity: name='([\w.$]+)'/)?.[1]
  assert(activity, 'No launcher activity in APK.')
  await adb('install', file)
  try {
    const start = await adb('shell', 'am', 'start', '-W', '-n', id + '/' + activity)
    assert(start.includes('Status: ok'), 'Android activity failed to launch.')
    if (exercise) await exercise({ target: serial, platform: 'android', id })
    else await wait(8000)
    assert(await adb('shell', 'pidof', id), 'App exited during launch. Check logcat.')
  } finally {
    await adb('uninstall', id)
  }
}
export async function withPreview(p, id, options, exercise) {
  assert(/^[\w-]+$/.test(id || ''), 'Provide a build ID from miniship list.')
  const dir = join(p.runs, id)
  const b = json(join(dir, 'build.json'))
  assert(b.status === 'built' && ['app', 'apk'].includes(b.format), 'Use a simulator or APK build.')
  assert(/^[\w.-]+$/.test(b.appId), 'Invalid app identifier.')
  assert(/^[\w.-]+$/.test(b.artifact), 'Invalid artifact filename.')
  const file = join(dir, b.artifact)
  assert((await digest(file)) === b.sha256, 'Artifact checksum mismatch.')
  const run = runner(undefined, {}, options.report)
  if (b.format === 'app') await apple(file, b.appId, dir, run, exercise, options.serial)
  else await android(file, b.appId, options.serial, run, exercise)
  return { b, dir }
}
export async function smoke(p, id, options) {
  const { b, dir } = await withPreview(p, id, options)
  save(join(dir, 'smoke.json'), {
    id,
    appId: b.appId,
    sha256: b.sha256,
    passedAt: new Date().toISOString(),
  })
  console.log('Launch check passed. Temporary install removed.')
}
