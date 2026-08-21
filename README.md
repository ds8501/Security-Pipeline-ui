# Security Pipeline — UI

Standalone frontend dashboard for the **Security Pipeline** (Gate 1 scanning + Gate 2 AI red-team review).
The backend (`scanner-service`) lives in a separate repository and exposes the API this UI calls.

## Screens
- **Trigger panel** — run a Gate 1 or Gate 2 scan (repo URL, branch, base branch, mode).
- **Dashboard** — scan runs with verdict badges and pass/fail/skip counts.
- **Pipeline checks** — live, per-step status (Gate-1 tools, L1–L7 layers, red-team, proof, verdict).
- **Findings** — severity, layer, CWE/OWASP, evidence, suggested fix, and a **Download PDF Report** button.

## Run it

The UI is plain static HTML/JS — serve the folder any way you like:

```bash
# option A: npm (uses `serve`)
npm start            # → http://localhost:3000

# option B: python
python3 -m http.server 3000
```

Then open http://localhost:3000.

## Point it at your backend

The UI talks to the `scanner-service` backend. Set the API base URL in `index.html`:

```html
<script>window.SECGATE_API_BASE = 'http://localhost:8080/api';</script>
```

(or leave the default `http://localhost:8080/api`). Change the host/port if your backend runs elsewhere.

> **CORS:** because the UI and backend are now separate origins, the backend must allow this origin.
> If you see CORS errors in the browser console, enable CORS on `scanner-service` for the UI's origin
> (e.g. `http://localhost:3000`).

## Files
- `index.html` — markup + backend URL config
- `app.js` — dashboard logic, polling, PDF report generation
- `styles.css` — styling
