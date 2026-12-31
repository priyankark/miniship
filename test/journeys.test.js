import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { findText, compare, thumbnail, guardDialog } from '../src/device.js'
import { accept, exercise, config, scaffold, review, outline } from '../src/journeys.js'
import { writeReport } from '../src/report.js'
import { mkdir, save, runner } from '../src/core.js'
import { author, parseStep } from '../src/author.js'
import { stage } from '../src/workspace.js'
import { changes, notes } from '../src/changes.js'

function fixture(t) {
  const d = fs.mkdtempSync(join(tmpdir(), 'ship review '))
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  const root = mkdir(join(d, 'project')),
    dir = mkdir(join(d, 'private'))
  save(join(root, 'package.json'), { name: 'sky' })
  return {
    root,
    dir,
    file: join(root, 'miniship.json'),
    env: { ...process.env, MINISHIP_HOME: dir },
  }
}
const sample = (steps) => ({
  journeys: [{ id: 'start', title: 'Welcome', goal: 'I can start', steps }],
})
function picture(file, v) {
  const img = new PNG({ width: 48, height: 64 })
  img.data.fill(v)
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255
  fs.writeFileSync(file, PNG.sync.write(img))
}
test('starter journeys never overwrite a file and describe a player goal', (t) => {
  const p = fixture(t)
  scaffold(p)
  assert.throws(() => scaffold(p), /EEXIST/)
  assert.match(outline(config(p)), /Look for “Welcome”/)
  for (const s of [
    { tap: [1, 0] },
    { see: '' },
    { tap: 'foo', check: ['echo'] },
    { wait: 9999999 },
    { check: 'echo' },
    { maxChange: 12, see: 'Hi' },
    { capture: 'hey', maxChange: -1 },
    { skip: true },
  ]) {
    save(p.file, sample([s]))
    assert.throws(() => config(p), /Invalid step/)
  }
  const c = sample([{ wait: 1 }])
  c.journeys.push(c.journeys[0])
  save(p.file, c)
  assert.throws(() => config(p), /unique/)
})
test('OCR prefers exact results and leaves ambiguous matches to the caller', () => {
  const rows = [{ text: 'Play now' }, { text: 'Play' }]
  assert.deepEqual(findText(rows, 'play'), [rows[1]])
  assert.equal(findText(rows, 'Pl').length, 2)
  assert.equal(findText(rows, 'retry').length, 0)
})
test('real Rust thumbnails, stable diffs and changed checkpoints', async (t) => {
  const p = fixture(t),
    id = 'round-1',
    dir = mkdir(join(p.dir, 'reviews', id))
  const file = join(dir, 'sample.png')
  picture(file, 0)
  const small = await thumbnail(file)
  assert.equal(PNG.sync.read(fs.readFileSync(small)).width, 360)
  assert.equal(compare(small, small, join(dir, 'diff.png')), 0)
  const r = {
    id,
    platform: 'ios',
    profileKey: 'abc',
    steps: [],
    report: join(dir, 'index.html'),
    status: 'passed',
  }
  const c = sample([
    { see: 'Play' },
    { tap: 'Play' },
    { capture: 'Play <script>', maxChange: 2 },
    { check: ['node', 'assert.js'] },
  ])
  const actions = []
  let shade = 0
  const dev = {
    see: async (x) => actions.push(x),
    tap: async (v) => actions.push(v),
    capture: async (f) => picture(f, shade),
  }
  const ctx = {
    dir,
    baseline: join(p.dir, 'baselines', 'ios', 'abc'),
    step: async (label, fn) => {
      const row = { label, status: 'passed' }
      r.steps.push(row)
      await fn(row)
    },
    run: async (cmd, path) => {
      assert.equal(cmd[0], 'node')
      assert.equal(path, join(dir, 'start-3.png'))
    },
  }
  await exercise(c.journeys[0], dev, ctx)
  assert.deepEqual(actions, ['Play', 'Play'])
  assert(r.steps[2].newImage)
  save(join(dir, 'review.json'), r)
  accept(p, id)
  shade = 255
  r.steps = []
  await exercise(c.journeys[0], dev, ctx)
  assert.equal(r.steps[2].status, 'changed')
  assert.equal(r.steps[2].change, 100)
  writeReport(r)
  const html = fs.readFileSync(r.report, 'utf8')
  assert.match(html, /start-3.diff.png/)
  assert(!html.includes('<script>'))
  assert.throws(() => review(p, '../unsafe'))
  r.status = 'failed'
  save(join(dir, 'review.json'), r)
  assert.throws(() => accept(p, id))
})
test('failed developer check stops ship before any native build and writes JSON', (t) => {
  const p = fixture(t)
  const c = sample([{ see: 'Ready' }])
  c.checks = [[process.execPath, '-e', 'process.exit(7)']]
  save(p.file, c)
  const cli = resolve('src/cli.js'),
    opts = { cwd: p.root, env: p.env, encoding: 'utf8' }
  const run = spawnSync(process.execPath, [cli, 'ship', 'android', '--rehearse', '--json'], opts)
  assert.equal(run.status, 1)
  const r = JSON.parse(run.stdout)
  assert.equal(r.status, 'failed')
  assert.equal(r.preview, undefined)
  assert(!r.release)
  assert(fs.existsSync(r.report))
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [cli, 'review', '--json'], opts)), r)
  assert.throws(() =>
    execFileSync(process.execPath, [cli, 'ship', 'android', '--confirm', 'org.foo'], {
      ...opts,
      stdio: 'pipe',
    }),
  )
})

test('guided authoring, corrections, cancellation and repeated titles', async (t) => {
  const p = fixture(t)
  const answers =
    (...a) =>
    async () => {
      assert(a.length)
      return a.shift()
    }
  const first = [
    'Start trial',
    'I can start',
    'see Start',
    'tap Resign',
    'undo',
    'tap 50% 60%',
    'capture First run',
    'done',
  ]
  assert(!(await author(p, answers(...first, 'n'), { config, outline })))
  assert(!fs.existsSync(p.file))
  for (let i = 0; i < 2; i++) assert(await author(p, answers(...first, 'y'), { config, outline }))
  const c = config(p)
  assert.deepEqual(
    c.journeys.map((x) => x.id),
    ['start-trial', 'start-trial-2'],
  )
  assert.deepEqual(c.journeys[0].steps, [
    { see: 'Start' },
    { tap: [0.5, 0.6] },
    { capture: 'First run' },
  ])
  for (const s of ['tap 101% 4%', 'wait 0', 'wait 90000', 'exec rm', 'see'])
    assert.throws(() => parseStep(s))
})
test('permission prompts block taps and partial OCR cannot choose between buttons', () => {
  assert.throws(() => guardDialog([{ text: 'Don’t Allow' }, { text: 'Play' }]), /permission/)
  assert.doesNotThrow(() => guardDialog([{ text: 'Play' }]))
})
test('the release can reuse the same frozen project after a developer edits the original', async (t) => {
  const p = fixture(t)
  mkdir(join(p.root, 'node_modules'))
  fs.writeFileSync(join(p.root, 'index.js'), 'first')
  const before = await stage({
    root: p.root,
    platform: 'android',
    work: join(p.dir, 'inputs'),
    run: runner(),
  })
  fs.writeFileSync(join(p.root, 'index.js'), 'later')
  const release = await stage({
    root: before,
    platform: 'android',
    work: join(p.dir, 'release'),
    run: runner(),
  })
  assert.equal(fs.readFileSync(join(release, 'index.js'), 'utf8'), 'first')
})
test('release notes use the latest matching upload, never a pending attempt', (t) => {
  const p = fixture(t)
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=MiniShip', '-c', 'user.email=test@example.org', ...args],
      { cwd: p.root, encoding: 'utf8' },
    ).trim()
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'First version')
  const commit = git('rev-parse', 'HEAD')
  p.runs = mkdir(join(p.dir, 'runs'))
  for (const result of ['uploaded', 'pending']) {
    const d = mkdir(join(p.runs, result))
    save(join(d, 'build.json'), { commit, platform: 'ios', appId: 'demo', sha256: 'abc' })
    save(join(d, 'submission.json'), {
      result,
      appId: 'demo',
      sha256: 'abc',
      finished: result === 'uploaded' ? '2025' : '2026',
    })
  }
  git('commit', '--allow-empty', '-qm', 'Adjust the ring spacing')
  const c = changes(p, 'ios', 'demo')
  assert.equal(c.base, commit)
  assert.equal(c.lastUpload, 'uploaded')
  assert.deepEqual(c.notes, ['Adjust the ring spacing'])
  assert.match(notes(c), /Adjust the ring/)
  assert.equal(changes(p, 'android', 'demo').base, null)
})
