import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import fs from 'node:fs'
import { assert, digest } from './core.js'
import { PNG } from 'pngjs'
import pixelmatch from 'pixelmatch'
import { createRequire } from 'node:module'
const load = createRequire(import.meta.url)
const exec = promisify(execFile)
async function call(cmd, args, options = {}) {
  const { stdout } = await exec(cmd, args, {
    maxBuffer: 32 * 1024 * 1024,
    timeout: 25000,
    ...options,
  })
  return stdout
}

export function findText(rows, expected) {
  const clean = (s) => s.toLowerCase().trim().replace(/\s+/g, ' ')
  const exact = rows.filter((row) => clean(row.text) === clean(expected))
  return exact.length ? exact : rows.filter((row) => clean(row.text).includes(clean(expected)))
}

export function guardDialog(rows) {
  assert(
    !rows.some((row) =>
      /don['’]?t allow|while using the app|allow once|only this time|permission required|would like to access/i.test(
        row.text,
      ),
    ),
    'A permission dialog is blocking the journey. Use a clean test device or resolve the prompt manually.',
  )
}
export async function readScreen(p, file) {
  const src = join(import.meta.dirname, 'vision.swift')
  const tool = join(p.dir, 'vision-' + (await digest(src)).slice(0, 12))
  if (!fs.existsSync(tool)) {
    await call('xcrun', ['swiftc', src, '-o', tool + '.' + process.pid], { timeout: 120000 })
    fs.renameSync(tool + '.' + process.pid, tool)
  }
  return JSON.parse(await call(tool, [file]))
}

export async function thumbnail(file) {
  const rust = load('@priyankark/rusty-robot')
  const frame = await rust.resizeImage(fs.readFileSync(file), 360, null, 91, 'png')
  assert(frame.data, 'Rusty Robot returned an empty checkpoint.')
  const preview = file.replace(/\.png$/, '.preview.png')
  fs.writeFileSync(preview, frame.data)
  return preview
}

export function compare(before, after, diff) {
  const a = PNG.sync.read(fs.readFileSync(before)),
    b = PNG.sync.read(fs.readFileSync(after))
  assert(
    a.width === b.width && a.height === b.height,
    'Screen geometry changed. Review the device and baseline.',
  )
  const result = new PNG({ width: a.width, height: a.height })
  const changed = pixelmatch(a.data, b.data, result.data, a.width, a.height, { threshold: 0.16 })
  fs.writeFileSync(diff, PNG.sync.write(result))
  return (changed * 100) / (a.width * a.height)
}

export function driver({ platform, target, id }, p, dir) {
  const ios = platform === 'ios'
  const adb = (...args) => call('adb', ['-s', target, 'shell', ...args])
  const axe = async (...args) => {
    try {
      return await call('axe', ['--output', 'json', ...args, '--udid', target])
    } catch (e) {
      if (e.code === 'ENOENT')
        throw Error('Install AXe 2.4+ for simulator taps. See the MiniShip README.')
      throw e
    }
  }
  async function guard() {
    if (ios) {
      const processes = await call('xcrun', ['simctl', 'spawn', target, 'launchctl', 'list'])
      assert(
        processes
          .split('\n')
          .some((l) => /^\d+\s/.test(l) && l.includes('UIKitApplication:' + id + '[')),
        'App stopped. Inspect the simulator crash report and verify UIScene support.',
      )
    } else {
      const activities = await adb('dumpsys', 'activity', 'activities')
      assert(
        activities
          .split('\n')
          .some(
            (l) =>
              /topResumedActivity|mResumedActivity|ResumedActivity:/.test(l) &&
              l.includes(' ' + id + '/'),
          ),
        'The expected app is no longer in front. Check logcat and system prompts.',
      )
    }
  }
  async function capture(file) {
    await guard()
    if (ios) await call('xcrun', ['simctl', 'io', target, 'screenshot', '--type=png', file])
    const data = ios
      ? fs.readFileSync(file)
      : await call('adb', ['-s', target, 'exec-out', 'screencap', '-p'], { encoding: 'buffer' })
    assert(data.subarray(1, 4).toString() === 'PNG', 'Device did not return a screenshot.')
    if (!ios) fs.writeFileSync(file, data)
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  let screen
  async function locate(text, unique) {
    const file = join(dir, 'last.png'),
      until = Date.now() + 11500
    let rows = []
    do {
      await capture(file)
      rows = await readScreen(p, file)
      guardDialog(rows)
      const matches = findText(rows, text)
      if (matches.length) {
        assert(
          !unique || matches.length === 1,
          'Several matches for “' + text + '”. Use a more specific label.',
        )
        return matches[0]
      }
      await wait(250)
    } while (Date.now() < until)
    throw Error(
      'Could not see “' +
        text +
        '”. Read ' +
        (rows
          .slice(0, 8)
          .map((r) => r.text)
          .join(' · ') || 'no text') +
        '.',
    )
  }
  async function tap(value) {
    if (!screen)
      screen = ios
        ? JSON.parse(await axe('displays')).data.result.activeScreen
        : await capture(join(dir, 'last.png'))
    if (Array.isArray(value)) {
      const file = join(dir, 'last.png')
      await capture(file)
      guardDialog(await readScreen(p, file))
    }
    const { x, y } =
      typeof value === 'string' ? await locate(value, true) : { x: value[0], y: value[1] }
    const at = [Math.floor(x * screen.width), Math.floor(y * screen.height)].map(String)
    await guard()
    if (ios) await axe('tap', '-x', at[0], '-y', at[1])
    else await adb('input', 'tap', ...at)
  }
  return { capture, see: (text) => locate(text, false), tap }
}
