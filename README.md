# DJ CLAUDE CODE

## Install

Needs Node 22.18 or newer, and one audio player: `pw-play`, `aplay` or `paplay`.

```sh
npm install   # installs dependencies and builds dist/
npm link      # puts the dj-claude command on your PATH
```

Then, from any project:

```sh
dj-claude
```

The command points at this folder, so keep it where it is. After changing the sources, run `npm run build`.

At startup, `dj-claude` fetches `main` from GitHub, fast-forwards, rebuilds and restarts. It leaves the folder alone if you have uncommitted changes, diverging commits or another branch, and `--no-update` turns it off.

## Develop

```sh
npm start           # run from the sources, no build needed
npm run typecheck
npm test
```
