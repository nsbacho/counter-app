# Rep Counter

An iPhone web app for counting push-ups, squats and any other reps, with totals for today, this week, month, year and all time, plus charts. It installs to the home screen, works offline and keeps all data on the phone. See [docs/PLAN.md](docs/PLAN.md) for the agreed plan.

## Use it on an iPhone

1. Open the hosted app in Safari (GitHub Pages, see below).
2. Tap **Share**, then **Add to Home Screen**.
3. Open it from the home screen. It runs full screen and works without a connection.

Data lives in the browser storage of that home-screen app. iOS can't back it up silently, so the app reminds you instead: when a backup is due (weekly by default; daily, monthly or off in **Settings → Backup**), Today shows a banner with **Back up now**, which saves a backup file through the share sheet (for example to iCloud Drive). **Restore from backup** brings it back on a new phone.

## Hosting (GitHub Pages)

The app is plain static files with no build step, so GitHub Pages can serve the repository as is:
**Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
The app is then at `https://<user>.github.io/counter-app/`.

## Develop

```sh
npm start        # serves the folder at http://localhost:8080
npm test         # unit tests for dates, totals, charts data and storage (Node 20+)
```

With every release, bump `VERSION` in `sw.js` (and `APP_VERSION` in `js/app.js`). The service worker fetches network-first and falls back to its saved copy when offline or when the network takes longer than 2.5 seconds. The saved copy is replaced only when `VERSION` changes. Avoid removing page elements that older scripts expect without a fallback.

## Layout

| Path | What it does |
|---|---|
| `index.html`, `css/app.css` | Page shell and styles (light and dark) |
| `js/app.js` | Screens, routing, sheets, undo toast, export/import |
| `js/store.js` | Data model and all changes; backup and CSV format |
| `js/db.js` | IndexedDB storage: all-or-nothing writes, reconnects if the phone drops the connection; localStorage/memory only where IndexedDB doesn't exist |
| `js/stats.js`, `js/dates.js` | Totals, buckets, moving average, heatmap days; local-time date maths |
| `js/charts.js` | Hand-drawn SVG heatmap, trend and comparison charts |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline cache and home-screen install |

## Data safety

- A change is shown only after it is saved. If saving fails, the app says so and offers to try again.
- Entries that can't be read are set aside in storage, not deleted. **Settings → Your data** shows how many, and backups include them.
- Each entry counts on the calendar day where it was logged, even when viewed in another time zone.
- Every site at `https://<user>.github.io` shares one browser storage area. If you publish other projects there, consider giving this app its own address. Data doesn't move with the address: back up first, then restore at the new one.

## Ready for later

Every record has a UUID, `createdAt`/`updatedAt` and a `userId` (null for now), and entries keep the time zone they were logged in, so device sync, accounts and more users can be added without changing the data format. Storage goes through one small adapter (`js/db.js`) that a sync layer can wrap.
