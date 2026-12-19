import { createHash, timingSafeEqual } from "node:crypto";
import sharp from "sharp";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024;
const MAX_IMAGE_HEIGHT = 6000;
const PRINT_SERVICE_TIMEOUT_MS = 15_000;

// Thermal dots bleed, so prints come out much darker than the screen.
// PRINT_GAMMA lifts the midtones: raise it if prints are too dark, lower it if
// they look washed out.
const PRINT_GAMMA = 2.2;
// The most ink a photo's darkest shadow gets (0–1). Below 1, shadows keep a
// little texture instead of printing as solid black blobs.
const MAX_PHOTO_DARKNESS = 0.8;
// Near-white stays clean paper, so JPEG noise in the background does not turn
// into stray dots. Pure black (the ticket's text and lines) stays solid.
const HIGHLIGHT_CLIP = 235;
const SHADOW_CLIP = 8;

const toneCurve = Uint8Array.from({ length: 256 }, (_, value) => {
  if (value >= HIGHLIGHT_CLIP) return 255;
  if (value <= SHADOW_CLIP) return 0;
  const normalized = (value - SHADOW_CLIP) / (HIGHLIGHT_CLIP - SHADOW_CLIP);
  const lifted = normalized ** (1 / PRINT_GAMMA);
  return Math.round(255 * (1 - MAX_PHOTO_DARKNESS * (1 - lifted)));
});

// Floyd–Steinberg error diffusion with serpentine scanning: turns greys into
// dot patterns so photos keep their midtones instead of a hard black cut-off.
function dither(image: Buffer, width: number, height: number) {
  const levels = new Float32Array(image.length);
  for (let i = 0; i < image.length; i += 1) levels[i] = toneCurve[image[i]];

  const output = Buffer.alloc(image.length);
  for (let y = 0; y < height; y += 1) {
    const leftToRight = y % 2 === 0;
    const step = leftToRight ? 1 : -1;
    for (let i = 0; i < width; i += 1) {
      const x = leftToRight ? i : width - 1 - i;
      const index = y * width + x;
      const value = levels[index];
      const printed = value < 128 ? 0 : 255;
      output[index] = printed;

      const error = value - printed;
      const ahead = x + step;
      const behind = x - step;
      if (ahead >= 0 && ahead < width) levels[index + step] += (error * 7) / 16;
      if (y + 1 < height) {
        const below = index + width;
        if (behind >= 0 && behind < width) levels[below - step] += (error * 3) / 16;
        levels[below] += (error * 5) / 16;
        if (ahead >= 0 && ahead < width) levels[below + step] += error / 16;
      }
    }
  }
  return output;
}

// Staff unlock each print with PRINT_PIN. Too many wrong PINs from one address
// lock it out for a while, so a short PIN can't simply be guessed.
const MAX_PIN_FAILURES = 5;
const PIN_LOCKOUT_MS = 5 * 60 * 1000;
const pinFailures = new Map<string, { count: number; lockedUntil: number }>();

function clientAddress(request: Request) {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

function pinMatches(given: string, expected: string) {
  // Compare fixed-length hashes in constant time, so timing reveals nothing.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function lockoutSecondsLeft(address: string) {
  const entry = pinFailures.get(address);
  if (!entry || entry.lockedUntil <= Date.now()) return 0;
  return Math.ceil((entry.lockedUntil - Date.now()) / 1000);
}

function recordPinFailure(address: string) {
  const now = Date.now();
  const entry = pinFailures.get(address);
  // A lockout that has run out starts the count again.
  const lockoutOver = entry !== undefined && entry.count >= MAX_PIN_FAILURES && entry.lockedUntil <= now;
  const count = lockoutOver ? 1 : (entry?.count ?? 0) + 1;
  pinFailures.set(address, {
    count,
    lockedUntil: count >= MAX_PIN_FAILURES ? now + PIN_LOCKOUT_MS : 0,
  });
  // Keep the map small on a long-running server.
  if (pinFailures.size > 1000) {
    for (const [key, value] of pinFailures) {
      if (value.lockedUntil <= now) pinFailures.delete(key);
    }
  }
}

type PrintService = {
  jobsUrl: string;
  apiKey: string;
  printerId: string;
};

// The Pawie print service: jobs are queued in the cloud and printed by the
// booth printer, so this works from any server, Vercel included.
function printServiceConfig(): PrintService | null {
  const baseUrl = process.env.PAWIE_URL?.trim().replace(/\/+$/, "");
  const businessId = process.env.BUSINESS_ID?.trim();
  const branchId = process.env.BRANCH_ID?.trim();
  const apiKey = process.env.PAWIE_API_KEY?.trim();
  const printerId = process.env.PRINTER_ID?.trim();
  if (!baseUrl || !businessId || !branchId || !apiKey || !printerId) return null;

  const jobsUrl =
    `${baseUrl}/api/v1/businesses/${encodeURIComponent(businessId)}` +
    `/branches/${encodeURIComponent(branchId)}/print-jobs`;
  return { jobsUrl, apiKey, printerId };
}

async function sendPrintJob(service: PrintService, jobId: string, image: string) {
  const request = () =>
    fetch(service.jobsUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${service.apiKey}`,
        "content-type": "application/json",
        // Same key on retry = prints once.
        "idempotency-key": `photo-${jobId}`,
      },
      body: JSON.stringify({ printer_id: service.printerId, image }),
      signal: AbortSignal.timeout(PRINT_SERVICE_TIMEOUT_MS),
      // Never follow redirects: on a redirect to another host (such as adding
      // "www.") fetch drops the Authorization header, and the service then
      // answers 401. Report the redirect instead, so PAWIE_URL can be fixed.
      redirect: "manual",
    });

  // One retry for network failures and server errors; the idempotency key
  // makes sure a job that did reach the service is not printed twice.
  try {
    const response = await request();
    if (response.status < 500) return response;
  } catch (error) {
    console.warn("Print service request failed, retrying:", error);
  }
  return request();
}

// Pawie errors look like {"error": {"code", "message", "request_id"}}; older or
// other services may send {"error": "..."} or {"message": "..."}.
async function serviceError(response: Response) {
  const text = await response.text().catch(() => "");
  let message = text.trim();
  let requestId = "";
  try {
    const body = JSON.parse(text) as {
      error?: string | { message?: unknown; request_id?: unknown };
      message?: unknown;
    };
    const candidate =
      typeof body.error === "object" ? body.error?.message : (body.error ?? body.message);
    if (typeof candidate === "string" && candidate.trim()) message = candidate.trim();
    if (typeof body.error === "object" && typeof body.error?.request_id === "string") {
      requestId = body.error.request_id;
    }
  } catch {
    // Not JSON: keep the raw text.
  }
  return { message: message.slice(0, 200), requestId, raw: text.slice(0, 500) };
}

export async function POST(request: Request) {
  const service = printServiceConfig();
  const printPin = process.env.PRINT_PIN?.trim();
  const width = Number(process.env.PRINTER_WIDTH ?? "576");

  if (!service) {
    return Response.json(
      {
        error:
          "Printing is not set up. Set PAWIE_URL, BUSINESS_ID, BRANCH_ID, PAWIE_API_KEY and PRINTER_ID.",
      },
      { status: 503 },
    );
  }

  if (!printPin) {
    return Response.json({ error: "Printing is not set up. Set PRINT_PIN." }, { status: 503 });
  }

  if (width !== 384 && width !== 576) {
    return Response.json({ error: "PRINTER_WIDTH must be 384 or 576 dots." }, { status: 500 });
  }

  const address = clientAddress(request);
  const lockedFor = lockoutSecondsLeft(address);
  if (lockedFor > 0) {
    return Response.json(
      { error: `Too many wrong PINs. Try again in ${Math.ceil(lockedFor / 60)} min.` },
      { status: 429, headers: { "retry-after": String(lockedFor) } },
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_REQUEST_BYTES) {
    return Response.json({ error: "Receipt image must be a PNG or JPEG under 8 MB." }, { status: 413 });
  }

  let payload: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) {
      return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel();
        return Response.json(
          { error: "Receipt image must be a PNG or JPEG under 8 MB." },
          { status: 413 },
        );
      }
      chunks.push(value);
    }

    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const { image: source, jobId, pin } = (payload ?? {}) as {
    image?: unknown;
    jobId?: unknown;
    pin?: unknown;
  };

  if (typeof pin !== "string" || !pinMatches(pin.trim(), printPin)) {
    recordPinFailure(address);
    return Response.json({ error: "Wrong PIN.", code: "wrong_pin" }, { status: 401 });
  }
  pinFailures.delete(address);

  if (typeof source !== "string") {
    return Response.json({ error: "A receipt image is required." }, { status: 400 });
  }

  // The browser makes one job ID per tap on Print; it becomes the idempotency key.
  if (typeof jobId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(jobId)) {
    return Response.json({ error: "A valid print job ID is required." }, { status: 400 });
  }

  const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
  if (!match || match[1].length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3)) {
    return Response.json({ error: "Receipt image must be a PNG or JPEG under 8 MB." }, { status: 400 });
  }

  // Shrink to the printer's width and dither here, with the tone curve tuned
  // for thermal paper, and send the service a plain black-and-white PNG.
  let printImage: string;
  let printSize = "";
  try {
    const { data, info } = await sharp(Buffer.from(match[1], "base64"), {
      limitInputPixels: 40_000_000,
    })
      .rotate()
      .resize({ width, height: MAX_IMAGE_HEIGHT, fit: "inside", withoutEnlargement: true })
      .greyscale()
      .flatten({ background: "#ffffff" })
      .sharpen({ sigma: 0.8 })
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (info.width !== width || info.height > MAX_IMAGE_HEIGHT || info.channels !== 1) {
      return Response.json(
        { error: "Receipt image could not be formatted for this printer." },
        { status: 400 },
      );
    }

    const png = await sharp(dither(data, info.width, info.height), {
      raw: { width: info.width, height: info.height, channels: 1 },
    })
      .png({ palette: true, colours: 2 })
      .toBuffer();
    printImage = `data:image/png;base64,${png.toString("base64")}`;
    printSize = `${info.width}×${info.height} dots, ${Math.round(png.length / 1024)} KB`;
  } catch {
    return Response.json({ error: "Receipt image could not be decoded." }, { status: 400 });
  }

  try {
    const response = await sendPrintJob(service, jobId, printImage);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      const target = location ? new URL(location, service.jobsUrl).origin : "another address";
      console.error(`PAWIE_URL redirects (${response.status}) to ${target}; set PAWIE_URL to it.`);
      return Response.json(
        {
          error: `Printing is misconfigured: PAWIE_URL redirects to ${target}. Set PAWIE_URL to that address.`,
        },
        { status: 502 },
      );
    }
    if (!response.ok) {
      const detail = await serviceError(response);
      console.error(
        `Print service refused job photo-${jobId}: ${response.status}` +
          (detail.requestId ? ` (request ${detail.requestId})` : "") +
          ` ${detail.raw}`,
      );
      // A 404 almost always means one of the IDs in the address is wrong.
      const hint =
        response.status === 404 ? " Check BUSINESS_ID, BRANCH_ID and PRINTER_ID." : "";
      return Response.json(
        {
          error:
            `The print service did not accept the job (${response.status})` +
            (detail.message ? `: ${detail.message}` : ".") +
            hint,
        },
        { status: 502 },
      );
    }
    // Log what the service says about the job (its ID and status), so a print
    // that comes out wrong can be traced with the service's support.
    const accepted = (await response.text().catch(() => "")).slice(0, 500);
    console.info(`Print job photo-${jobId} accepted (${printSize}): ${response.status} ${accepted}`);
    return Response.json({ message: "Sent to the printer." });
  } catch (error) {
    console.error(`Could not reach the print service for job photo-${jobId}:`, error);
    return Response.json(
      { error: "Could not reach the print service. Check the connection and try again." },
      { status: 502 },
    );
  }
}
