# Little Photo Club

A tiny Next.js photo booth: capture one or two photos, pick a frame, then download it or print it on the booth's thermal printer through the Pawie print service.

## Run locally

```bash
npm install
cp .env.example .env.local
```

Fill in the Pawie print service settings in `.env.local` (see below), then start the app:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and allow camera access. The browser camera requires `localhost` or HTTPS.

## Printing

The server sends each print to the Pawie print service, which queues it for the booth printer. Because nothing connects to the printer directly, printing works from any server, Vercel included. Set these in `.env.local` locally and in the Vercel project's environment variables:

- `PAWIE_URL`: base URL of the Pawie API.
- `BUSINESS_ID`, `BRANCH_ID`: the business and branch the printer belongs to.
- `PAWIE_API_KEY`: API key, sent as a bearer token. Keep it secret; it is only used on the server.
- `PRINTER_ID`: the printer to send jobs to.
- `PRINT_PIN`: staff PIN asked for on every print. It is checked only on the server and never sent to the browser. After 5 wrong PINs, that device is locked out of printing for 5 minutes.
- `PRINTER_WIDTH`: paper width in dots; `576` for most 80 mm printers (the default), `384` for 58 mm.

The print button only appears when all five Pawie settings and `PRINT_PIN` are present when the app is built. Before sending, the server shrinks the print version of the frame to `PRINTER_WIDTH` and dithers it with a tone curve tuned for thermal paper, so the service receives a black-and-white PNG. Each tap on Print gets its own idempotency key, `photo-<id>`; if the request fails on the way, the server retries once with the same key so the job still prints only once.
