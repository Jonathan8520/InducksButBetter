import { useState, useSyncExternalStore } from "react";
import { BookOpen } from "lucide-react";
import { hue, initials } from "../../lib/text";
import {
  imageSources,
  inducksDownVersion,
  isSourceDown,
  probeMirror,
  reportImage,
  subscribeInducksDown,
  type ImageSize,
} from "../../lib/images";

// Notre copie des vignettes n'est essayée en premier qu'une fois qu'elle a répondu : on la
// vérifie dès le chargement du site.
if (typeof window !== "undefined") void probeMirror();

type LoadState = "loading" | "ok" | "error";

interface Attempt {
  /** Image et taille demandées : quand elles changent, on repart du début. */
  key: string | null;
  sources: string[];
  index: number;
  state: LoadState;
  /** Dernier passage en panne d'Inducks pris en compte. */
  down: number;
}

function start(key: string | null, img: unknown, size: ImageSize, down: number): Attempt {
  const sources = imageSources(img, size);
  return { key, sources, index: 0, state: sources.length ? "loading" : "error", down };
}

/**
 * Charge une image d'Inducks en essayant ses adresses l'une après l'autre (Inducks, puis
 * Duck Database). L'état est attaché à l'image demandée : quand elle change, on repart de
 * « loading » pendant le rendu, sans effet après coup. (Un effet remettait « loading » au
 * retour sur une page, après que l'image en cache avait déjà signalé son chargement : elle
 * restait invisible.)
 */
function useImage(img: unknown, size: ImageSize) {
  const key = typeof img === "string" && img ? `${size}|${img}` : null;
  const down = useSyncExternalStore(subscribeInducksDown, inducksDownVersion, () => 0);
  const [stored, setStored] = useState<Attempt>(() => start(key, img, size, down));
  let cur = stored;
  if (stored.key !== key) {
    cur = start(key, img, size, down);
    setStored(cur);
  } else if (stored.down !== down) {
    // Une source vient d'être jugée en panne (Inducks, ou notre copie) : une image qui
    // l'attend passe tout de suite à la suivante.
    const waiting = cur.state === "loading" && isSourceDown(cur.sources[cur.index]) && cur.index + 1 < cur.sources.length;
    cur = { ...cur, down, index: waiting ? cur.index + 1 : cur.index };
    setStored(cur);
  }
  const src = cur.state === "error" ? null : (cur.sources[cur.index] ?? null);
  const settle = (from: string, ok: boolean) => {
    if (cur.state !== "loading") return;
    reportImage(from, ok);
    setStored((s) => {
      if (s.key !== cur.key || s.sources[s.index] !== from || s.state !== "loading") return s;
      if (ok) return { ...s, state: "ok" };
      if (s.index + 1 < s.sources.length) return { ...s, index: s.index + 1 };
      return { ...s, state: "error" };
    });
  };
  // Image déjà dans le cache du navigateur : elle peut être complète avant que l'écouteur
  // de chargement ne serve, on le vérifie à l'insertion.
  const ref = (el: HTMLImageElement | null) => {
    if (el && src && el.complete && el.naturalWidth > 0) settle(src, true);
  };
  return {
    state: cur.state,
    // À passer en `key` de l'élément <img> : un élément neuf par adresse, pour qu'un
    // événement de l'adresse précédente ne soit pas pris pour celui de la suivante.
    src,
    imgProps: src
      ? {
          src,
          ref,
          // Inducks et notre copie n'ont pas besoin du référent ; Duck Database voit d'où
          // viennent les visites.
          referrerPolicy: src.includes("duckdatabase.org") ? ("strict-origin-when-cross-origin" as const) : ("no-referrer" as const),
          onLoad: () => settle(src, true),
          onError: () => settle(src, false),
        }
      : null,
  };
}

interface CoverProps {
  img: string | null | undefined;
  alt: string;
  /** Taille servie : vignette légère dans les listes, moyenne sur les fiches. */
  quality?: "thumb" | "medium";
  className?: string;
  /** Ratio d'une page de BD par défaut. */
  ratio?: number;
  eager?: boolean;
  seed?: string;
}

/**
 * Une couverture ou une première page. Tant que l'image arrive, une surface neutre au bon
 * ratio réserve la place ; si elle manque ou échoue, un aplat teinté d'après le code évite
 * une grille de trous identiques.
 */
export function Cover({ img, alt, quality = "thumb", className, ratio = 0.74, eager, seed }: CoverProps) {
  const { state, src, imgProps } = useImage(img, quality);
  const h = hue(seed ?? alt);
  return (
    <div
      className={["cover", `cover--${state}`, className].filter(Boolean).join(" ")}
      style={{ aspectRatio: String(ratio), ["--h" as string]: h }}
    >
      {imgProps && <img key={src} {...imgProps} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" />}
      {state === "error" && (
        <span className="cover__empty" aria-hidden>
          <BookOpen size={20} strokeWidth={1.5} />
        </span>
      )}
    </div>
  );
}

/**
 * Pastille ronde : initiales sur une teinte tirée du code, ou photo par-dessus quand il y en a
 * une. Pendant le chargement on voit les initiales ; une photo en échec disparaît.
 */
export function Avatar({ name, code, size = 40, photo }: { name: string; code: string; size?: number; photo?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const showPhoto = !!photo && failed !== photo;
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: size * 0.38, ["--h" as string]: hue(code) }}
      aria-hidden
    >
      {initials(name)}
      {showPhoto && (
        <img
          className="avatar__photo"
          src={photo}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(photo)}
        />
      )}
    </span>
  );
}

/** Image en taille réelle (fenêtre de zoom), avec le même repli que les couvertures. */
export function FullImage({ img, alt }: { img: unknown; alt: string }) {
  const { src, imgProps } = useImage(img, "full");
  return imgProps ? <img key={src} {...imgProps} alt={alt} decoding="async" /> : null;
}
