import { useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Dialog } from "./ui/Overlay";
import { Button } from "./ui/Button";
import { ui, useUi } from "../lib/ui";
import { ISSUES, onGithub, sendReport, type ReportKind } from "../lib/report";

const KINDS: ReportKind[] = ["bug", "idea"];

/** « Une erreur, une idée ? » : un message sans compte, publié sur GitHub. */
export function ReportDialog() {
  const { t } = useTranslation();
  const open = useUi((s) => s.report);
  // Le texte survit à la fermeture : on peut aller vérifier la page avant d'envoyer.
  const [kind, setKind] = useState<ReportKind>("bug");
  const [text, setText] = useState("");
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<"writing" | "sending" | "failed" | "sent">("writing");
  const [url, setUrl] = useState<string | null>(null);

  function close() {
    ui.set({ report: false });
    if (state !== "sending") setState("writing");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (state === "sending" || text.trim().length < 3) return;
    setState("sending");
    try {
      setUrl(await sendReport(kind, text.trim(), website));
      setText("");
      setState("sent");
    } catch {
      setState("failed");
    }
  }

  return (
    <Dialog open={open} onClose={close} title={t("report.title")} size="sm">
      {state === "sent" ? (
        <div className="report" role="status">
          <p>{t("report.thanks")}</p>
          <div className="report__acts">
            {url && (
              <a className="link" href={url} target="_blank" rel="noopener">
                {t("report.see")}
              </a>
            )}
            <Button variant="primary" onClick={close} data-autofocus>
              {t("common.close")}
            </Button>
          </div>
        </div>
      ) : (
        <form className="report" onSubmit={submit}>
          <fieldset className="report__kinds">
            <legend className="sr-only">{t("report.title")}</legend>
            {KINDS.map((k) => (
              <label key={k} className={k === kind ? "is-on" : undefined}>
                <input type="radio" name="kind" value={k} checked={k === kind} onChange={() => setKind(k)} />
                {t(`report.${k}`)}
              </label>
            ))}
          </fieldset>
          <textarea
            data-autofocus
            rows={5}
            maxLength={2000}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label={t("report.message")}
            placeholder={t(kind === "bug" ? "report.askBug" : "report.askIdea")}
          />
          {/* Champ piège : invisible, un robot le remplit. */}
          <input className="report__trap" type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden value={website} onChange={(e) => setWebsite(e.target.value)} />
          {kind === "bug" && <p className="report__note">{t("report.data")}</p>}
          <p className="report__note">
            <Trans i18nKey="report.public" components={{ a: <a href={ISSUES} target="_blank" rel="noopener" /> }} />
          </p>
          {state === "failed" && (
            <p className="report__failed" role="alert">
              <Trans i18nKey="report.failed" components={{ a: <a href={onGithub(text)} target="_blank" rel="noopener" /> }} />
            </p>
          )}
          <div className="report__acts">
            <Button type="submit" variant="primary" disabled={state === "sending" || text.trim().length < 3} aria-busy={state === "sending"}>
              {t(state === "sending" ? "report.sending" : "report.send")}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Le lien qui l'ouvre, au pied de chaque page. */
export function ReportLink() {
  const { t } = useTranslation();
  return (
    <button type="button" className="link" onClick={() => ui.set({ report: true, more: false })}>
      {t("report.title")}
    </button>
  );
}
