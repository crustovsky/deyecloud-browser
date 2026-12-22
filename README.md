# Deye Cloud browser

A small, self-hosted energy dashboard for Deye hybrid inverters. A Cloudflare Worker pulls 5 minute history from the Deye Cloud OpenAPI, keeps it in a D1 database for as long as you like, and serves a few static pages: a live power flow, a day chart with tariff zones, daily totals split by tariff zone, and battery throughput. It is read-only against Deye and never changes inverter settings.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/crustovsky/deyecloud-browser)

![Live power flow](docs/live.png)

- **Live**: four gauges (solar, grid, battery, house) with animated flow wires, in the style of the inverter's own panel, today's totals and a Fetch now button
- **Day**: PV, house, grid and battery power for any day, state of charge underneath, peak tariff hours shaded, outages shown as grey bands instead of being drawn through
- **Totals**: energy per day, grid import split into peak and off-peak hours, self-sufficiency, and a table with every number, including how long each day went without data
- **Cost**, if you enter your prices: what each day cost, the total for any range and the average price per imported kWh
- **Battery**: daily charge and discharge, round trip, lowest state of charge per day
- Private by default: only visitors authenticated by [Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) see anything
- Light and dark mode, works on a phone
- Two siblings read other devices the same way and use this one's readings to tell where their energy came from: [goe-browser](https://github.com/crustovsky/goe-browser) (go-e car charger) and comfortcloud-browser (Panasonic Aquarea heat pump)
- Fits in the free tiers of Workers and D1; about 9,000 Deye API calls a month

<details>
<summary>More screenshots</summary>

![Day view](docs/day.png)

![Daily totals](docs/totals.png)

![Battery](docs/battery.png)

![Live, dark mode](docs/live-dark.png)

</details>

## Before you deploy

1. Create a developer application at [developer.deyecloud.com](https://developer.deyecloud.com) and note its **App ID** and **App Secret**. It needs station monitoring; device monitoring does no harm; it needs no control permissions.
2. Have your Deye Cloud account email and password ready. The Worker hashes the password with SHA-256 before sending it, as the API requires.
3. Find your region's API host. EU accounts use `https://eu1-developer.deyecloud.com`.

## Deploy

### With the Deploy to Cloudflare button

The button forks this repository into your GitHub or GitLab account, creates the D1 database, builds the site and deploys the Worker to a `*.workers.dev` address. Every push to the new repository redeploys it. On the setup screen, set the variables listed under [Configuration](#configuration); the defaults suit a Polish G12 tariff.

After the deploy:

1. Add the four secrets under the Worker's **Settings → Variables and Secrets**: `DEYE_APP_ID`, `DEYE_APP_SECRET`, `DEYE_EMAIL`, `DEYE_PASSWORD`.
2. [Turn on Cloudflare Access](#turn-on-cloudflare-access). Until you do, the Worker only shows a "This dashboard is private" page.
3. Wait for the cron, which runs every 5 minutes. The first runs backfill history from `BACKFILL_FROM`; see [How long the first fill takes](#how-long-the-first-fill-takes).

### Manually

Needs Node.js 22.23 or newer (`.nvmrc` names a version that works).

```sh
git clone https://github.com/crustovsky/deyecloud-browser && cd deyecloud-browser
npm install
npx wrangler login
cp wrangler.jsonc wrangler.local.jsonc       # your copy, ignored by git
npx wrangler d1 create deyecloud-browser     # paste the database_id into wrangler.local.jsonc
npm run wrangler secret put DEYE_APP_ID
npm run wrangler secret put DEYE_APP_SECRET
npm run wrangler secret put DEYE_EMAIL
npm run wrangler secret put DEYE_PASSWORD
npm run deploy
```

`wrangler.local.jsonc` is where your own settings go: the database id, `SITE_TITLE`, `BACKFILL_FROM`, a custom domain, `workers_dev: false`, anything. Every npm script uses it when it exists and falls back to the committed `wrangler.jsonc` otherwise, so your values never have to be pushed. `npm run wrangler <args>` runs any wrangler command against the same file.

The Worker creates its tables on first use; there is no migration step.

### How long the first fill takes

Each cron run fetches six days of history, one day per API call with a short pause between calls, and the cron fires every 5 minutes. So the backfill advances about six days every 5 minutes:

| History to fetch | Time until live |
| ---------------- | --------------- |
| 30 days (the default) | about 25 minutes |
| 3 months | about 1 hour 20 minutes |
| 1 year | about 5 hours |

Until it catches up, the Live page shows the newest frame fetched so far ("reading from 12 d ago") and the footer says "backfill in progress". The **Fetch now** button pulls three more days per press, at most once a minute. From the command line, `POST /api/ingest?chunks=30` pulls thirty days in one go (through Access you need a [service token](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/) or a browser session). The whole fill costs one API call per day of history plus one for the token, well inside Deye's limits.

## Turn on Cloudflare Access

1. In the dashboard go to **Workers & Pages** and select the Worker.
2. Open the **Access** tab and select **Protect this Worker behind Access**.
3. Change the scope to **All traffic**. The default, **Previews only**, leaves the main address unprotected.
4. Under **Authentication policy**, choose who may sign in: your Cloudflare account members, specific emails, or an email domain.
5. Select **Apply Access**.

This protects every address the Worker answers on, including custom domains. To use your own domain, add it in the Worker's **Domains** tab, or put it in your `wrangler.local.jsonc` and turn the `workers.dev` address off so there is a single way in:

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "energy.example.com", "custom_domain": true }]
```

If you really want a public dashboard, set `ALLOW_PUBLIC` to `true`.

## Configuration

Variables in `wrangler.jsonc`, in your `wrangler.local.jsonc`, or on the Worker's **Settings → Variables** page:

| Variable           | Default                               | Meaning |
| ------------------ | ------------------------------------- | ------- |
| `ALLOW_PUBLIC`     | `false`                               | `true` serves visitors without Cloudflare Access. |
| `SITE_TITLE`       | (empty)                               | Name in the top bar. Empty uses the plant name from Deye Cloud. |
| `DEYE_BASE_URL`    | `https://eu1-developer.deyecloud.com` | OpenAPI host for your region. |
| `DEYE_POWER_UNIT`  | `W`                                   | Unit of power values from the API, `W` or `kW`. If PV reads 1000x off, flip it and re-run the backfill (see below). |
| `STATION_NAME`     | (empty)                               | Plant name, only if the account has several. Empty picks the first. |
| `BACKFILL_FROM`    | (empty)                               | First day of history to fetch, `YYYY-MM-DD`. Empty means the last 30 days. |
| `TIMEZONE`         | `Europe/Warsaw`                       | IANA timezone of the plant. Day boundaries and tariff zones follow it. |
| `OFFPEAK_HOURS`    | `22-6,13-15`                          | Cheap tariff hours in local time, `start-end` ranges separated by commas, ranges may wrap midnight. Empty means a flat tariff (everything counts as peak). |
| `OFFPEAK_WEEKDAYS` | (empty)                               | Days that are off-peak all day, e.g. `sat,sun` for a weekend tariff (Polish G12w). |
| `OFFPEAK_DATES`    | (empty)                               | Dates that are off-peak all day, `YYYY-MM-DD` separated by commas. Public holidays differ by country, so list your own. |
| `NETTING`          | `none`                                | `hour` nets import against export inside each clock hour, see [Hourly netting](#hourly-netting). |
| `TARIFF`           | (empty)                               | Prices as JSON, see [Prices and cost](#prices-and-cost). Empty shows no cost anywhere. |
| `GAUGE_PV_KW`      | `5`                                   | Full scale of the solar gauge, usually the array size in kWp. |
| `GAUGE_GRID_KW`    | `12`                                  | Full scale of the grid gauge. |
| `GAUGE_LOAD_KW`    | `12`                                  | Full scale of the house gauge. |

Secrets: `DEYE_APP_ID`, `DEYE_APP_SECRET`, `DEYE_EMAIL`, `DEYE_PASSWORD`. They live on the deployed Worker (`wrangler secret put` or the dashboard). The same four names in a local `.dev.vars` file serve only `npm run dev` and `npm run probe` on your machine and are never uploaded.

### Checking units and signs

Deye's API documentation does not state units or sign conventions. Before trusting the totals, run the probe once from your machine:

```sh
cp .dev.vars.example .dev.vars    # fill in the four secrets (or export them in your shell)
npm run probe
```

It makes four read-only API calls and prints the raw station list, latest data and a few history frames, with notes on what to look for. The dashboard uses: grid positive = import, battery positive = discharging, matching the Deye web export.

On the inverters checked so far the API returns watts, `batteryPower` signed (negative while charging), and only the grid magnitude: `gridPower` is null and `purchasePower` equals `wirePower` in every frame. The Worker therefore takes the grid direction from the power balance (house load minus PV minus battery), which is exact apart from the inverter's own losses of around 100 W.

After changing `DEYE_POWER_UNIT` or `BACKFILL_FROM`, delete the cursor to fetch again:

```sh
npx wrangler d1 execute deyecloud-browser --remote --command "DELETE FROM meta WHERE key = 'cursor'"
```

After changing `OFFPEAK_HOURS`, `OFFPEAK_WEEKDAYS`, `OFFPEAK_DATES`, `NETTING` or `TIMEZONE`, recompute the totals from the stored readings instead; no API calls needed:

```sh
curl -X POST "https://<your worker>/api/rollup?from=2026-01-01&to=2026-12-31"
```

(Through Access you need a [service token](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/) or a browser session; the simplest way is the browser's developer console on the dashboard.) Rows are overwritten in place, so nothing is ever duplicated.

### Prices and cost

Set `TARIFF` to see money next to the kWh: a cost column and total on Totals, today's cost on Live, and a `cost` object on every day the API returns. It is JSON, as text in a variable:

```jsonc
// Polish G12: two zones, standing charges, export not valued
"TARIFF": "{\"currency\":\"PLN\",\"periods\":[{\"from\":\"2026-01-01\",\"peak\":1.077,\"offpeak\":0.636,\"fixed_per_month\":34.49}]}"

// UK Economy 7 with a price change in April and a flat export rate
// (with OFFPEAK_HOURS set to your seven night hours, e.g. "0-7")
"TARIFF": "{\"currency\":\"GBP\",\"periods\":[{\"from\":\"2026-01-01\",\"peak\":0.31,\"offpeak\":0.14,\"fixed_per_month\":16.5,\"export\":0.15},{\"from\":\"2026-04-01\",\"peak\":0.29,\"offpeak\":0.13,\"fixed_per_month\":17.2,\"export\":0.15}]}"
```

In `wrangler.local.jsonc` it can also be a plain JSON object instead of text.

| Field | Meaning |
| ----- | ------- |
| `currency` | ISO 4217 code (`PLN`, `EUR`, `GBP`). Amounts are formatted for the visitor's locale. |
| `periods[].from` | First day the prices apply, `YYYY-MM-DD` in `TIMEZONE`. A day uses the last period that starts on or before it, so a price change never re-prices history. Days before the first period have no cost. |
| `peak`, `offpeak` | Price per kWh as you pay it: every per kWh component of the bill added up, tax included. A flat tariff needs only `peak`. |
| `fixed_per_month` | Standing charges per month, spread evenly over the days of each month. Optional. |
| `export` | Credit per exported kWh (a flat feed-in rate). Optional; without it export is not valued. |

Cost is worked out when a page asks for it and never stored, so editing `TARIFF` takes effect at once, with no rollup. Not supported: three or more zones (Polish G13), prices that change by the hour (dynamic tariffs, market priced export) and tiered prices.

### Hourly netting

Many markets with net billing (Poland among them) do not bill what flowed in and out, but the balance of each clock hour: solar spilling to the grid at 11:10 and a kettle importing at 11:40 cancel out, and only the difference counts, as import or as export. By default the totals count every 5 minute sample on its own, which reads higher on both import and export than such a bill. Set `NETTING` to `hour` and recompute the totals (`POST /api/rollup`) to sum each clock hour first; the totals then follow the grid operator's hourly report instead of the inverter's own counters. What remains is measurement: the accuracy of the current clamps, the grid direction derived from the power balance, and missed frames.

## How it works

```
Deye Cloud OpenAPI  <--  Worker (cron every 5 min)  -->  D1 (readings, daily, meta)
                                   |
                   static Astro pages + /api/* on one hostname, behind Access
```

**Ingest.** One function serves the cron, the Fetch now button and the initial backfill. A cursor in the `meta` table records how far history has been fetched. Each run asks `station/history/power` for the window from one hour before the cursor (so frames that Deye fills in late are caught) to at most one day ahead, upserts the frames on their timestamp, moves the cursor and repeats a few times. An empty database starts the cursor at `BACKFILL_FROM`. The same loop therefore handles the first fill, catching up after an outage and the normal 5 minute increment.

**Daily totals.** Energy is integrated in the Worker from the 5 minute samples: kW × gap to the next sample, with gaps capped at 10 minutes so outages do not inflate totals. Each sample's tariff zone comes from its local hour and day in `TIMEZONE`, so daylight saving changes are handled. Totals are recomputed for every day a run touched.

**Time.** Readings are keyed by the unix timestamp Deye sends, so the clock change does not duplicate or drop anything: the day DST ends is simply 25 hours long on the chart and in the totals, and the hour that repeats on the wall clock is two distinct hours of samples. Only tariff zones and day boundaries use local time.

**Gaps.** Deye's own charts draw a line through missing frames. Here two or more consecutive missing frames are a gap: the Day page shades it grey and breaks the lines, and `/api/day` returns it under `gaps`. A single missing frame is not drawn: the logger's upload cycle runs a few seconds longer than 5 minutes, so about every three hours one upload slides into the next slot and leaves an empty one. The Totals table counts every missing minute, single frames included, so days with an outage, an inverter switched off or a logger that lost signal stand out.

**Rate limits.** On HTTP 429 or 5xx the run stops, honours `Retry-After` or backs off exponentially up to 30 minutes, and the next cron resumes. The Worker counts API calls per day and keeps any rate limit headers it sees; both show at `/api/status`. Deye's preliminary policy is 100,000 calls a month and 60 a minute; the 5 minute cron uses about 9,000.

**Deye API notes**, verified against the Swagger spec at `https://eu1-developer.deyecloud.com/v2/api-docs`:

- Every endpoint is a POST with a JSON body and a `Bearer` token. Tokens last about 60 days and are cached in D1.
- Errors arrive as HTTP 200 with `{ "success": false, "code": "...", "msg": "..." }`, so the client checks `success` on every response.
- `station/history/power` takes unix second timestamps, allows up to 12 months per call, and returns 5 minute frames with generation, consumption, grid, purchase, wire (feed-in), battery, charge, discharge and SOC fields.
- The spec does not state units, sign conventions or the timestamp format, hence the probe script. Observed: watts, unix seconds, signed `batteryPower`, grid magnitude only (see above). The client also accepts kW, milliseconds, date strings and a signed `gridPower` should another firmware send them.

**Pages.** The Astro build is embedded in the Worker bundle rather than served through Workers static assets. Workers with static assets run behind a router that does not pass the Access identity to the Worker, which would defeat the private-by-default check. The whole site is about 100 KB, so shipping it inside the Worker costs nothing.

**API** (same origin, behind Access): `GET /api/config`, `GET /api/status`, `GET /api/latest`, `GET /api/day?date=YYYY-MM-DD`, `GET /api/daily?from=&to=`, `POST /api/ingest?chunks=` (at most once a minute), `POST /api/rollup?from=&to=`.

**Storage.** Three D1 tables: `readings` (one row per 5 minute frame: ts, pv_kw, load_kw, grid_kw, battery_kw, soc), `daily` (per local day: energy totals, import split by zone, SOC range, sample count), `meta` (cursor, token, station, last run, counters). A year of readings is about 105,000 rows, far inside the free D1 tier.

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars    # fill in the secrets
npm run dev                       # builds the site, then wrangler dev with a local D1
```

The dashboard is then at `http://localhost:8787`. `wrangler dev` uses a local, empty database; `curl -X POST "localhost:8787/api/ingest?chunks=30"` fills it. The `access.dev` block in `wrangler.jsonc` simulates a signed-in Access user; remove it to see what an unauthenticated visitor gets.

`npm run demo` builds the site and serves it at `http://localhost:8788` with generated data, without an inverter, a Worker or a database: about four months of a house with panels and a battery. `npm run demo -- --at 13:20` pretends it is that time today. The screenshots here are taken from it.

`npm test` runs unit tests for tariff zone assignment, day boundaries across daylight saving changes, the energy integration, hourly netting and cost. `npm run check` type-checks the site and the Worker.

### Project layout

```
worker/      Cloudflare Worker: Access gate, cron, Deye client, ingest, rollups, JSON API
site/        Astro pages, components and client-side chart code (uPlot and a small SVG bar chart)
test/        vitest unit tests
scripts/     probe.mjs, the one-off raw API dump; demo.mjs, the site on generated data
docs/        screenshots
```

## Limits

- Data freshness is bounded by the logger, which uploads every 5 minutes, and by Deye's server-side cache of plant data, also about 5 minutes. Fetch now cannot beat that.
- Only plant-level data is stored. Per-device detail (phase voltages, temperatures) is available from the API but not used.
- Totals are integrated from power samples, so they drift slightly from the inverter's own energy counters. Expect agreement within a few percent.

## License

[MIT](LICENSE)
