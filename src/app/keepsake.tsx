"use client";

import Image from "next/image";
import { type Ref, useEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./keepsake.module.css";
import pawieMaroon from "./public/img/Pawie_maroon.svg";
import pawieWhite from "./public/img/Pawie_white.svg";

// Every keepsake is laid out at a fixed size in CSS pixels and scaled down to
// fit the preview, so the download matches the preview exactly.
// - 2-photo strips: 800 × 2000, saved at 1× (800 × 2000 px).
// - 1-photo portraits: 800 × 1000 (4:5), saved at 2× (1600 × 2000 px).
export const KEEPSAKE_WIDTH = 800;

export const TEMPLATES = [
  { id: "boarding", label: "Boarding pass", photoCount: 2, portrait: false },
  { id: "movie", label: "Movie ticket", photoCount: 2, portrait: false },
  { id: "newspaper", label: "Newspaper", photoCount: 2, portrait: false },
  { id: "postcard", label: "Postcard", photoCount: 1, portrait: true },
  { id: "magazine", label: "Magazine", photoCount: 1, portrait: true },
  { id: "gallery", label: "Gallery", photoCount: 1, portrait: true },
] as const;

function isPortrait(template: TemplateId): boolean {
  return TEMPLATES.find((option) => option.id === template)?.portrait ?? false;
}

export type TemplateId = (typeof TEMPLATES)[number]["id"];

export function photoCountFor(template: TemplateId): number {
  return TEMPLATES.find((option) => option.id === template)?.photoCount ?? 2;
}

type KeepsakeProps = {
  template: TemplateId;
  photos: string[];
  sheetRef: Ref<HTMLDivElement>;
};

type SheetProps = KeepsakeProps & {
  // Thermal-printer version: same layout in pure black and white, since the
  // printer can only place black dots and turns colour into faint grey.
  print?: boolean;
};

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = document.createElement("img");
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not load a captured photo."));
    image.src = source;
  });
}

// Done on a canvas rather than with a CSS filter, so the black-and-white look
// survives the download in every browser.
async function toGrayscale(source: string) {
  const image = await loadImage(source);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) return source;

  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const value = Math.max(0, Math.min(255, (luma - 128) * 1.1 + 128));
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
  }
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.92);
}

function useGrayscale(photos: string[], enabled: boolean) {
  const [converted, setConverted] = useState<{ source: string[]; result: string[] }>({
    source: [],
    result: [],
  });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    Promise.all(photos.map(toGrayscale))
      .then((result) => {
        if (!cancelled) setConverted({ source: photos, result });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [photos, enabled]);

  const ready = converted.source === photos;
  return [ready ? converted.result : photos, ready] as const;
}

function Photo({ src, index }: { src?: string; index: number }) {
  return (
    <div className={styles.photo}>
      {src ? (
        <Image
          src={src}
          alt={`Keepsake photo ${index + 1}`}
          width={KEEPSAKE_WIDTH}
          height={600}
          loading="eager"
          unoptimized
        />
      ) : (
        <div className={styles.placeholder}>
          <span className={styles.placeholderSun} />
          <span>
            PHOTO
            <br />
            0{index + 1}
          </span>
        </div>
      )}
    </div>
  );
}

const subscribeToNothing = () => () => {};
const readToday = () =>
  new Date()
    .toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
    .toUpperCase();

// The Pawie logo only ever appears in maroon or white. On light backgrounds it
// is maroon; the thermal printer cannot print maroon, so the print version
// swaps in the white logo on a black badge (see .logoBadge in the CSS). On dark
// backgrounds it is white, on screen and in print.
function PawieLogo({ onDark = false }: { onDark?: boolean }) {
  if (onDark) {
    return (
      <span className={styles.logo}>
        <Image src={pawieWhite} alt="Pawie" loading="eager" unoptimized />
      </span>
    );
  }
  return (
    <span className={`${styles.logo} ${styles.logoBadge}`}>
      <Image className={styles.logoMaroon} src={pawieMaroon} alt="Pawie" loading="eager" unoptimized />
      <Image className={styles.logoWhite} src={pawieWhite} alt="" loading="eager" unoptimized />
    </span>
  );
}

// Read only in the browser: the date must be the visitor's, not the build's.
function Today() {
  const today = useSyncExternalStore(subscribeToNothing, readToday, () => "");
  return <span>{today}</span>;
}

function BoardingPass({ photos }: { photos: string[] }) {
  return (
    <div className={`${styles.sheetInner} ${styles.boarding}`}>
      <header className={styles.bpTop}>
        <div className={styles.topRow}>
          <PawieLogo onDark />
          <span className={styles.bpClass}>MEMORY CLASS</span>
        </div>
        <div className={styles.bpBrand}>
          <span className={styles.lime}>✳</span>
          <span>LITTLE PHOTO CLUB</span>
        </div>
        <h2>
          PHOTO
          <br />
          BOARDING PASS
        </h2>
        <p>A tiny trip worth remembering</p>
        <div className={styles.bpRoute}>
          <div>
            <span>DEPARTURE</span>
            <strong>RIGHT HERE</strong>
          </div>
          <span className={styles.bpArrow} aria-hidden="true">→</span>
          <div>
            <span>DESTINATION</span>
            <strong>HAPPY PLACE</strong>
          </div>
        </div>
        <div className={styles.bpStamp} aria-hidden="true">✳</div>
      </header>

      <div className={styles.bpPhotos}>
        {[0, 1].map((index) => (
          <figure className={styles.bpFrame} key={index}>
            <Photo src={photos[index]} index={index} />
            <figcaption>FRAME 0{index + 1}</figcaption>
          </figure>
        ))}
      </div>

      <div className={styles.perforation}>
        <span />
        <span />
      </div>

      <div className={styles.bpDetails}>
        <div><span>GATE</span><strong>PHOTO</strong></div>
        <div><span>SEAT</span><strong>02</strong></div>
        <div><span>FLIGHT</span><strong>MEMORY</strong></div>
      </div>
      <footer className={styles.bpFooter}>
        <span>THANK YOU FOR STOPPING BY</span>
        <Today />
        <span className={styles.purple}>✳</span>
      </footer>
    </div>
  );
}

function MovieTicket({ photos }: { photos: string[] }) {
  return (
    <div className={`${styles.sheetInner} ${styles.movie}`}>
      <header className={styles.mvTop}>
        <div className={styles.topRow}>
          <PawieLogo />
          <span className={`${styles.mvRow} ${styles.mvAdmit}`}>ADMIT ONE</span>
        </div>
        <div className={`${styles.mvRow} ${styles.mvPresents}`}>
          <span>✳ LITTLE PHOTO CLUB PRESENTS</span>
        </div>
        <h2>
          A LITTLE
          <br />
          MEMORY
        </h2>
        <div className={styles.mvRow}>
          <span>NOW SHOWING · ONE NIGHT ONLY</span>
          <span className={styles.mvRating}>RATED G · GOOD TIMES</span>
        </div>
      </header>

      <div className={styles.mvReel}>
        {[0, 1].map((index) => (
          <figure className={styles.mvFrame} key={index}>
            <Photo src={photos[index]} index={index} />
            <figcaption>
              <span>SCENE 0{index + 1}</span>
              <span>TAKE 1</span>
            </figcaption>
          </figure>
        ))}
      </div>

      <div className={`${styles.perforation} ${styles.mvPerforation}`}>
        <span />
        <span />
      </div>

      <footer className={styles.mvStub}>
        <div className={styles.mvDetails}>
          <div><span>SCREEN</span><strong>02</strong></div>
          <div><span>ROW</span><strong>A</strong></div>
          <div><span>SEAT</span><strong>01–02</strong></div>
          <div><span>SHOWTIME</span><strong>NOW</strong></div>
        </div>
        <div className={styles.mvStubBottom}>
          <div className={styles.mvBarcode} aria-hidden="true" />
          <div className={styles.mvStubText}>
            <span>THANK YOU FOR STOPPING BY</span>
            <Today />
          </div>
        </div>
      </footer>
    </div>
  );
}

function Newspaper({ photos }: { photos: string[] }) {
  const [grayPhotos, grayReady] = useGrayscale(photos, true);

  return (
    <div
      className={`${styles.sheetInner} ${styles.newspaper}`}
      data-pending={photos.length > 0 && !grayReady ? "" : undefined}
    >
      <div className={styles.npLogo}>
        <PawieLogo />
      </div>
      <div className={styles.npMeta}>
        <span>VOL. 01 · NO. 02</span>
        <Today />
        <span>PRICE: ONE SMILE</span>
      </div>
      <h2 className={styles.npMasthead}>The Little Photo Daily</h2>
      <div className={styles.npRule} />
      <div className={styles.npKicker}>
        <span className={styles.purple}>✳</span>
        <mark>EXTRA! EXTRA!</mark>
        <span className={styles.purple}>✳</span>
      </div>
      <h3 className={styles.npHeadline}>Local friends make a little memory</h3>
      <p className={styles.npDeck}>
        Witnesses report big smiles, silly faces and absolutely no regrets.
      </p>

      <div className={styles.npPhotos}>
        <figure className={styles.npFigure}>
          <Photo src={grayPhotos[0]} index={0} />
          <figcaption>FIG. 01 — The moment it all began.</figcaption>
        </figure>
        <figure className={styles.npFigure}>
          <Photo src={grayPhotos[1]} index={1} />
          <figcaption>FIG. 02 — Sources confirm: still having fun.</figcaption>
        </figure>
      </div>

      <div className={styles.npColumns}>
        <p>
          <strong>LITTLE PHOTO CLUB —</strong> Two snapshots were taken today in what
          experts are calling a tiny trip worth remembering.
        </p>
        <p>
          The pair of photos has since been printed, kept and, by all accounts,
          treasured. More smiles are expected.
        </p>
      </div>

    </div>
  );
}

function Postcard({ photos }: { photos: string[] }) {
  return (
    <div className={`${styles.sheetInner} ${styles.postcard}`}>
      <div className={styles.pcCard}>
        <div className={styles.topRow}>
          <PawieLogo />
          <span className={styles.pcLabel}>POST CARD · CARTE POSTALE</span>
        </div>

        <div className={styles.pcFront}>
          <div className={styles.pcPicture}>
            <Photo src={photos[0]} index={0} />
          </div>
          <div className={styles.pcSide}>
            <div className={styles.pcGreeting}>
              <span>Greetings from</span>
              <strong>
                HAPPY
                <br />
                PLACE
              </strong>
            </div>
            <div className={styles.pcStamps} aria-hidden="true">
              <div className={styles.pcStamp}>
                <span>✳</span>
                <small>LPC · 2026</small>
              </div>
              <div className={styles.pcPostmark}>
                <span>HAPPY PLACE</span>
                <Today />
              </div>
            </div>
          </div>
        </div>

        <div className={styles.pcBack}>
          <p className={styles.pcNote}>
            Wish you were here! Today we took a tiny trip and brought back this little
            memory.
          </p>
          <div className={styles.pcAddress}>
            <span>TO: SOMEONE SPECIAL</span>
            <span>RIGHT HERE</span>
            <span>HAPPY PLACE</span>
          </div>
        </div>

        <div className={styles.pcFooter}>
          <span>LITTLE PHOTO CLUB</span>
          <span className={styles.purple}>✳</span>
          <span>PAR AVION</span>
        </div>
      </div>
    </div>
  );
}

function Magazine({ photos }: { photos: string[] }) {
  return (
    <div className={`${styles.sheetInner} ${styles.magazine}`}>
      <div className={styles.mgPhoto}>
        <Photo src={photos[0]} index={0} />
      </div>

      <div className={styles.mgTop}>
        <div className={styles.topRow}>
          <PawieLogo onDark />
          <span className={styles.mgIssue}>
            ISSUE 01 · <Today />
          </span>
        </div>
        <h2 className={styles.mgMasthead}>SMILE</h2>
        <p className={styles.mgTagline}>THE LITTLE PHOTO CLUB MAGAZINE</p>
      </div>

      <div className={styles.mgSticker} aria-hidden="true">
        <strong>100%</strong>
        <span>REAL SMILES</span>
      </div>

      <div className={styles.mgBottom}>
        <div className={styles.mgStory}>
          <span>COVER STORY</span>
          <strong>The face of a very good day</strong>
          <ul>
            <li>Inside today&rsquo;s big smile</li>
            <li>The pose of the season</li>
            <li>A tiny trip worth remembering</li>
          </ul>
        </div>
        <div className={styles.mgBarcodeBox}>
          <div className={styles.mvBarcode} aria-hidden="true" />
          <span>PRICE: ONE HUG</span>
        </div>
      </div>
    </div>
  );
}

function Gallery({ photos }: { photos: string[] }) {
  return (
    <div className={`${styles.sheetInner} ${styles.gallery}`}>
      <div className={styles.glHeader}>
        <PawieLogo />
        <span>THE LITTLE GALLERY · NOW ON VIEW</span>
      </div>

      <div className={styles.glWall}>
        <div className={styles.glFrame}>
          <div className={styles.glMat}>
            <Photo src={photos[0]} index={0} />
          </div>
        </div>
      </div>

      <div className={styles.glBottom}>
        <p className={styles.glFooter}>
          PLEASE DO NOT TOUCH
          <br />
          BUT DO SMILE
        </p>
        <div className={styles.glLabel}>
          <strong className={styles.glTitle}>Untitled (Big Smiles)</strong>
          <span className={styles.glYear}>2026 · LITTLE PHOTO CLUB</span>
          <p>Light, joy and two seconds of courage on paper.</p>
          <div className={styles.glLabelFooter}>
            <span>LPC.2026.001</span>
            <span className={styles.purple}>✳</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Sheet({ template, photos, sheetRef, print = false }: SheetProps) {
  const portrait = isPortrait(template);
  const className = [styles.sheet, portrait && styles.sheetPortrait, print && styles.print]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className} ref={sheetRef} data-export-scale={portrait ? 2 : 1}>
      {template === "boarding" && <BoardingPass photos={photos} />}
      {template === "movie" && <MovieTicket photos={photos} />}
      {template === "newspaper" && <Newspaper photos={photos} />}
      {template === "postcard" && <Postcard photos={photos} />}
      {template === "magazine" && <Magazine photos={photos} />}
      {template === "gallery" && <Gallery photos={photos} />}
    </div>
  );
}

// Rendered off-screen at full size, only to be captured for the printer.
export function PrintKeepsake(props: KeepsakeProps) {
  return (
    <div className={styles.printStage} aria-hidden="true">
      <Sheet {...props} print />
    </div>
  );
}

export function Keepsake({ template, photos, sheetRef }: KeepsakeProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.42);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => {
      setScale(entry.contentRect.width / KEEPSAKE_WIDTH);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const label = TEMPLATES.find((option) => option.id === template)?.label ?? "Keepsake";

  return (
    <div
      className={`${styles.frame}${isPortrait(template) ? ` ${styles.framePortrait}` : ""}`}
      ref={frameRef}
      role="img"
      aria-label={`${label} preview`}
    >
      <div className={styles.scaler} style={{ transform: `scale(${scale})` }}>
        <Sheet template={template} photos={photos} sheetRef={sheetRef} />
      </div>
    </div>
  );
}
