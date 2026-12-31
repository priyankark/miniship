---
name: miniship
description: Build, sign, launch-test, or submit React Native and Expo apps locally on macOS with MiniShip. Use for MiniShip setup, local EAS Build or Submit migration, simulator ZIPs, Android APKs and bundles, iOS archives, and store upload previews. OTA updates are outside this workflow.
---

# MiniShip

Run commands in the app directory that contains its `package.json`, or pass `--project "$APP"` consistently. Keep MiniShip's source checkout separate. Use `command -v miniship` and `miniship --help` to check availability. If setup is requested, use a trusted checkout of [MiniShip](https://github.com/priyankark/miniship) with Node 22.13+ and `npm ci`. Invoke `node /path/to/miniship/src/cli.js` directly when there is no linked binary. Installing this skill alone does not install the CLI.

## Choose the build

- Run `miniship doctor` and `miniship plan all --preview --json`. Read the relevant `eas.json` build profiles, avoiding printing values. Add `--profile NAME` consistently to plan and build. Without EAS config use the implicit production profile. Use a single platform when requested.
- For local testing, pass `--preview` explicitly. It selects a temporary-key APK or a simulator app ZIP, even with a production profile. A profile named `preview` on its own can still require real signing. Check which backend the selected profile uses. Avoid production writes during tests.
- MiniShip copies uncommitted inputs and uses existing native directories. Use `--prebuild` to regenerate only inside the copy when the project uses Expo generation. Use `--install` to reinstall from a lockfile if installed dependencies are absent or stale. Build scripts still run as the local user. Use trusted projects.

Choose an existing standalone build profile. These examples assume the app defines a staging profile named `preview`. Replace that name when necessary. Check for installed dependencies or a lockfile before building.

```sh
miniship build android --profile preview --preview --json
miniship build ios --profile preview --preview --json
miniship list --json
```

Plan, build and list return arrays on stdout with `--json`. Check the exit code. On success, use the exact returned `id`, `appId`, `format`, `artifact` and `sha256`. On failure, consult `miniship list --json` for the per-run `log`. A failed second platform can leave a successful first build. Redact private values before sharing errors. If the CLI reports a lock, check the owning process before attempting recovery.

## Validate a journey

- Inspect `miniship journeys --json` before executing a trusted app's checks. When adding coverage, use `miniship journeys --init` only for a new file. Give each journey a unique ID, user goal and steps. Prefer `see` and `tap` with visible text, then `capture`. Use a `check` argument array for project validators. Treat commands and build profiles as code.
- Run `miniship check ID --platform ios --json` with a clean booted simulator and AXe 2.4+ for taps. For Android use `--platform android --serial SERIAL`. Omit ID for all journeys. Check the exit code and `status`. Read the exact failed step and inspect its image in the private report before editing. Use `--build PREVIEW_ID` only when reusing the binary is intentional. Rebuild after code changes.
- Review before accepting baseline changes. Never accept changes merely to turn a failing run green. For a local practice release use `miniship ship android --rehearse --serial SERIAL --json`. It produces a disposable-key AAB which cannot be submitted. A real `ship` tests a fresh preview, signs locally and stops before upload. Apply the submission rules below.

## Verify startup

Use `miniship smoke BUILD_ID` for an iOS simulator ZIP with one booted iOS simulator. For an APK, select the intended emulator from `adb devices` and use `miniship smoke BUILD_ID --serial emulator-5554` with its actual serial. The check temporarily installs and launches the artifact, checks that it survives eight seconds, then removes it. If the app is already installed, use a fresh simulator or emulator to preserve user data. A pass confirms startup only.

## Sign and release when requested

- Use `miniship init` to create private config outside the app. Keep keys and passwords out of source, chat, arguments and logs. Reuse the existing Android upload key via `android.credentialsFile` or `android.keystore` and `android.alias`. Only generate a new key on explicit request for a new app. iOS needs a signing team and appropriate Xcode signing resources. Enable `--allow-provisioning` only when managing Apple signing resources is authorized.
- Run `miniship plan PLATFORM --profile NAME --json` without `--preview`. Verify app ID, format and `store`. If `needsNumber` is true, find the next unused number from authoritative release history or ask the user. Use `--number N` for that platform. Counters are local to a checkout. Build with the same options and `--json`.
- For an explicitly internal-only TestFlight build with a signed-in Xcode account, add `--testflight-internal` to both iOS plan and build using a device store profile. Verify `xcarchive.zip` and the internal-only destination. This build cannot go to external testers or App Review. Confirmed submission requires `--allow-provisioning` and permits Xcode to manage signing resources. Standard IPA uploads use an App Store Connect API key.
- `miniship submit BUILD_ID` is an offline integrity and destination preview. Include the planned track, draft and production flags in the preview. Confirm the build ID, app ID and destination against the request. Add `--confirm EXACT_APP_ID` only with explicit authorization for that upload. A request to build or test alone never authorizes distribution.
- Play defaults to a completed internal release. Production requires both `--track production --production` and can reach users. Apple uploads go to App Store Connect for processing. On ambiguous upload failure, check the receipt and store state before any retry. Never clear a receipt or retry blindly.

Report artifact paths, identifiers, checks passed, and any untested release steps. See the [setup and migration guide](https://github.com/priyankark/miniship#readme) for signing fields and supported project layouts.
