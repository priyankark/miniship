import fs from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { assert, digest, inspect, lock, mkdir, numberFor, plan, runner, save } from './core.js'
import { workspace } from './workspace.js'
import { android, androidKey, sdkTools } from './android.js'
import { ios } from './ios.js'

export async function build(p, platform, options) {
  const spec = plan(p, platform, options)
  if (options.rehearse) {
    assert(
      platform === 'android' && spec.format === 'aab' && spec.store,
      'Rehearsal requires an Android store profile.',
    )
    spec.preview = true
    spec.store = false
    spec.auto = false
  }
  const { name, format, store } = spec
  const id =
    new Date().toISOString().replace(/\D/g, '').slice(0, 14) +
    '-' +
    platform +
    '-' +
    randomBytes(3).toString('hex')
  const unlock = lock(join(p.dir, platform))
  const out = join(p.runs, id)
  const work = join(out, 'work')
  const record = join(out, 'build.json')
  const meta = {
    id,
    platform,
    profile: name,
    rehearsal: !!options.rehearse,
    format,
    store,
    started: new Date().toISOString(),
    commit: inspect('git', ['rev-parse', 'HEAD'], p.root),
    dirty: !!inspect('git', ['status', '--porcelain'], p.root),
  }
  try {
    mkdir(work)
    const log = join(out, 'build.log')
    const report = options.json ? console.error : console.log
    const run = runner(log, spec.env, report)
    save(record, { ...meta, status: 'running' })
    report(id, '·', name, '·', format, '\nLog:', log)
    let key
    if (platform === 'android') {
      sdkTools()
      key = await androidKey(p, spec, work, run)
    } else if (format !== 'app') {
      assert(
        /^[A-Z0-9]{10}$/.test(p.settings.ios?.teamId || ''),
        'Set ios.teamId in ' + p.config + ' or use --preview.',
      )
    }
    const number = numberFor(
      spec.preview || format === 'app' ? work : p.dir,
      platform,
      options.number,
      spec.auto,
    )
    const cwd = await workspace({
      ...p,
      root: options.snapshot || p.root,
      work,
      platform,
      run,
      install: options.install,
      prebuild: options.prebuild,
    })
    const data = await (platform === 'ios' ? ios : android)({
      p,
      plan: spec,
      work,
      run,
      cwd,
      number,
      out,
      key,
      provision: options['allow-provisioning'],
    })
    const file = join(out, data.artifact)
    const sha256 = await digest(file)
    save(record, { ...meta, ...data, status: 'built', sha256, finished: new Date().toISOString() })
    report('Built', data.appId, '#' + data.number, '\n' + file + '\nSHA-256', sha256)
    if (store) report('Preview upload with miniship submit ' + id)
    return id
  } catch (e) {
    if (fs.existsSync(work))
      save(record, { ...meta, status: 'failed', finished: new Date().toISOString() })
    throw e
  } finally {
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 })
    } finally {
      unlock()
    }
  }
}
