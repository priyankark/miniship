import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { profile, plan, numberFor, lock, runner, save, digest } from '../src/core.js'
import { destination, publishPlay, submit } from '../src/submit.js'
import { exportOptions } from '../src/ios.js'

function temp(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'miniship-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const p = {
  dir: '/tmp',
  app: { android: { package: 'org.example.app' } },
  settings: {},
  env: { LOCAL: 'yes' },
  eas: {
    build: {
      production: { autoIncrement: true, env: { URL: 'base' }, android: { env: { B: '1' } } },
      preview: {
        extends: 'production',
        distribution: 'internal',
        env: { URL: 'override' },
        android: { env: { C: '2' } },
        ios: { simulator: true },
      },
    },
  },
}

test('inherited and platform-specific build settings stay separate', () => {
  const a = plan(p, 'android', { profile: 'preview' })
  assert.deepEqual(a.env, { LOCAL: 'yes', URL: 'override', B: '1', C: '2' })
  assert.equal(a.expected, 'org.example.app')
  assert.equal(a.format, 'apk')
  assert.equal(a.store, false)
  assert.equal(plan(p, 'ios', { profile: 'preview' }).format, 'app')
  assert.equal(plan(p, 'android').format, 'aab')
  assert.equal(plan(p, 'ios').format, 'ipa')
  assert.equal(plan(p, 'ios').store, true)
})
test('no EAS dependency for native projects', () => {
  assert.equal(plan({ ...p, eas: {} }, 'android').format, 'aab')
  assert.equal(plan({ ...p, eas: {} }, 'ios', { preview: true }).format, 'app')
})
test('profile errors fail closed', () => {
  assert.throws(() => profile({ a: { extends: 'b' }, b: { extends: 'a' } }, 'a'), /Cycle/)
  assert.throws(() => plan(p, 'ios', { profile: 'typo' }), /Unknown/)
  for (const key of ['developmentClient', 'gradleCommand', 'channel']) {
    assert.throws(
      () => plan({ ...p, eas: { build: { production: { [key]: true } } } }, 'android'),
      /unsupported/,
    )
  }
})
test('preview cannot auto-increment or submit', () => {
  for (const platform of ['ios', 'android']) {
    const preview = plan(p, platform, { preview: true })
    assert.equal(preview.auto, false)
    assert.equal(preview.store, false)
  }
})
test('local counters require explicit seed and never move backwards', (t) => {
  const dir = temp(t)
  assert.throws(() => numberFor(dir, 'ios', undefined, true), /Seed/)
  assert.equal(numberFor(dir, 'ios', '32', true), 32)
  numberFor(dir, 'ios', '2', false)
  assert.equal(numberFor(dir, 'ios', undefined, true), 33)
  assert.equal(numberFor(dir, 'android', undefined, false), undefined)
  assert.throws(() => numberFor(dir, 'android', '-1', false), /positive/)
})
test('concurrent runs cannot claim the same lock', (t) => {
  const dir = temp(t)
  const unlock = lock(dir)
  assert.throws(() => lock(dir), /locked/)
  unlock()
  lock(dir)()
})
test('runner strips signing credentials and redacts local build variables', async (t) => {
  const file = join(temp(t), 'test.log')
  process.env.MINISHIP_STORE_PASSWORD = 'example-store-password'
  try {
    await runner(file, { APP_VALUE: 'some-private-value' })(process.execPath, [
      '-e',
      'console.log(process.env.MINISHIP_STORE_PASSWORD,process.env.APP_VALUE)',
    ])
  } finally {
    delete process.env.MINISHIP_STORE_PASSWORD
  }
  const log = fs.readFileSync(file, 'utf8')
  assert.match(log, /undefined \[redacted\]/)
  assert.doesNotMatch(log, /example-store-password|some-private-value/)
})
test('Apple export is local and retains the build number', () => {
  const options = exportOptions('EXAMPLETEAM', 'app-store-connect')
  assert.equal(options.destination, 'export')
  assert.equal(options.manageAppVersionAndBuildNumber, false)
})
const build = {
  platform: 'android',
  appId: 'org.example.app',
  number: '123',
  format: 'aab',
  artifact: 'app.aab',
  status: 'built',
  store: true,
  sha256: 'abcd',
}
test('reject unsafe releases and require explicit production selection', () => {
  assert.equal(destination(build, {}).track, 'internal')
  assert.throws(() => destination({ ...build, status: 'failed' }, {}))
  assert.throws(() => destination({ ...build, store: false }, {}))
  assert.throws(() => destination({ ...build, format: 'apk' }, {}))
  assert.throws(() => destination(build, { track: 'production' }))
  assert.throws(() => destination(build, { production: true }))
  assert.throws(() => destination({ ...build, format: 'ipa' }, { track: 'internal' }))
  assert.equal(destination(build, { track: 'production', production: true }).track, 'production')
})
test('submit previews offline, checks app ID, checksum and duplicate receipts', async (t) => {
  const runs = temp(t),
    dir = join(runs, 'b1')
  fs.mkdirSync(dir)
  const file = join(dir, build.artifact)
  fs.writeFileSync(file, 'demo')
  save(join(dir, 'build.json'), { ...build, sha256: await digest(file) })
  const app = { ...p, runs }
  await submit(app, 'b1', {})
  await assert.rejects(submit(app, 'b1', { confirm: 'wrong' }), /exactly/)
  await assert.rejects(submit(app, '../b1', {}), /build ID/)
  save(join(dir, 'submission.json'), { result: 'pending' })
  await assert.rejects(submit(app, 'b1', {}), /submission record/)
  fs.appendFileSync(file, 'tampered')
  await assert.rejects(submit(app, 'b1', {}), /checksum/)
})
for (const scenario of ['success', 'checksum', 'upload', 'validation', 'rollout', 'draft']) {
  test('Play edit · ' + scenario, async (t) => {
    const file = join(temp(t), 'demo.aab')
    fs.writeFileSync(file, 'demo')
    const calls = []
    const edit = {
      insert: async () => ({ data: { id: 'edit' } }),
      delete: async () => calls.push('delete'),
      tracks: {
        get: async () => ({
          data: { releases: [{ status: scenario === 'rollout' ? 'inProgress' : 'completed' }] },
        }),
        update: async ({ requestBody: { releases } }) => {
          calls.push('update')
          assert.equal(releases.length, scenario === 'draft' ? 2 : 1)
          assert.deepEqual(releases[0].versionCodes, ['123'])
        },
      },
      bundles: {
        upload: async ({ media }) => {
          calls.push('upload')
          for await (const chunk of media.body) assert.equal(chunk.toString(), 'demo')
          if (scenario === 'upload') throw Error('upload')
          return { data: { versionCode: 123, sha256: scenario === 'checksum' ? 'bad' : 'abcd' } }
        },
      },
      validate: async () => {
        calls.push('validate')
        if (scenario === 'validation') throw Error('validation')
      },
      commit: async (params) => {
        assert.equal(params.changesInReviewBehavior, 'ERROR_IF_IN_REVIEW')
        calls.push('commit')
      },
    }
    const run = publishPlay(edit, file, {
      ...build,
      track: 'internal',
      status: scenario === 'draft' ? 'draft' : 'completed',
    })
    if (['success', 'draft'].includes(scenario)) {
      await run
      assert.deepEqual(calls, ['upload', 'update', 'validate', 'commit'])
    } else {
      await assert.rejects(run)
      assert.equal(calls.at(-1), 'delete')
      assert(!calls.includes('commit'))
      if (scenario === 'rollout') assert(!calls.includes('upload'))
    }
  })
}
