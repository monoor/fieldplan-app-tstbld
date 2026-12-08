# Fieldplan (v2) - TEST BUILD

Staging copy of [fieldplan-app](https://github.com/monoor/fieldplan-app): changes are tried here first. Do not edit by hand; it is overwritten by scripts/stage-to-test-repo.sh.

Site CAD for low-voltage, electrical, security and smart-home installs. TypeScript rewrite of the single-file v1 app: a Fastify + SQLite server, a React web app, user accounts, client share links, an audit log, and a device catalog that can import products from vendor pages.

**Status:** M1 — the plan editor works: draw walls, doors, windows, areas, devices, cables, labels and measurements; coverage cones stop at walls; devices have editable inputs/ports; autosave with undo/redo. See [ROADMAP.md](ROADMAP.md).

## Install on Unraid
1. Make the package public once: GitHub → your profile → Packages → `fieldplan-app-tstbld` → Package settings → Change visibility → Public.
2. Copy `unraid/fieldplan-app-tstbld.xml` to `/boot/config/plugins/dockerMan/templates-user/` on the server, then Docker → Add Container → choose **fieldplan-app-tstbld**.
3. Defaults: port 6303 (v1 stays on 6301), data in `/mnt/user/appdata/fieldplan-app-tstbld`. Open the Web UI and create the admin account.
4. Updates: Docker tab → check for updates → Apply.

Back up the data folder (`fieldplan.db`, `files/`, `auth-secret`).

## Offline tablets
- Open the app **over HTTPS** (reverse proxy, Cloudflare tunnel or `tailscale serve`) and use *Add to Home Screen* / *Install*. Browsers only allow the offline app shell on HTTPS or localhost; on plain `http://` the editor still keeps unsent edits on the device, but the app can't start with no connection.
- Open a project in the editor once while online: its records and underlay images are kept on the device. With no signal you can reopen it, keep drawing, and the header shows *Offline — N changes saved on this device*.
- On reconnect the edits are sent automatically. If someone else changed the same item meanwhile, the newest edit wins and the header shows *N overwritten*. Signing out clears the device copy.

## Building lock
Walls, doors/windows, floors and the plan image can be frozen so later phases can't move them. The top bar shows 🔒 / 🔓.
- **Automatic (default):** locked in Systems and Install, editable in Draw building (switching back asks first).
- **Manual:** Canvas & scale → Building lock → Manual, then lock and unlock with the top-bar button in any phase.
- Any single wall, opening, floor or plan image can also be locked from the Inspector.
- Anyone who can edit the project can unlock. The lock settings sync with the project; the server refuses edits to locked building records from stale or offline devices, and those devices get the locked version back (the automatic lock is a per-phase editor rule, so the server only enforces manual and per-item locks).

## Settings (environment variables)
| Variable | Purpose |
|---|---|
| `PUBLIC_URL` | `https://…` when behind a reverse proxy (turns on Secure cookies/HSTS) |
| `TRUST_PROXY` | Number of proxy hops in front (usually `1`) |
| `ANTHROPIC_API_KEY` | Optional: Claude reads product pages and datasheets during import. Can also be set in Settings → Connection & API key (stored in `/data`, wins over this variable) |
| `GEMINI_API_KEY` | Optional: Google Gemini as an alternative to Claude for import (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`). Choose the provider in Settings → Import & AI; the key can also be saved in Settings → Connection & API keys |
| `CLAUDE_MODEL`, `CLAUDE_DAILY_LIMIT` | Model and daily call cap (also editable in Settings) |
| `IMPORT_ALLOWED_DOMAINS` | Comma list; empty = any public site |
| `MAX_UPLOAD_MB`, `PUID`, `PGID`, `PORT`, `DATA_DIR`, `AUTH_SECRET`, `LOG_LEVEL` | See `apps/server/src/config.ts` |

## Develop
```
npm ci && npm run build
npm run dev:server   # :8080
npm run dev:web      # :5173, proxies /api
npm test             # vitest
```
Layout: `packages/shared` (data model, roles, catalog types, v1 converter) · `apps/server` · `apps/web`.

## Security notes
Closed sign-up (first admin via setup screen, locked afterwards) · Better Auth sessions, optional TOTP 2FA, login rate limits · roles admin/designer/viewer enforced server-side · CSP with `script-src 'self'`, same-origin checks on writes · share tokens stored hashed, expiring, revocable, stripped of prices/notes · uploads sniffed by content (no SVG/HTML) · web import is SSRF-hardened (public addresses only, ports 80/443, redirect re-checks, size/time caps) · Claude output is validated and never executed; API key is env-only · audit log of sign-ins, edits, shares, imports.
