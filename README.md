# Little Photo Club

A tiny Next.js photo booth: capture two photos, preview them in a boarding-pass frame, and send the receipt directly to a network thermal printer.

## Run locally

```bash
npm install
cp .env.example .env.local
```

Set `PRINTER_IP` in `.env.local` to the printer's IP address, then start the app:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and allow camera access. The browser camera requires `localhost` or HTTPS.

## Direct printer connection

The Next.js server opens a TCP connection directly to the configured printer; no printer bridge or browser plugin is used. Run the server on the same LAN as the printer. The printer must accept ESC/POS raster commands over raw TCP (commonly port `9100`).

- `PRINTER_IP`: printer's IPv4 or IPv6 address.
- `PRINTER_PORT`: raw TCP port; defaults to `9100`.
- `PRINTER_WIDTH`: ticket content width in dots; use `384` for many 58 mm printers or `576` for many 80 mm printers.
- `PRINTER_HEAD_WIDTH`: raster width sent to the printer; defaults to `PRINTER_WIDTH`. Set to `576` when a 384-dot (58 mm) roll is centered inside an 80 mm printer, so the ticket is padded and centered on the wider printhead. For a dedicated 58 mm printer, leave it at `384`.

The ticket is sent as a monochrome raster image and the app sends a cut command after printing. Printer support and cut behavior vary by model; check the printer's documentation if the output is blank or does not cut.

Printing will not work from a hosted server unless that server can reach the printer on its LAN. For a booth, run the Next.js server on the booth computer and open it from that computer or another device on the same network.
