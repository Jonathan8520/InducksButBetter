import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Avatar } from "./ui/Media";
import { personPhotos } from "../data/people";
import { photoCredit, photoPage, photoUrl } from "../lib/photos";

/** Chemin Commons de la photo d'un auteur, s'il y en a une (table lue une fois par visite). */
export function usePersonPhoto(code: string): string | null {
  const photos = useQuery({ queryKey: ["person-photos"], queryFn: personPhotos, staleTime: Infinity, gcTime: Infinity });
  return photos.data?.get(code) ?? null;
}

/** Pastille d'un auteur : sa photo quand Wikimedia Commons en a une, sinon ses initiales. */
export function CreatorAvatar({ name, code, size = 40 }: { name: string; code: string; size?: number }) {
  const path = usePersonPhoto(code);
  return <Avatar name={name} code={code} size={size} photo={path ? photoUrl(path, size > 56 ? 250 : 120) : null} />;
}

/** Crédit de la photo (auteur · licence · Wikimedia Commons), lu sur Commons. */
export function PhotoCredit({ path }: { path: string }) {
  const { t } = useTranslation();
  const credit = useQuery({
    queryKey: ["photo-credit", path],
    queryFn: () => photoCredit(path),
    staleTime: Infinity,
    retry: false,
  });
  const page = photoPage(path);
  if (!page) return null;
  const c = credit.data;
  return (
    <span className="photo-credit">
      <a className="link" href={page} target="_blank" rel="noreferrer">
        {c?.artist ?? t("creator.photoSource")}
      </a>
      {c?.license && (
        <>
          {" · "}
          {c.licenseUrl ? (
            <a className="link" href={c.licenseUrl} target="_blank" rel="noreferrer">
              {c.license}
            </a>
          ) : (
            c.license
          )}
        </>
      )}
      {c?.artist && ` · ${t("creator.photoSource")}`}
    </span>
  );
}
