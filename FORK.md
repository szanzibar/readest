# Our fork of Readest

We read German novels in Readest, and it can't translate a word as its sentence means it. This fork adds that, and runs against our own server at https://readest.aoeu.dev.

## What we changed

- Tap a word, or press and drag over a phrase, to translate it above the text. Tapping the word next to an open translation makes them one phrase. The code is in `apps/readest-app/src/lookup` and `apps/readest-app/src/app/api/lookup`. Upstream's Instant Translate button switches it on and off.
- The app installs as `dev.aoeu.readest` and updates from this repo's releases.
- Sign-in is Pocket ID only.
- `docker/compose.homelab.yaml` adapts upstream's server to nuc1.

## Sign-in

Pocket ID at https://auth.aoeu.dev is GoTrue's custom provider `custom:pocket-id`. It lives in the auth database, made with GoTrue's admin API (`POST /auth/v1/admin/custom-providers`), so it isn't in any file here. Its Pocket ID client "Readest" is public with PKCE and only lets in the group `paseo`.

The server takes no new accounts (`DISABLE_SIGNUP=true` in nuc1's `.env`), so only Steven's can sign in, sync or translate. To add someone, set it to `false`, run `docker compose up -d auth`, and close it again after their first sign-in.

The Anthropic key is only in nuc1's `.env`. The apps ask our server, which asks Anthropic, so no build ever holds the key.

## Releasing

A push to `main` builds the server image and all the apps (`.github/workflows/fork-release.yml`). Android is published first, and the desktop apps join the same release when they are done. A new push cancels whatever is still building. The desktop apps offer the update by themselves. The Android app downloads it in the background and installs it without asking at its next start, then opens again. The first time, Android asks once to allow installs from Readest. nuc1 takes the new server image every morning, or right away with `~/homelab/readest/src/docker/update.sh`.

GitHub sometimes turns off workflows on a fork to save compute. A push then starts no build, and the Actions tab has a button to turn them back on.

The signing keys are GitHub secrets, with the originals in `~/.config/readest-signing` on Steven's computer. Without the keystore, Android refuses every later update of the installed app.

## Taking in upstream's changes

A Paseo schedule on Steven's computer checks for a new upstream release every Monday. An agent merges it, resolves conflicts, runs the tests and pushes to `main`, which ships it to every device. It emails Steven and leaves a draft pull request only when the merge needs his judgment. Merge that one with "Create a merge commit", since a squash makes the next merge conflict with everything again.

By hand, or to do what the schedule does:

```sh
git fetch upstream --tags
git merge <newest v0.* tag>
git submodule update --init --recursive
```

Then run `pnpm install`, `pnpm test --run` and `pnpm lint`. In a conflict, keep upstream's version and put our small edit back on top.

Upstream's other workflows are disabled on GitHub instead of deleted, so they don't conflict here. After a merge that adds one, disable it with `gh workflow disable`.
