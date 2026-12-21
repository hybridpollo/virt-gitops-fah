# fah-stats

A small web app for a Folding@home team (default: team 11812) and one of its
donors. It has two views:

- **Top contributors**: the team's top 50 members by score, with work units,
  each member's share of the team score and their global rank. The configured
  donor's row is highlighted.
- **My contributions**: the donor's totals, plus the score and work units earned
  per hour (last 24 hours) or per day (7 days, 30 days or all), with a table
  view and a time-zone picker.

## How the history works

The public API at `https://api.foldingathome.org` reports only running totals,
such as `/user/<name>` → `{"score": ..., "wus": ...}`. It keeps no per-day
history. The app therefore records the donor's totals once an hour into SQLite.
The server sends each run's credit (the difference from the previous run) and
the browser adds the runs up per clock hour or per calendar day, in the time
zone picked on the page (default `STATS_TIMEZONE`). As a result:

- The chart starts when the app is first deployed. Earlier history can't be
  recovered.
- Runs are aligned to the clock: every multiple of `SNAPSHOT_INTERVAL_SECONDS`
  since the Unix epoch, so 3600 means the top of every hour. A restart
  waits for the next slot instead of collecting straight away, so it doesn't
  add an off-schedule run; only an empty database gets a run at startup.
- A run collected exactly on a boundary counts toward the period that just
  ended: the 15:00 run is the 14:00-15:00 hour.
- If the app was down, the next run carries all the credit since the last one,
  so it lands in the hour or day it was collected; the tooltip says how long a
  gap it includes.
- The current hour or day is drawn hatched while it is still in progress.
- The database is on a PersistentVolume. If you delete the volume, you lose the
  history.

The top-50 list is fetched live from the API and cached for 10 minutes.

## Layout

```
app/fahstats/   Python package (standard library only)
  server.py     HTTP server, JSON API (/api/team, /api/donor, /healthz), snapshot thread
  fah_api.py    FAH API client
  store.py      SQLite snapshots
  runs.py       snapshots -> credit per collection run
  schedule.py   when collection runs happen
app/static/     index.html, app.js, style.css (no build step, no external assets)
tests/          unit tests for the per-run maths and the schedule
deploy/         Kustomize manifests for OpenShift
Containerfile
```

## Run locally

```sh
cd app
DB_PATH=/tmp/fah-stats.db python3 -m fahstats.server   # http://localhost:8080
python3 -m unittest discover -s ../tests
```

## Deploy to OpenShift

Argo CD deploys `deploy/` through the `acanorex-fah-stats` Application
(`app-acanorex-fah-stats.yaml` at the repo root), so there is nothing to apply
by hand. The app is served at https://fah-stats.apps.ovelab.acanorex.io (set in
`deploy/route.yaml`). It runs as a single replica with the `Recreate` strategy,
because the app is the only writer of its SQLite file.

The Deployment pins the image by digest, so git always names the exact build
that runs. Argo CD can't build images, so releasing a new version takes three
steps, run from the repo root:

```sh
oc -n fah-stats start-build fah-stats --from-dir=fah-stats-artifacts --follow
oc -n fah-stats get istag fah-stats:latest -o jsonpath='{.image.dockerImageReference}'
```

Then put the printed reference in `image:` in `deploy/deployment.yaml`, commit
and push. Argo CD rolls the pod onto it. A build on its own changes nothing
until its digest is committed. The build uploads the local folder, so it needs
no access to the git repository.

On a fresh cluster the pod stays in `ImagePullBackOff` until the first build
has run and its digest is committed, because that build gets a different digest
from the one in git.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `FAH_TEAM_ID` | `11812` | Team to list |
| `FAH_DONOR` | `hybridpollo_alberto` | Donor to chart |
| `STATS_TIMEZONE` | `UTC` (`America/Chicago` in the Deployment) | Default time zone for grouping into hours and days; viewers can pick another |
| `SNAPSHOT_INTERVAL_SECONDS` | `3600` | How often to record the donor's totals |
| `TEAM_CACHE_SECONDS` | `600` | How long to reuse the team list |
| `TOP_N` | `50` | Members in the top list |
| `DB_PATH` | `/data/fah-stats.db` | SQLite file |
| `FAH_API_URL` | `https://api.foldingathome.org` | API base URL |
| `PORT` | `8080` | HTTP port |
