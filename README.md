# MiniShip

Write down what a user should be able to do. MiniShip builds your React Native or Expo app, plays the journey on a simulator or emulator, and shows a screenshot report on your Mac. Edit the checks, retry an existing preview, or prepare a signed release for App Store Connect or Google Play.

[Quick start](#try-a-local-build) · [Journeys](#write-a-user-journey) · [Agent skill](#use-with-coding-agents) · [Migrate from EAS](#migrate-a-project) · [Submit a build](#build-and-submit) · [MIT license](LICENSE)

| Target | Local preview | Distribution |
| --- | --- | --- |
| iOS | Simulator app ZIP | Signed IPA or internal TestFlight archive |
| Android | APK signed with a disposable key | APK or signed Android App Bundle |

MiniShip runs Xcode, CocoaPods, the app's Gradle wrapper and the project-local Expo CLI. Builds work without an EAS account. MiniShip can read common settings from an existing `eas.json`. Each build runs in a temporary copy of your app.

## Try a local build

Use Node 22.13+ and npm. Install Xcode with the iOS SDK, CocoaPods, a JDK compatible with your Gradle wrapper, Android SDK build tools, platform tools and the SDK/NDK versions your app requests. Set `ANDROID_HOME` or use the standard macOS SDK location. Keep `adb` on your PATH for emulator checks.

Install from a source checkout.

```sh
git clone https://github.com/priyankark/miniship.git
cd miniship
npm ci
npm test
npm link
```

Then run these commands in a standalone app with installed dependencies or a lockfile. Every command also accepts `--project /path/to/app`.

```sh
miniship doctor
miniship plan all --preview
miniship build android --preview
miniship build ios --preview
miniship list
```

If your app has no production profile, pass an existing profile name with `--profile NAME` to both plan and build.

The previews are Release builds. Android produces an APK with a disposable key. iOS produces a ZIP containing a simulator app for the Mac's architecture. Preview uses the selected profile's environment, including production values when production is selected. Pick a staging profile with `--profile preview` if the app should contact staging services. The `--preview` flag and a profile named `preview` are independent.

To test startup, use a clean booted iOS simulator or an Android emulator listed by `adb devices`.

```sh
miniship smoke IOS_BUILD_ID
miniship smoke ANDROID_BUILD_ID --serial emulator-5554
```

The check refuses to replace an installed app. It installs the artifact, launches it, checks the process after eight seconds and removes the temporary install. It exercises startup only. Use a test account for functional testing. On iOS 27 SDK builds, check [Apple's scene migration guide](https://developer.apple.com/documentation/technotes/tn3187-migrating-to-the-uikit-scene-based-life-cycle) if the app closes immediately.

## Write a user journey

Run `miniship` in a terminal inside the app. Give the journey a name and a goal. Enter one action per line, then type `done` to review before saving. Use `undo` to correct a step. The menu also lets you change devices, run one or all journeys, edit the file, inspect the report, retry and prepare a release.

For a scriptable start, run `miniship journeys --init` and edit the starter in `miniship.json`. A game could use the following journey.

```json
{
  "checks": [["npm", "test"]],
  "journeys": [{
    "id": "first-flight",
    "title": "First flight",
    "goal": "A new player can start a flight and try again after a miss.",
    "steps": [
      {"see": "Play"},
      {"capture": "Opening screen", "maxChange": 8},
      {"tap": "Play"},
      {"see": "Each tap"},
      {"tap": [0.5, 0.55]},
      {"see": "Try again"},
      {"capture": "Results"},
      {"tap": "Try again"},
      {"see": "Each tap"}
    ]
  }]
}
```

Use macOS 14+ with Xcode. Boot a spare iOS simulator or Android emulator without a copy of the app installed. For simulator taps install [AXe](https://github.com/cameroncooke/AXe) 2.4+ and put `axe` on PATH. Android uses the SDK's adb. MiniShip reads the selected device's screenshots. No Mac desktop capture or automatic permission approval is needed. Avoid system prompts, purchases and real customer accounts. Use staging data.

```sh
miniship journeys
miniship check first-flight --platform ios
miniship check --platform android --serial emulator-5554 --json
miniship review
miniship accept RUN_ID
miniship check first-flight --build PREVIEW_ID --serial emulator-5554
```

- Choose an Android serial from `adb devices`. For multiple booted iOS devices, pass the chosen simulator UDID as `--serial`. Each journey gets a temporary install, removed after the run.
- `see` polls for visible text with Apple's on-device Vision OCR. `tap` prefers an exact label and rejects ambiguous matches. For canvas controls use fractional coordinates from the top left. The terminal accepts `tap 50% 55%`. `wait` takes milliseconds up to 30000.
- `capture` saves a full-size device PNG. [Rusty Robot](https://github.com/priyankark/rusty-robot) makes a 360-pixel-wide preview for pixel comparison. The private HTML report links to the original, previous and difference images. Full-size captures are candidates for store artwork. Review sizing and privacy before sharing.
- After reviewing a run, `accept RUN_ID` sets local baselines by platform, profile, journey ID and step position. Keep the same screen geometry. The first capture has no baseline. A later change above `maxChange` (percent of preview pixels) blocks shipping. Omit this field to report changes without blocking. Review moved steps before replacing images.
- `checks` run once before building. A step such as `{"check":["node","tests/scorecard.mjs"]}` receives `MINISHIP_SCREENSHOT` (last full-size capture or empty), `MINISHIP_PLATFORM` and `MINISHIP_REVIEW` in its environment. Exit nonzero to fail. Commands run in the app directory with the selected environment and your account privileges. Review unfamiliar config first. Keep secrets out of arguments, output and screenshots.
- Use `--build PREVIEW_ID` for quick test edits. It reruns your checks against the existing binary. After changing app code, omit it to rebuild. JSON results include `id` (review), `preview` (build), individual steps, paths and timing. `miniship review RUN_ID --json` retrieves the record.

## Rehearse and ship

```sh
miniship ship android --serial emulator-5554 --rehearse
miniship ship android --serial emulator-5554 --number 156
miniship ship ios --testflight-internal --number 74
```

Pick one command. Rehearsal builds and verifies an Android App Bundle with a disposable key and disables submission. A standard run requires your existing signing setup. MiniShip runs the project checks, copies the source and dependencies once, builds a preview, exercises every journey, and only then builds the release from that same copy. Native prebuild, target, signing and build numbers may differ between the preview and release. Test the signed build on a device before a public rollout.

The report includes a private release-note draft from Git since the last comparable MiniShip upload. It falls back to the latest commit when there is no usable starting point. An upload receipt does not establish public availability. Review the draft before using it.

`ship` stops before uploading. Preview the destination with `miniship submit BUILD_ID`. The interactive upload action also previews first and requires typing the exact app ID. Use the separate submit command for internal-only Xcode uploads and nondefault tracks.

## Use with coding agents

The [MiniShip agent skill](skills/miniship/SKILL.md) covers setup, EAS migration, build selection, launch checks, signing and submission. Install the CLI first. From the MiniShip checkout, link the skill for Codex and start a new session.

```sh
skills_dir="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$skills_dir"
ln -s "$PWD/skills/miniship" "$skills_dir/miniship"
```

Try asking your agent to `Use $miniship to build local iOS and Android previews, verify startup and report the artifact paths. Do not upload anything.` Other agents that support folder-based skills can load the entire `skills/miniship` directory.

### Machine-readable output

```sh
miniship plan all --preview --json
miniship build android --preview --json
miniship list --json
```

Successful JSON commands write one array to stdout. Build progress goes to stderr. Check the exit status before using the output. A build record includes the build ID, platform, profile, app ID, version number, format, artifact path, SHA-256 and log path. Plan output includes environment variable names only. If a build fails, query `list --json` for the failed run and log location.

## Migrate a project

1. Run `miniship init` in the app. It prints the private per-checkout directory and preserves existing settings. Set the expected bundle ID and Android package in `config.json`. Static Expo identifiers are filled in automatically.
2. Copy required build variables into the private `build.env` file. Variables in that file override profile and platform values. Keep store credentials out of this file. Values prefixed `EXPO_PUBLIC_` can be read from the app.
3. Check `miniship plan all --profile production`. Use the next unused build number above any EAS or store builds on each platform. The first auto-increment build requires `--number N`. Later builds reserve the next integer locally. A failed build can consume a number. The source version files stay unchanged.
4. Sign with the app's existing credentials. Submit to an internal track or TestFlight and verify the installed update before retiring the old pipeline.

### Android

For an existing Play app, keep the original **upload key**. If EAS manages it, use `eas credentials -p android` in your app to download the existing credentials as described in [Expo's local credentials guide](https://docs.expo.dev/app-signing/local-credentials/). Move the exported files outside source control. Set `android.credentialsFile` to that private `credentials.json`. Relative keystore paths resolve from its directory. Do not commit the file or share its passwords.

Alternatively, set `android.keystore` and `android.alias`. Supply `MINISHIP_STORE_PASSWORD` from a secret manager or a hidden shell prompt. Set `MINISHIP_KEY_PASSWORD` only when the key has a different password. Optionally pin `android.sha256` to the upload certificate fingerprint from Play Console.

For a **new app only**, use the default path and alias, set a strong password and run `miniship keygen --new-app`. Back up the resulting PKCS#12 file and password separately. MiniShip refuses to replace an existing key.

For Play uploads, configure `android.serviceAccount` with the path to a Google Play service account JSON file that has access to this app and track. Complete Play Console onboarding and the initial upload if required.

### iOS

Set `ios.teamId` and optionally `ios.scheme`. Configure automatic signing for the target in Xcode. Have the appropriate development and distribution signing identities with private keys and provisioning profiles available. If moving existing Apple credentials from EAS, import the certificate and private key into Keychain and install the corresponding profiles. MiniShip does not import certificates or modify your login keychain.

By default, Xcode uses local signing resources. Adding `--allow-provisioning` lets Xcode use the signed-in account to manage signing resources with Apple. A standard build exports a local IPA. To upload that IPA, provide the team App Store Connect API key's `ios.keyId`, `ios.issuerId` and `ios.keyPath` pointing to the private .p8 file. Xcode's `altool` handles the upload.

Paths in the private config may be absolute or relative to the config directory. Use absolute paths instead of `~`. A minimal example follows.

```json
{
  "ios": {
    "appId": "com.example.app",
    "teamId": "ABCDE12345",
    "scheme": "Example",
    "keyId": "KEYID12345",
    "issuerId": "your-issuer-id",
    "keyPath": "AuthKey.p8"
  },
  "android": {
    "appId": "com.example.app",
    "credentialsFile": "private/credentials.json",
    "serviceAccount": "play.json"
  }
}
```

### Internal TestFlight with an Xcode account

For a team-only test, configure `ios.teamId`, sign in to Xcode and use a store profile for a physical device. This path uses the signed-in account for upload. You can leave the API key fields empty. You need a valid development signing setup and permission to distribute for this team. Xcode can use [cloud-managed distribution certificates](https://developer.apple.com/help/account/certificates/cloud-managed-certificates).

```sh
miniship plan ios --testflight-internal --number 74
miniship build ios --testflight-internal --number 74
miniship submit BUILD_ID
```

The build produces a signed, zipped Xcode archive. The offline preview shows the destination and checksum. After checking them, authorize Xcode to manage signing resources and upload the build.

```sh
miniship submit BUILD_ID --allow-provisioning --confirm com.example.app
```

MiniShip verifies the archive signature, team, app ID and versions again, then sets `testFlightInternalTestingOnly` during upload. [Apple limits this build to internal testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/). Check processing and any automatic group distribution in App Store Connect. To ship publicly, make a separate standard build with a new number.

## Build and submit

```sh
miniship build ios --profile production --number 74
miniship build android --profile production --number 156
miniship list
miniship submit BUILD_ID
```

The last command verifies the recorded SHA-256, prints the destination and exits offline. Use the actual build ID and exact application ID to upload.

```sh
miniship submit IOS_BUILD_ID --confirm com.example.app
miniship submit ANDROID_BUILD_ID --track internal --confirm com.example.app
```

Apple uploads enter [App Store Connect](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/) for processing. Assign testers and submit for review there. Play defaults to a completed internal release. Use `--draft` for a draft or `--track alpha`, `--track beta`, or `--track production --production` to change destination. A completed production track release can go live after review. The Play edit verifies the bundle checksum and version, refuses draft or staged conflicts, validates the edit and [stops if another review is in progress](https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit). Check for other pending console changes before submitting.

MiniShip records a receipt before the first upload attempt. If the request fails or times out, check the store before retrying. Only after verifying the upload did not succeed, move `submission.json` out of the build directory to permit another attempt. Use Play Console to promote an already uploaded version.

## Build behavior and limits

- `build all` runs iOS then Android. Use separate builds for different build numbers. Profiles support `extends`, `env`, platform overrides, internal distribution, simulator builds, Android APK or app-bundle, iOS scheme and integer build increments. A project without `eas.json` gets an implicit production profile.
- Existing native directories take precedence, including ignored files. Use `--prebuild` to regenerate a platform inside the working copy. Missing native directories trigger Expo prebuild automatically. `--install` reinstalls dependencies from the lockfile. Otherwise MiniShip copies local dependencies when available.
- Build inputs include local uncommitted files and app dotenv files. Build processes have the permissions of your local user. Run trusted projects only. Dependency downloads and project scripts can access the network. Existing update or analytics integrations remain in your app.
- Supported targets are standalone apps with one Android `:app` Release variant or one iOS workspace/project and one exported app. Custom flavors, monorepo layouts with dependencies outside the app, complex extension versioning, EAS development clients, hosted secrets, OTA publishing, channels, remote version sync, custom workflows and EAS Submit settings are outside this version. Image and Node pins in EAS profiles do not provision local tools.
- `miniship list` prints the history directory. Each run keeps its log, manifest, artifact, and when applicable mapping file or Xcode archive. Logs may contain private data from build tools. Review them before sharing. Delete old run directories when no longer needed, preserving submission receipts and symbol files you need.
- State defaults to `~/.local/share/miniship/apps/<checkout-name>-<path-hash>`. Set `MINISHIP_HOME` outside the project to change it. Moving a checkout changes its namespace. Version counters are local to one checkout. Coordinate numbers across machines. If interrupted, check the PID reported by the lock before removing a stale `busy` file and abandoned `work` directory.

## Development and validation

Run `npm run check` on macOS with Node, a JDK, zip, unzip and rsync. Tests include real JDK signing on a synthetic archive, a stub Apple uploader, and simulated Play success and failure paths. No store credentials are needed. For a release candidate, run both preview builds and startup checks, validate app IDs and versions, then test real uploads in a dedicated store test app. Keep private artifacts out of issues and pull requests.

## License

MiniShip is available under the [MIT License](LICENSE).
