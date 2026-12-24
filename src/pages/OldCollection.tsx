/**
 * « Ma collection » a été retirée : une liste gardée dans un seul navigateur se perd sans prévenir.
 * Une liste déjà enregistrée ici se télécharge encore, au format que l'import d'Inducks accepte.
 */
import { Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Page, PageHead } from "../components/page";
import { Button } from "../components/ui/Button";
import { readJson } from "../lib/store";
import { formatNumber } from "../lib/format";

export default function OldCollection() {
  const { t } = useTranslation();
  const issues = readJson<{ issues?: string[] }>("ibb.collection", {}).issues ?? [];
  if (!issues.length) return <Navigate to="/" replace />;
  const save = () => {
    const text = issues.map((code) => `${code.slice(0, code.indexOf("/"))}^${code.slice(code.indexOf("/") + 1)}^^`).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = "collection-inducks.txt";
    a.click();
  };
  return (
    <Page title={t("oldCollection.title")}>
      <PageHead title={t("oldCollection.title")} lead={t("oldCollection.text", { count: issues.length, n: formatNumber(issues.length) })} />
      <div>
        <Button variant="primary" icon={<Download size={16} />} onClick={save}>
          {t("oldCollection.save")}
        </Button>
      </div>
    </Page>
  );
}
