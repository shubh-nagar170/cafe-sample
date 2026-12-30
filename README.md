# Sage & Spoon Cafe — QR-Table Ordering Storefront

A production-ready, zero-dependency, Vercel-deployable cafe website built with **plain HTML, CSS, and JavaScript** plus an optional **Google Apps Script** backend (Google Sheets), matching the signature sage-green & warm-cream editorial layout.

## Local Development

```bash
npm run build   # Generates js/config.js (defaults to Demo Mode when API_URL is empty)
npm test        # Runs automated node:vm sandbox, security, and static audits
npm start       # Serves locally on http://127.0.0.1:4173
```

## Key Features

- **Mockup-Matched Design**: Botanical sage two-row header (`←` / `SAGE & SPOON` / `Login` + `≡` / `HOME • MENU • ABOUT • VISIT` / cart), full-bleed overhead garden bowl hero, overlapping rounded deep-sage info card, and the curved warm-cream **`Specials`** tab notch flowing straight into the menu grid, followed by About Us, Visit Us (illustrated sage map), and Footer.
- **Silent QR Table System (`?table=1..50`)**: Stored only in `sessionStorage` (`ca_table`) with 3-hour TTL; stripped from URL bar; never displayed anywhere to customers.
- **Order Gate**, **Cross-Tab Cart (`ca_cart`, 3h TTL)**, **Login / My Account / Logout**, **`Online Pay (UPI)` / `Counter Pay`**, **Sample Payment Sheet (`pay_DEMO...`)**, **Zero `innerHTML` / Zero `console.*`**, and **strict `vercel.json` CSP headers**.

## Manual Deployment Steps

1. Paste [backend/Code.gs](backend/Code.gs) into a new Google Sheet's Apps Script editor, optionally set `OWNER_EMAIL`, run `setup()`, and deploy as a Web App (*Execute as: Me*, *Who has access: Anyone*).
2. In Vercel, set `API_URL` (and optionally `UPI_ID`, `WHATSAPP`, `CAFE_NAME` — see [.env.example](.env.example)), Build Command `npm run build`, Output Directory `.`.
3. Test on a real phone with printed QR codes (`?table=1` through `?table=50`).
