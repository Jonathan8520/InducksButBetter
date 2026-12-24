/** Au bas d'une fiche : la partager, et pour ceux qui contribuent, son code et sa page sur inducks.org. */
import { Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ui } from "../lib/ui";
import { ShareButton } from "./ShareButton";

export function InducksRef({ code, href, share }: { code: string; href: string; share: string }) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      ui.toast(t("common.copied", { what: code }), "ok");
    } catch {
      /* presse-papiers refusé */
    }
  };
  return (
    <div className="inducks-ref">
      <ShareButton title={share} />
      <span>{t("common.code")}</span>
      <button type="button" className="code" onClick={copy} title={t("common.copyCode")}>
        {code} <Copy size={13} aria-hidden />
      </button>
      <a className="link" href={href} target="_blank" rel="noreferrer">
        {t("common.onInducks")}
      </a>
    </div>
  );
}
