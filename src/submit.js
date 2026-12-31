import fs from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { assert, digest, json, save, runner } from './core.js'

export async function publishPlay(edits, file, release) {
  const { appId: packageName, track, status, number, sha256 } = release
  const {
    data: { id: editId },
  } = await edits.insert({ packageName, requestBody: {} })
  const params = { packageName, editId }
  try {
    const { data: current } = await edits.tracks.get({ ...params, track })
    const old = current.releases || []
    assert(
      old.every((x) => x.status === 'completed'),
      'Existing draft or staged rollout. Resolve it in Play Console first.',
    )
    const { data: bundle } = await edits.bundles.upload(
      {
        ...params,
        media: { mimeType: 'application/octet-stream', body: fs.createReadStream(file) },
      },
      { timeout: 600000, retry: false },
    )
    assert(
      String(bundle.versionCode) === String(number) && bundle.sha256?.toLowerCase() === sha256,
      'Play returned a different version or checksum.',
    )
    const releases = [{ versionCodes: [String(number)], status }]
    if (status === 'draft') releases.push(...old)
    await edits.tracks.update({ ...params, track, requestBody: { track, releases } })
    await edits.validate(params)
    await edits.commit({ ...params, changesInReviewBehavior: 'ERROR_IF_IN_REVIEW' })
  } catch (error) {
    try {
      await edits.delete(params)
    } catch {}
    throw error
  }
}

export function destination(build, options) {
  assert(
    build.status === 'built' && build.store && ['ipa', 'aab'].includes(build.format),
    'Only successful store builds can be submitted.',
  )
  assert(build.appId && build.number && build.sha256, 'Incomplete release manifest.')
  if (build.format === 'ipa') {
    assert(
      !options.track && !options.draft && !options.production,
      'Play options do not apply to iOS.',
    )
    return { destination: 'App Store Connect' }
  }
  const track = options.track ?? 'internal'
  assert(['internal', 'alpha', 'beta', 'production'].includes(track), 'Invalid Play track.')
  assert(
    track !== 'production' || options.production,
    'Production requires both --track production and --production.',
  )
  assert(!options.production || track === 'production', '--production requires --track production.')
  return { destination: 'Google Play', track, status: options.draft ? 'draft' : 'completed' }
}
export async function submit(p, id, options) {
  assert(/^[\w-]+$/.test(id || ''), 'Specify a build ID from miniship list.')
  const dir = join(p.runs, id)
  const build = json(join(dir, 'build.json'))
  const target = destination(build, options)
  const { appId, number, sha256, artifact, platform } = build
  assert(
    artifact === basename(artifact) && artifact.endsWith('.' + build.format),
    'Invalid artifact filename.',
  )
  const file = join(dir, artifact)
  assert((await digest(file)) === sha256, 'Artifact checksum mismatch. Rebuild before submitting.')
  const settings = p.settings[platform] || {}
  const expected =
    settings.appId || p.app[platform]?.[platform === 'ios' ? 'bundleIdentifier' : 'package']
  assert(!expected || appId === expected, 'Build does not match configured app ID.')
  const receipt = join(dir, 'submission.json')
  assert(
    !fs.existsSync(receipt),
    'This build has a submission record. Check the store and ' + receipt,
  )
  console.log(
    target.destination,
    target.track || '',
    target.status || 'upload only',
    appId,
    'build',
    number,
    '\nSHA-256',
    sha256,
  )
  if (options.confirm === undefined) {
    console.log('Preview only. Repeat with --confirm ' + appId + ' to upload.')
    return
  }
  assert(options.confirm === appId, '--confirm must exactly match the built app ID.')
  const release = { ...target, appId, number, sha256, started: new Date().toISOString() }
  let publish
  if (build.format === 'ipa') {
    const { keyId, issuerId, keyPath } = settings
    assert(
      keyId && issuerId && keyPath && fs.existsSync(resolve(p.dir, keyPath)),
      'Configure ios.keyId, issuerId and keyPath in ' + p.config,
    )
    const run = runner(join(dir, 'upload.log'))
    publish = () =>
      run(
        'xcrun',
        [
          'altool',
          '--upload-package',
          file,
          '--api-key',
          keyId,
          '--api-issuer',
          issuerId,
          '--p8-file-path',
          resolve(p.dir, keyPath),
        ],
        { cwd: dir, label: 'Upload to App Store Connect' },
      )
  } else {
    const creds = json(resolve(p.dir, settings.serviceAccount || 'play.json'))
    assert(
      creds.type === 'service_account' && creds.client_email && creds.private_key,
      'Expected Google Play service account JSON.',
    )
    const { androidpublisher, auth } = await import('@googleapis/androidpublisher')
    const client = new auth.JWT({
      email: creds.client_email,
      key: creds.private_key,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    })
    const { edits } = androidpublisher({ version: 'v3', auth: client })
    publish = () => publishPlay(edits, file, release)
  }
  save(receipt, { ...release, result: 'pending' })
  try {
    await publish()
    save(receipt, { ...release, result: 'uploaded', finished: new Date().toISOString() })
    console.log('Upload accepted. Check processing and review status in the store console.')
  } catch (error) {
    save(receipt, { ...release, result: 'check store before retry' })
    throw Error(error.message + '\nVerify store status before retrying. See ' + receipt)
  }
}
