# Public link with Cloudflare Tunnel

The whole stack keeps running on one Windows laptop (Docker containers, embeddings, OCR, documents). Cloudflare Tunnel gives it a
public HTTPS address without opening ports on the router. The laptop must stay on, awake and online; when it
sleeps or shuts down, the public link shows a Cloudflare error until it is back.

```
Visitor ──HTTPS──▶ Cloudflare ◀══ outgoing tunnel ══ cloudflared (laptop) ──▶ Caddy :443 ──▶ nginx ──▶ backend
```

Privacy: documents, embeddings, OCR and speech-to-text stay on the laptop. To write an answer, the question and
the selected passages are sent to the hosted LLM provider (Groq, with Alibaba Cloud as fallback). Cloudflare
terminates HTTPS, so page traffic also passes through Cloudflare. Fine for demos; for confidential data use your
own server (or the university portal).

## What the project already does for the tunnel

- Caddy trusts `CF-Connecting-IP` only from private (local) peers and forwards the real visitor IP
  (`docker/caddy/Caddyfile`), so per-IP limits and the audit log see real visitors.
- Every port is bound to `127.0.0.1` (`docker-compose.yml`): the only way in from outside is the tunnel, so
  nobody on the network can fake the visitor-IP header or reach Postgres, Redis or Chroma.
- Guest free questions are counted per browser (anonymous cookie) with a higher per-IP ceiling, so a whole
  classroom on one Wi-Fi does not share 5 questions (`PUBLIC_ASK_PER_DAY`, `PUBLIC_ASK_PER_IP_DAY`).

## 1. Before going public (once)

In `.env`:

```bash
SECRET_KEY=<a new long random value>        # python -c "import secrets; print(secrets.token_urlsafe(48))"
ENV=production                              # optional: stricter checks
```

Docker Desktop and the stack must be running (`docker compose up -d`, which includes the Ollama container), `GROQ_API_KEY`
must be set in `.env`, and https://localhost must work.

## 2. Install cloudflared (once)

```powershell
winget install --id Cloudflare.cloudflared
cloudflared --version
```

## 3. Start a quick tunnel (no account, for demos)

```powershell
cloudflared tunnel --url https://localhost:443 --no-tls-verify --http-host-header localhost --origin-server-name localhost
```

It prints an address like `https://random-words.trycloudflare.com`. Keep this window open: closing it ends the
tunnel. The address changes every time the tunnel is restarted.

`--no-tls-verify` is needed because Caddy uses its local certificate for `localhost`; the connection from
cloudflared to Caddy never leaves the laptop.

## 4. Authorize the public tunnel domain in Firebase

Aether Link uses **Firebase Google Sign-In** as its sole authentication method. For the Google sign-in popup to work over a public tunnel:

1. Open **Firebase Console → Authentication → Settings → Authorized domains**.
2. Add your tunnel hostname (for example `random-words.trycloudflare.com` for a quick tunnel, or `aether.<your-domain>` for a named tunnel).
3. Ensure `.env` contains the public `VITE_FIREBASE_*` values (baked into the frontend build) and the server-side `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` values (read by the backend). If you change any `VITE_FIREBASE_*` variable, rebuild the frontend:

```powershell
docker compose up -d --build frontend
```

## 5. Keep the laptop online

- Plugged in. Settings → System → Power: Sleep **Never**.
- Control Panel → Power Options → "Choose what closing the lid does": **Do nothing** (then the lid can be closed).
- Docker Desktop → Settings → General: **Start Docker Desktop when you sign in**.

## 6. Permanent address (later)

A named tunnel keeps the same address: a free Cloudflare account and a domain added to Cloudflare.

```powershell
cloudflared tunnel login
cloudflared tunnel create aether-link
cloudflared tunnel route dns aether-link aether.<your-domain>
cloudflared service install          # starts with Windows
```

Point it at `https://localhost:443` with `noTLSVerify: true`, `httpHostHeader: localhost` and
`originServerName: localhost` in `%USERPROFILE%\.cloudflared\config.yml`.

## Check that it works

- Open the public address on a phone using mobile data (not the same Wi-Fi).
- Ask a guest question on the landing page; the backend log shows the phone's public IP, not `172.x`:
  `docker logs --tail 5 rag_backend`.
