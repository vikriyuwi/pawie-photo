import { domToBlob } from "modern-screenshot";
import { KEEPSAKE_HEIGHT, KEEPSAKE_WIDTH } from "./keepsake";

// Waits for anything in the sheet still being prepared (the newspaper's
// black-and-white photos), so the capture never catches it half-done.
async function whenSheetReady(sheet: HTMLElement) {
  for (let tries = 0; tries < 100 && sheet.querySelector("[data-pending]"); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// The sheet is laid out at full download size and only scaled for the
// preview, so capturing it unscaled gives an exact 800 × 2000 JPG.
export async function renderKeepsakeJpeg(sheet: HTMLElement): Promise<Blob> {
  await whenSheetReady(sheet);
  return domToBlob(sheet, {
    type: "image/jpeg",
    quality: 0.92,
    width: KEEPSAKE_WIDTH,
    height: KEEPSAKE_HEIGHT,
    scale: 1,
    backgroundColor: "#ffffff",
    style: { transform: "none" },
  });
}

// On phones, open the share sheet so the guest can tap "Save Image" (Photos)
// or "Save to Files". Elsewhere, download the file as usual. Must be called
// straight from a tap: iPhone Safari ignores saves that start later.
export async function saveImage(blob: Blob, filename: string) {
  const file = new File([blob], filename, { type: blob.type });
  const isTouch = window.matchMedia("(pointer: coarse)").matches;
  if (isTouch && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] });
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
