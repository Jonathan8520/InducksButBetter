import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, Info, Menu, Moon, Search, SlidersHorizontal, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Logo } from "./Logo";
import { BROWSE, HOME, SAGAS, isActive } from "./nav";
import { AskBox } from "../AskBox";
import { Preferences } from "../Preferences";
import { ReportDialog, ReportLink } from "../ReportDialog";
import { Sheet } from "../ui/Overlay";
import { IconButton } from "../ui/Button";
import { ui, useUi } from "../../lib/ui";
import { applyTheme, settings, type Theme } from "../../lib/store";
import { routes } from "../../lib/routes";
import { DUCKDLE } from "../../lib/duckdle";

/** Clair ou sombre : comme l'appareil, tant qu'on n'y touche pas. */
function ThemeButton() {
  const { t } = useTranslation();
  const theme = settings.use((s) => s.theme);
  const system = useSyncExternalStore(
    (cb) => {
      DARK.addEventListener("change", cb);
      return () => DARK.removeEventListener("change", cb);
    },
    () => DARK.matches,
  );
  const dark = theme === "dark" || (theme === "system" && system);
  const next = dark ? "light" : "dark";
  const Icon = dark ? Sun : Moon;
  return (
    <IconButton
      label={t(`theme.${next}`)}
      onClick={() => {
        // Revenir au thème de l'appareil, c'est le suivre de nouveau.
        const value: Theme = (next === "dark") === system ? "system" : next;
        settings.set({ theme: value });
        applyTheme(value);
      }}
    >
      <Icon size={18} />
    </IconButton>
  );
}
const DARK = window.matchMedia("(prefers-color-scheme: dark)");

/** Le lien vers Duckdle, avec ses quatre encres. */
function DuckdleLink({ className }: { className: string }) {
  return (
    <a className={className} href={DUCKDLE} target="_blank" rel="noopener">
      <span className="inks" aria-hidden>
        <i /> <i /> <i /> <i />
      </span>
      Duckdle
      <ArrowUpRight size={14} aria-hidden />
    </a>
  );
}

function TopNav() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  return (
    <nav className="topnav" aria-label={t("nav.main")}>
      {[...BROWSE, SAGAS].map((item) => {
        const active = isActive(item, pathname);
        return (
          <Link key={item.key} to={item.to} className={`topnav__link${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
            {t(`nav.${item.key}`)}
          </Link>
        );
      })}
      <DuckdleLink className="topnav__link topnav__sister" />
    </nav>
  );
}

/** Au téléphone, le reste : sagas, Duckdle, langue et pays, à propos. */
function More() {
  const { t } = useTranslation();
  const open = useUi((s) => s.more);
  const { pathname } = useLocation();
  useEffect(() => ui.set({ more: false }), [pathname]);
  const link = (to: string, key: string, Icon: typeof Info) => (
    <Link to={to} onClick={() => ui.set({ more: false })} className={`explore-nav__link${pathname === to ? " is-active" : ""}`}>
      <Icon size={20} strokeWidth={1.8} />
      <span>
        <strong>{t(`nav.${key}`)}</strong>
        <small>{t(`nav.hint.${key}`)}</small>
      </span>
    </Link>
  );
  return (
    <Sheet open={open} onClose={() => ui.set({ more: false })} title={t("nav.more")} side="left">
      <nav className="explore-nav">
        {link(SAGAS.to, "sagas", SAGAS.icon)}
        {link(routes.search(), "search", SlidersHorizontal)}
        {link(routes.about(), "about", Info)}
      </nav>
      <DuckdleLink className="explore-nav__sister" />
      <Preferences />
      <ReportLink />
    </Sheet>
  );
}

function TabBar() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const more = useUi((s) => s.more);
  return (
    <nav className="tabbar" aria-label={t("nav.main")}>
      {[HOME, ...BROWSE].map((item) => {
        const active = !more && isActive(item, pathname);
        return (
          <Link key={item.key} to={item.to} className={`tabbar__item${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
            <item.icon size={21} strokeWidth={1.8} />
            <span>{t(`nav.${item.key}`)}</span>
          </Link>
        );
      })}
      <button className={`tabbar__item${more || isActive(SAGAS, pathname) || pathname === "/about" ? " is-active" : ""}`} aria-expanded={more} onClick={() => ui.set({ more: !more })}>
        <Menu size={21} strokeWidth={1.8} />
        <span>{t("nav.more")}</span>
      </button>
    </nav>
  );
}

function Toasts() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            className={`toast${t.tone ? ` toast--${t.tone}` : ""}`}
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 500, damping: 36 }}
          >
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** « / » ou Ctrl K : la barre de recherche de la page, ou la page de recherche s'il n'y en a pas. */
function focusSearch(): boolean {
  const input = [...document.querySelectorAll<HTMLInputElement>(".askbox input")].find((x) => x.offsetParent !== null);
  input?.focus();
  input?.select();
  return !!input;
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { pathname, search } = useLocation();

  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        if (!focusSearch()) navigate(routes.ask());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  // L'accueil et la page de recherche ont déjà leur grande barre.
  const hasOwnBar = pathname === "/" || pathname === "/ask";

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [pathname]);
  // Une autre question sur la même page : ses résultats commencent en haut. Pas en revenant en arrière.
  const q = new URLSearchParams(search).get("q");
  const back = useNavigationType() === "POP";
  useEffect(() => {
    if (!back) window.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        {t("nav.skip")}
      </a>
      <header className="topbar">
        <Link to={routes.home()} className="topbar__brand" aria-label="InducksButBetter">
          <Logo />
        </Link>
        <TopNav />
        <div className="topbar__actions">
          {!hasOwnBar && (
            <>
              <AskBox size="sm" />
              <Link to={routes.ask()} className="icon-btn topbar__search" aria-label={t("ask.title")}>
                <Search size={19} aria-hidden />
              </Link>
            </>
          )}
          <ThemeButton />
        </div>
      </header>

      <div className="main-col">
        <main id="main" className="main" tabIndex={-1}>
          {children}
        </main>
        <footer className="site-foot">
          <p>
            {t("footer.data")}{" "}
            <a className="link" href="https://inducks.org" target="_blank" rel="noreferrer">
              I.N.D.U.C.K.S.
            </a>{" "}
            {t("footer.disclaimer")}
          </p>
          <Preferences />
          <p className="muted site-foot__links">
            <Link className="link" to={routes.about()}>
              {t("nav.about")}
            </Link>
            <ReportLink />
          </p>
        </footer>
      </div>

      <TabBar />
      <More />
      <ReportDialog />
      <Toasts />
    </div>
  );
}
