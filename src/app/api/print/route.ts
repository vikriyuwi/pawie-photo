import { isIP } from "node:net";
import net from "node:net";
import sharp from "sharp";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024;
const MAX_IMAGE_HEIGHT = 6000;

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

function escPosRaster(image: Buffer, width: number, height: number) {
  const bytesPerRow = Math.ceil(width / 8);
  const raster = Buffer.alloc(bytesPerRow * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (image[y * width + x] < 128) {
        raster[y * bytesPerRow + Math.floor(x / 8)] |= 0x80 >> (x % 8);
      }
    }
  }

  return Buffer.concat([
    Buffer.from([0x1b, 0x40]),
    Buffer.from([
      0x1d,
      0x76,
      0x30,
      0x00,
      bytesPerRow & 0xff,
      (bytesPerRow >> 8) & 0xff,
      height & 0xff,
      (height >> 8) & 0xff,
    ]),
    raster,
    Buffer.from([0x1b, 0x64, 0x03, 0x1d, 0x56, 0x00]),
  ]);
}

function centerImage(image: Buffer, width: number, headWidth: number, height: number) {
  if (headWidth === width) return image;

  const centered = Buffer.alloc(headWidth * height, 0xff);
  const leftOffset = Math.floor((headWidth - width) / 2);
  for (let y = 0; y < height; y += 1) {
    image.copy(centered, y * headWidth + leftOffset, y * width, (y + 1) * width);
  }
  return centered;
}

function sendToPrinter(host: string, port: number, data: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };

    socket.setTimeout(8000);
    socket.once("timeout", () => fail(new Error("Printer connection timed out.")));
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.end(data, () => {
        if (settled) return;
        settled = true;
        resolve();
      });
    });
  });
}

export async function POST(request: Request) {
  // On Vercel the printer is out of reach (it sits on the booth's local
  // network), so refuse at once instead of waiting for a connection timeout.
  if (process.env.VERCEL) {
    return Response.json(
      { error: "Printing is only available at the booth." },
      { status: 404 },
    );
  }

  const host = process.env.PRINTER_IP?.trim() ?? "";
  const port = Number(process.env.PRINTER_PORT ?? "9100");
  const width = Number(process.env.PRINTER_WIDTH ?? "576");
  const headWidth = Number(process.env.PRINTER_HEAD_WIDTH ?? width);

  if (!isIP(host)) {
    return Response.json(
      { error: "Set PRINTER_IP to the printer's IP address in .env.local." },
      { status: 503 },
    );
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Response.json({ error: "PRINTER_PORT must be between 1 and 65535." }, { status: 500 });
  }

  if (width !== 384 && width !== 576) {
    return Response.json({ error: "PRINTER_WIDTH must be 384 or 576 dots." }, { status: 500 });
  }

  if (
    (headWidth !== 384 && headWidth !== 576) ||
    headWidth < width
  ) {
    return Response.json(
      { error: "PRINTER_HEAD_WIDTH must be 384 or 576 dots and at least PRINTER_WIDTH." },
      { status: 500 },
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

  const source = (payload as { image?: unknown } | null)?.image;
  if (typeof source !== "string") {
    return Response.json({ error: "A receipt image is required." }, { status: 400 });
  }

  const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
  if (!match || match[1].length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3)) {
    return Response.json({ error: "Receipt image must be a PNG or JPEG under 8 MB." }, { status: 400 });
  }

  const input = Buffer.from(match[1], "base64");
  let image: Buffer;
  let imageWidth: number;
  let imageHeight: number;
  try {
    const result = await sharp(input, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width, height: MAX_IMAGE_HEIGHT, fit: "inside", withoutEnlargement: true })
      .greyscale()
      .flatten({ background: "#ffffff" })
      .sharpen({ sigma: 0.8 })
      .raw()
      .toBuffer({ resolveWithObject: true });

    image = result.data;
    imageWidth = result.info.width;
    imageHeight = result.info.height;
    if (
      imageWidth !== width ||
      imageHeight > MAX_IMAGE_HEIGHT ||
      result.info.channels !== 1
    ) {
      return Response.json(
        { error: "Receipt image could not be formatted for this printer." },
        { status: 400 },
      );
    }
  } catch {
    return Response.json({ error: "Receipt image could not be decoded." }, { status: 400 });
  }

  try {
    const ditheredImage = dither(image, imageWidth, imageHeight);
    const centeredImage = centerImage(ditheredImage, width, headWidth, imageHeight);
    const commands = escPosRaster(centeredImage, headWidth, imageHeight);
    await sendToPrinter(host, port, commands);
    return Response.json({ message: "Sent to the printer." });
  } catch (error) {
    console.error("Could not print receipt:", error);
    return Response.json(
      {
        error: `Could not print to ${host}:${port}. Check the printer is online and accepts ESC/POS on this port.`,
      },
      { status: 502 },
    );
  }
}
