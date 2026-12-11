# Ukraine Ecovillage Impact Dashboard

An open, bilingual (EN / UK) dashboard for the ecovillage network of Ukraine: what the villages **produce and restore** (solar energy, trees, water), how they **trade and help each other** (local vouchers), what **funding** they raised, and which **birds** are heard around them. Every figure comes from a public blockchain or platform, so anyone can check it.

**Live:** https://ecoimpact.genukraine.com.ua

> Українською: відкрита двомовна панель впливу екопоселень України — сонячна енергія, відновлення природи, місцева економіка, фінансування та моніторинг птахів. Усі цифри беруться з публічних блокчейнів і платформ. Нижче — як запустити, оновити дані й адаптувати панель для своєї мережі.

It is a plain static site — HTML, [Tailwind](https://tailwindcss.com) (CDN), [Chart.js](https://www.chartjs.org), [Leaflet](https://leafletjs.com) + [MapLibre](https://maplibre.org). No build step, no framework. One small serverless function (`api/data.mjs`, Vercel) serves fresh data.

## Data sources

| Block | Source | How it is loaded |
|---|---|---|
| Solar energy | [Arkreen](https://arkreen.com) (DePIN solar meters, AKRE rewards) | snapshot: `data/arkreen-miners.json`, `data/arkreen-monthly.json` |
| Verified impact claims | [Hypercerts](https://hypercerts.org) on Celo | snapshot: `data/hypercerts.json` |
| Tree planting projects | [Silvi](https://silvi.earth) public API | snapshot: `data/silvi.json` |
| Eco-credit sales | INAT marketplace on Celo (via [Blockscout](https://celo.blockscout.com)) | snapshot: `data/inat.json` |
| Local economy | [Sarafu Network](https://sarafu.network) vouchers, pools and activity reports | snapshots: `data/sarafu-pools.json`, `data/sarafu-reports.json` |
| Donations | [Giveth](https://giveth.io) | static values in `js/api.js` (`BLOCKCHAIN_CONFIG.giveth`) — update by hand |
| Grants | [Karma](https://www.karmahq.org) (GAP API) | live, in the browser |
| Bird monitoring | [BirdWeather](https://www.birdweather.com) stations | live, in the browser |
| Places and hromadas | hand-curated registry of places and their IDs on each platform; hromada boundaries and population from [KSE Loc Data Hub](https://github.com/kse-ua/KSE-Loc-Data-Hub) (MIT); hromada eco goals from [hromada-strategy-collab](https://doi.org/10.5281/zenodo.22552879) (CC BY 4.0) | `data/locations.json`, `data/hromadas.geojson` (built by `scripts/build-hromadas.py` from `scripts/hromada-ecogoals.json`) |

Browsers are rate-limited by Blockscout (HTTP 429), and some APIs do not allow cross-origin requests, so the page does not call them directly. It asks **`/api/data?name=<source>`** (`api/data.mjs`, a Vercel function), which fetches the source server-side and returns the same JSON as the snapshot. Vercel's CDN caches each answer for 1–6 hours and refreshes it in the background, so visitors get an instant answer and the upstream APIs are hit rarely. If `/api` is unavailable (an error, or the site is served as plain files), the page falls back to the **JSON snapshot** in `dashboard/data/`, then to the demo values in `js/data.js`. Karma and BirdWeather allow browser requests and are read live.

On Vercel, add the Silvi keys (`SILVI_KEY_*`, see below) as Environment Variables of the project.

## Buy eco-credits (Regen Bank)

Each project in the *Eco-credit sales (INAT)* list has a **Buy** button. It opens a checkout (`js/regenbank.js`) that buys the project's stewardship credits on the same Celo Marketplace contract that [Regen Bank](https://app.regentokenomics.org) uses: the buyer approves USDC, then `buyCredits(listingId, amount)` sends 100% of the price to the project, 10% on top to the cooperative fund (CoBank), and the ERC-1155 credits to the buyer's wallet. It needs a browser wallet (MetaMask, Rabby, Valora, MiniPay); no keys or backend are involved. Payment methods are pluggable (`PAYMENT_METHODS`); card payments are planned as a second method.

## Run it locally

```bash
cd dashboard
python3 -m http.server 8000
# open http://localhost:8000   (add ?lang=uk for Ukrainian)
```

Any static file server works. To deploy, publish the `dashboard/` folder (a `vercel.json` with `outputDirectory: dashboard` is included).

## Update the data

The live site refreshes itself through `/api/data`. The snapshots in `dashboard/data/` are only the fallback; to regenerate all of them with the same code the function uses:

```bash
node scripts/build-snapshots.mjs            # all sources, or e.g.: node scripts/build-snapshots.mjs silvi inat
```

The older per-source scripts still work:

Scripts need Node.js 18+ (and `bash`, `curl`, `python3` for the two `.sh` scripts). Run them from the repository root; each one rewrites a file in `dashboard/data/`.

```bash
bash scripts/fetch-arkreen-miners.sh        # Arkreen sites: totals + 30-day rewards
node scripts/fetch-arkreen-monthly.mjs      # monthly generation per site (run after the line above)
node scripts/fetch-chain-snapshots.mjs      # Hypercerts + Sarafu pools (Blockscout)
node scripts/fetch-inat.mjs                 # INAT eco-credit sales
bash scripts/fetch-sarafu-reports.sh        # Sarafu activity reports
node scripts/fetch-silvi.mjs                # Silvi projects (needs API keys, see below)
python3 scripts/build-hromadas.py           # links places to hromadas, builds data/hromadas.geojson (pip install shapely)
```

**Silvi API keys.** Silvi issues one key per project (ask them at support@silvi.earth). Put them in a `.env` file at the repository root — it is git-ignored — one per line:

```
SILVI_KEY_MYPROJECT=silvi_...
```

See `.env.example`. Never commit keys.

## Adapt it for your own network

1. **Wallets and contracts** — `js/api.js` (`BLOCKCHAIN_CONFIG`): Arkreen owner addresses (also in `scripts/fetch-arkreen-miners.sh`), Hypercert contract and token IDs, INAT marketplace, Sarafu pools and vouchers, Giveth projects, Karma community slug, BirdWeather stations (`BIRD_STATIONS`).
2. **Map content** — `js/data.js`: ecovillages, solar stations, rainwater systems and Silvi projects.
3. **Texts and languages** — `js/i18n.js`. English is the source language and also the key: `T('English text')` returns the Ukrainian text when the UI is Ukrainian. To add a language, add a dictionary and extend the `detect()` function.

## Project layout

```
dashboard/
  index.html        page and static texts
  js/api.js         data sources, snapshot loaders, live fetches
  js/app.js         rendering of all blocks
  js/charts.js      Chart.js charts
  js/map.js         Leaflet map and layers
  js/i18n.js        EN / UK translations
  js/regenbank.js   Regen Bank checkout: buy INAT eco-credits from the dashboard
  js/data.js        demo values and map points
  data/             JSON snapshots (generated by scripts/)
api/data.mjs        Vercel function: fresh data per source, CDN-cached
api/_lib/sources.mjs  data builders shared by the function and scripts/build-snapshots.mjs
scripts/            snapshot generators
```

Local-only material (API keys in `.env`, notes in `private/`, raw data in `import/`) is git-ignored and never published.

## Analytics

The page includes the [Vercel Web Analytics](https://vercel.com/docs/analytics) snippet (cookie-less page-view counts). It only works when the site is hosted on Vercel with Web Analytics enabled; elsewhere it is a harmless 404. Remove the two `<script>` lines in `dashboard/index.html` if you fork and do not want it.

## Contributing

Issues and pull requests are welcome — new data sources, translations, accessibility, and design improvements especially. Please keep the site dependency-free (no build step) and put any text that users see through `T()`.

## Credits and licence

Built by [GEN Ukraine](https://genukraine.com.ua) network & [Web3 Institute](https://www.w3i.network/org/web3-institute). Data belongs to the respective platforms and communities; map tiles by [OpenFreeMap](https://openfreemap.org) © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors; Ukraine border from geoBoundaries.

Code is released under the [MIT License](LICENSE).
