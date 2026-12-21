# Our fork of Readest

We read German novels in Readest, and it can't translate a word as its sentence means it. This fork adds that, and runs against our own server at https://readest.aoeu.dev.

## What we changed

- Tap a word, or press and drag over a phrase, to translate it above the text. The code is in `apps/readest-app/src/lookup` and `apps/readest-app/src/app/api/lookup`. Upstream's Instant Translate button switches it on and off.
- The app installs as `dev.aoeu.readest` and updates from this repo's releases.
- Sign-in is Pocket ID only.
- `docker/compose.homelab.yaml` adapts upstream's server to nuc1.

## Sign-in

Pocket ID at https://auth.aoeu.dev is GoTrue's custom provider `custom:pocket-id`. It lives in the auth database, made with GoTrue's admin API (`POST /auth/v1/admin/custom-providers`), so it isn't in any file here. Its Pocket ID client "Readest" is public with PKCE and only lets in the group `paseo`.

## Releasing

A push to `main` builds the server image and all the apps (`.github/workflows/fork-release.yml`). The desktop apps offer the update by themselves. The Android app downloads it in the background and installs it without asking at its next start, then opens again. The first time, Android asks once to allow installs from Readest. nuc1 takes the new server image every morning, or right away with `~/homelab/readest/src/docker/update.sh`.

GitHub sometimes turns off workflows on a fork to save compute. A push then starts no build, and the Actions tab has a button to turn them back on.

The signing keys are GitHub secrets, with the originals in `~/.config/readest-signing` on Steven's computer. Without the keystore, Android refuses every later update of the installed app.

## Taking in upstream's changes

```sh
git fetch upstream --tags
git merge <newest release tag>
```

Upstream's other workflows are disabled on GitHub instead of deleted, so they don't conflict here. Disable any new ones with `gh workflow disable`.
