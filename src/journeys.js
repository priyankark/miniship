import fs from 'node:fs'
import { join, basename } from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { assert, json, lock, save, mkdir, runner, plan, inspect, project } from './core.js'
import { changes, notes } from './changes.js'
import { stage } from './workspace.js'
import { build } from './build.js'
import { withPreview } from './smoke.js'
import { destination } from './submit.js'
import { driver, thumbnail, compare } from './device.js'
import { writeReport } from './report.js'

const slug = (s) => typeof s === 'string' && /^[a-zA-Z0-9][\w-]{0,63}$/.test(s)
const text = (s) => typeof s === 'string' && !!s.trim()
const command = (a) => Array.isArray(a) && a.length > 0 && a.every(text)
const samples = {
  journeys: [
    {
      id: 'welcome',
      title: 'Open the app',
      goal: 'The first screen explains how to start.',
      steps: [{ see: 'Welcome' }, { capture: 'Welcome screen' }],
    },
  ],
}
export function scaffold(p) {
  const file = join(p.root, 'miniship.json')
  fs.writeFileSync(file, JSON.stringify(samples, null, 2) + '\n', { flag: 'wx' })
  console.log(
    'Created ' + file + '\nReplace Welcome with text your app shows, then run miniship journeys.',
  )
}
export function config(p) {
  const path = join(p.root, 'miniship.json')
  assert(fs.existsSync(path), 'Run miniship journeys --init and customize miniship.json first.')
  const c = json(path)
  assert(Array.isArray(c.journeys) && c.journeys.length, 'Define at least one journey.')
  assert(
    c.checks === undefined || (Array.isArray(c.checks) && c.checks.every(command)),
    'checks must be an array of command arrays.',
  )
  const ids = new Set()
  for (const j of c.journeys) {
    assert(
      slug(j.id) &&
        !ids.has(j.id) &&
        text(j.title) &&
        text(j.goal) &&
        Array.isArray(j.steps) &&
        j.steps.length,
      'Each journey needs a unique id, title, goal and steps.',
    )
    ids.add(j.id)
    for (const [i, s] of j.steps.entries()) {
      const actions = Object.keys(s).filter((k) => k !== 'maxChange')
      const [op] = actions,
        v = s[op]
      const valid =
        op === 'check'
          ? command(v)
          : op === 'tap'
            ? text(v) ||
              (Array.isArray(v) &&
                v.length === 2 &&
                v.every((x) => Number.isFinite(x) && x > 0 && x < 1))
            : op === 'wait'
              ? Number.isInteger(v) && v > 0 && v <= 30000
              : ['see', 'capture'].includes(op) && text(v)
      assert(
        actions.length === 1 &&
          valid &&
          (s.maxChange === undefined ||
            (op === 'capture' &&
              Number.isFinite(s.maxChange) &&
              s.maxChange >= 0 &&
              s.maxChange <= 100)),
        'Invalid step ' + (i + 1) + ' in ' + j.id,
      )
    }
  }
  return c
}
export function describe(s) {
  if (s.tap)
    return (
      'Tap ' +
      (Array.isArray(s.tap) ? s.tap.map((n) => Math.round(n * 100) + '%').join(', ') : s.tap)
    )
  if (s.wait) return 'Wait ' + s.wait + ' ms'
  if (s.check) return 'Run ' + s.check.join(' ')
  if (s.see) return 'Look for “' + s.see + '”'
  return (
    'Capture ' +
    s.capture +
    (s.maxChange === undefined ? '' : ' · allow ' + s.maxChange + '% change')
  )
}
export function outline(c) {
  return [
    ...(c.checks || []).map((v) => '  ' + describe({ check: v })),
    ...c.journeys.map(
      (j, i) =>
        '\n  ' +
        (i + 1) +
        '  ' +
        j.title +
        '  [' +
        j.id +
        ']\n     ' +
        j.goal +
        '\n' +
        j.steps.map((s) => '     › ' + describe(s)).join('\n'),
    ),
  ].join('\n')
}
export function review(p, id) {
  const root = join(p.dir, 'reviews')
  if (!id && fs.existsSync(root)) id = fs.readdirSync(root).filter(slug).sort().at(-1)
  assert(slug(id), 'No review found.')
  return json(join(root, id, 'review.json'))
}
const baseDir = (p, r) => join(p.dir, 'baselines', r.platform, r.profileKey)
export function accept(p, id) {
  assert(slug(id), 'Pass the reviewed run ID to accept.')
  const r = review(p, id)
  assert(
    ['passed', 'changed'].includes(r.status) && r.id === id,
    'Only a complete run can be accepted.',
  )
  assert(
    ['ios', 'android'].includes(r.platform) && /^[a-zA-Z0-9_-]+$/.test(r.profileKey),
    'Invalid review destination.',
  )
  let count = 0
  for (const row of r.steps.filter((s) => s.preview && s.key)) {
    assert(
      /^[a-zA-Z0-9][\w-]*-[0-9]+$/.test(row.key) && row.preview === basename(row.preview),
      'Invalid image record.',
    )
    const target = join(mkdir(baseDir(p, r)), row.key + '.png')
    fs.copyFileSync(join(p.dir, 'reviews', id, row.preview), target)
    count++
  }
  console.log('Accepted ' + count + ' checkpoints for ' + r.platform + '.')
}
export async function exercise(j, dev, ctx) {
  const { dir, run, step, baseline } = ctx
  let last = ''
  for (const [i, s] of j.steps.entries()) {
    const key = j.id + '-' + (i + 1),
      file = join(dir, key + '.png')
    await step(
      describe(s),
      async (row) => {
        if (s.tap) await dev.tap(s.tap)
        if (s.see) await dev.see(s.see)
        if (s.wait) await wait(s.wait)
        if (s.check) await run(s.check, last)
        if (s.capture) {
          await dev.capture(file)
          last = file
          const small = await thumbnail(file)
          Object.assign(row, {
            key,
            image: basename(file),
            preview: basename(small),
            caption: s.capture,
          })
          const previous = join(baseline, key + '.png')
          if (fs.existsSync(previous)) {
            row.before = key + '.before.png'
            row.diff = key + '.diff.png'
            fs.copyFileSync(previous, join(dir, row.before))
            const percent = compare(join(dir, row.before), small, join(dir, row.diff))
            row.change = +percent.toFixed(2)
            if (s.maxChange !== undefined && percent > s.maxChange) row.status = 'changed'
          } else row.newImage = true
        }
      },
      j,
    )
  }
}

export async function runFlow(input, cmd, arg, o) {
  const unlock = lock(input.dir)
  try {
    return await runLocked(project(input.root), cmd, arg, o)
  } finally {
    unlock()
  }
}

async function runLocked(input, cmd, arg, o) {
  const c = config(input),
    shipping = cmd === 'ship'
  const selected = shipping || !arg ? c.journeys : c.journeys.filter((j) => j.id === arg)
  assert(!o.rehearse || arg === 'android', 'Rehearsal supports Android only.')
  assert(selected.length, 'No such journey. See miniship journeys.')
  const existing = o.build
  if (existing) assert(slug(existing), 'Invalid preview ID.')
  const record = existing ? json(join(input.runs, existing, 'build.json')) : null
  const platform = shipping ? arg : o.platform || record?.platform || 'ios'
  const profile = o.profile || record?.profile || 'production'
  assert(
    !record ||
      (record.platform === platform &&
        record.profile === profile &&
        record.status === 'built' &&
        ['app', 'apk'].includes(record.format)),
    'Select a matching preview build.',
  )
  const options = { ...o, profile, json: true }
  const spec = plan(input, platform, { profile, preview: true })
  assert(!record || !spec.expected || record.appId === spec.expected, 'Unexpected preview app ID.')
  if (shipping) assert(plan(input, platform, options).store, 'Choose a store profile to ship.')
  const id =
    new Date().toISOString().replace(/\D/g, '').slice(0, 17) + '-' + randomBytes(3).toString('hex')
  const dir = mkdir(join(input.dir, 'reviews', id))
  const r = {
    id,
    platform,
    profile,
    profileKey: Buffer.from(profile).toString('base64url'),
    started: new Date().toISOString(),
    status: 'running',
    steps: [],
    report: join(dir, 'index.html'),
    preview: existing,
    commit: inspect('git', ['rev-parse', 'HEAD'], input.root),
  }
  const log = o.json ? console.error : console.log
  const recordStep = () => {
    save(join(dir, 'review.json'), r)
    writeReport(r)
  }
  const run = runner(join(dir, 'checks.log'), spec.env, () => {})
  const ctx = {
    dir,
    baseline: baseDir(input, r),
    run: ([exe, ...args], last = '') =>
      run(exe, args, {
        cwd: input.root,
        env: { MINISHIP_SCREENSHOT: last, MINISHIP_PLATFORM: platform, MINISHIP_REVIEW: dir },
      }),
    async step(label, fn, j) {
      const row = { label, status: 'running', journey: j?.id, title: j?.title, goal: j?.goal }
      r.steps.push(row)
      const start = Date.now()
      log('  › ' + label)
      try {
        await fn(row)
        if (row.status === 'running') row.status = 'passed'
      } catch (e) {
        row.status = 'failed'
        row.error = e.message
        throw e
      } finally {
        row.ms = Date.now() - start
        log(
          '    ' +
            (row.status === 'passed' ? '✓' : row.status === 'changed' ? 'Δ Review' : '✗') +
            '  ' +
            row.ms +
            ' ms' +
            (row.change === undefined ? '' : '  ·  ' + row.change + '% changed'),
        )
        recordStep()
      }
    },
  }
  try {
    log('\nMiniShip  /  ' + input.pkg.name + '   ' + platform + ' · ' + profile + '\n')
    for (const v of c.checks || []) await ctx.step(describe({ check: v }), () => ctx.run(v))
    const p = project(input.root)
    assert(
      !shipping || JSON.stringify(config(p)) === JSON.stringify(c),
      'Journey settings changed. Run ship again.',
    )
    if (shipping) {
      r.changes = changes(p, platform, spec.expected)
      fs.writeFileSync(join(dir, 'release-notes.txt'), notes(r.changes) + '\n')
      await ctx.step('Freeze the tested source and dependencies', async () => {
        options.snapshot = await stage({ ...p, platform, run, work: dir })
      })
    }
    if (!existing)
      await ctx.step('Build a local preview', async () => {
        r.preview = await build(p, platform, {
          profile,
          preview: true,
          json: true,
          snapshot: options.snapshot,
        })
      })
    const b = json(join(p.runs, r.preview, 'build.json'))
    r.appId = b.appId
    r.sha256 = b.sha256
    r.commit = b.commit
    r.dirty = b.dirty
    r.reused = !!existing
    if (existing) log('  Reusing ' + existing + ' · only the validations are reloaded.')
    for (const j of selected) {
      log('\n  ' + j.title + '\n  ' + j.goal)
      try {
        await withPreview(p, r.preview, { serial: o.serial, report: () => {} }, async (device) => {
          const dev = driver(device, p, dir)
          try {
            await exercise(j, dev, ctx)
          } catch (e) {
            try {
              const file = join(dir, 'failure.png')
              await dev.capture(file)
              Object.assign(r.steps.at(-1), {
                image: 'failure.png',
                preview: basename(await thumbnail(file)),
              })
            } catch {}
            throw e
          }
        })
      } catch (e) {
        if (r.steps.at(-1)?.status !== 'failed')
          r.steps.push({
            title: j.title,
            journey: j.id,
            goal: j.goal,
            label: 'Install, launch and clean up',
            status: 'failed',
            error: e.message,
          })
        throw e
      }
    }
    if (r.steps.some((s) => s.status === 'changed')) {
      r.status = 'changed'
      r.error = 'Visual changes exceeded the allowed percentage. Review before accepting.'
    } else {
      if (shipping) {
        await ctx.step('Build signed release', async () => {
          r.release = await build(p, platform, options)
          const release = json(join(p.runs, r.release, 'build.json'))
          assert(release.appId === b.appId, 'Store ID differs from preview.')
          r.artifact = join(p.runs, r.release, release.artifact)
          r.rehearsal = !!options.rehearse
          if (r.rehearsal) {
            assert(!release.store && release.format === 'aab', 'Expected a non-uploadable AAB.')
            log('  Rehearsal only · disposable key · ' + r.artifact)
            return
          }
          r.destination = destination(release, {}).destination
          r.number = release.number
          r.submit = 'miniship submit ' + r.release
        })
      }
      r.status = 'passed'
    }
  } catch (e) {
    r.error = e.message
    r.status = 'failed'
  }
  if (shipping) fs.rmSync(join(dir, 'source'), { recursive: true, force: true, maxRetries: 3 })
  r.finished = new Date().toISOString()
  recordStep()
  log('\n  ' + r.status.toUpperCase() + '  ' + id + '\n  ' + r.report)
  if (r.error) log('  ' + r.error)
  if (r.submit) log('  Offline upload preview  ·  ' + r.submit)
  if (o.json) console.log(JSON.stringify(r))
  return r
}
