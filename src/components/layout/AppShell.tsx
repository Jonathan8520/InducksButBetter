import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, ChevronDown, Compass, Moon, Search, Sun, SunMoon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Logo } from "./Logo";
import { ASK, BROWSE, COLLECTION, HOME, TOOLS, isActive, type NavItem } from "./nav";
import { CommandPalette } from "./CommandPalette";
import { Dialog, Sheet } from "../ui/Overlay";
import { IconButton } from "../ui/Button";
import { ui, useUi } from "../../lib/ui";
import { applyTheme, settings, type Theme } from "../../lib/store";
import { onIo, sessionIo } from "../../db/client";
import { formatBytes, formatDate } from "../../lib/format";
import { dbInfo } from "../../data/home";
import { routes } from "../../lib/routes";
import { DUCKDLE } from "../../lib/duckdle";

function useSessionIo() {
  const [io, setIo] = useState({ ...sessionIo });
  useEffect(() => onIo(() => setIo({ ...sessionIo })), []);
  return io;
}

function ThemeButton() {
  const { t } = useTranslation();
  const theme = settings.use((s) => s.theme);
  const next: Record<Theme, Theme> = { system: "dark", dark: "light", light: "system" };
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : SunMoon;
  return (
    <IconButton
      label={t("settings.themeButton", { theme: t(`settings.theme.${theme}`) })}
      onClick={() => {
        const value = next[theme];
        settings.set({ theme: value });
        applyTheme(value);
      }}
    >
      <Icon size={18} />
    </IconButton>
  );
}

function DbStatus() {
  const { t } = useTranslation();
  const io = useSessionIo();
  const info = useQuery({ queryKey: ["dbinfo"], queryFn: dbInfo, staleTime: Infinity });
  return (
    <div className="db-status">
      <span className={`db-status__dot${info.isError ? " is-error" : info.data ? " is-ok" : ""}`} aria-hidden />
      <span>
        {info.isError
          ? t("db.unreachable")
          : info.data
            ? t("db.updated", { date: formatDate(info.data.dump ?? info.data.built, "short") })
            : t("db.connecting")}
      </span>
      {io.bytes > 0 && <span className="db-status__io num">{t("db.downloaded", { size: formatBytes(io.bytes) })}</span>}
    </div>
  );
}

function SearchTrigger() {
  const { t } = useTranslation();
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button className="search-trigger" onClick={() => ui.openPalette()}>
      <Search size={17} />
      <span>{t("palette.short")}</span>
      <kbd>{mac ? "⌘" : "Ctrl"} K</kbd>
    </button>
  );
}

function MenuLink({ item, pathname, onPick }: { item: NavItem; pathname: string; onPick?: () => void }) {
  const { t } = useTranslation();
  const Icon = item.icon;
  return (
    <Link to={item.to} onClick={onPick} className={`explore-nav__link${isActive(item, pathname) ? " is-active" : ""}`}>
      <Icon size={20} strokeWidth={1.8} />
      <span>
        <strong>{t(`nav.${item.key}`)}</strong>
        <small>{t(`nav.hint.${item.key}`)}</small>
      </span>
    </Link>
  );
}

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

/** Menu « Explorer » de la barre du haut : il s'ouvre au clic et se ferme dès qu'on en sort. */
function BrowseMenu() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);
  const active = [...BROWSE, ...TOOLS].some((i) => isActive(i, pathname));
  return (
    <div className="browse" ref={box} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <button className={`topnav__link${active ? " is-active" : ""}`} aria-expanded={open} aria-controls="browse-menu" onClick={() => setOpen(!open)}>
        {t("nav.explore")} <ChevronDown size={16} aria-hidden className="browse__chev" />
      </button>
      {open && (
        <div className="browse__panel" id="browse-menu">
          <nav className="explore-nav" aria-label={t("nav.explore")}>
            {BROWSE.map((item) => (
              <MenuLink key={item.key} item={item} pathname={pathname} onPick={() => setOpen(false)} />
            ))}
          </nav>
          <nav className="explore-nav explore-nav--tools" aria-label={t("nav.tools")}>
            {TOOLS.map((item) => (
              <MenuLink key={item.key} item={item} pathname={pathname} onPick={() => setOpen(false)} />
            ))}
          </nav>
        </div>
      )}
    </div>
  );
}

function TopNav() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const link = (item: NavItem) => {
    const active = isActive(item, pathname);
    return (
      <Link to={item.to} className={`topnav__link${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
        {t(`nav.${item.key}`)}
      </Link>
    );
  };
  return (
    <nav className="topnav" aria-label={t("nav.main")}>
      {link(ASK)}
      <BrowseMenu />
      {link(COLLECTION)}
      <DuckdleLink className="topnav__link topnav__sister" />
    </nav>
  );
}

function Explore() {
  const { t } = useTranslation();
  const open = useUi((s) => s.explore);
  const { pathname } = useLocation();
  useEffect(() => ui.set({ explore: false }), [pathname]);
  return (
    <Sheet open={open} onClose={() => ui.set({ explore: false })} title={t("nav.explore")} side="left">
      <nav className="explore-nav">
        {[...BROWSE, ...TOOLS].map((item) => (
          <MenuLink key={item.key} item={item} pathname={pathname} onPick={() => ui.set({ explore: false })} />
        ))}
      </nav>
      <DuckdleLink className="explore-nav__sister" />
    </Sheet>
  );
}

function TabBar() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const explore = useUi((s) => s.explore);
  const exploreActive = explore || [...BROWSE, ...TOOLS].some((i) => isActive(i, pathname));
  const tab = (item: NavItem) => {
    const Icon = item.icon;
    const active = !explore && isActive(item, pathname);
    return (
      <Link to={item.to} className={`tabbar__item${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
        <Icon size={21} strokeWidth={1.8} />
        <span>{t(item === COLLECTION ? "nav.collectionShort" : `nav.${item.key}`)}</span>
      </Link>
    );
  };
  return (
    <nav className="tabbar" aria-label={t("nav.main")}>
      {tab(HOME)}
      {tab(ASK)}
      <button className={`tabbar__item${exploreActive ? " is-active" : ""}`} aria-expanded={explore} onClick={() => ui.set({ explore: !explore })}>
        <Compass size={21} strokeWidth={1.8} />
        <span>{t("nav.explore")}</span>
      </button>
      {tab(COLLECTION)}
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

/** Raccourcis clavier, ouverts avec « ? ». */
function Shortcuts() {
  const { t } = useTranslation();
  const open = useUi((s) => s.shortcuts);
  const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const rows: [string[], string][] = [
    [[mod, "K"], t("shortcuts.palette")],
    [["/"], t("shortcuts.palette")],
    [["↑", "↓", t("shortcuts.enter")], t("shortcuts.paletteNav")],
    [["←", "→"], t("shortcuts.issues")],
    [[mod, t("shortcuts.enter")], t("shortcuts.run")],
    [["Esc"], t("shortcuts.close")],
    [["?"], t("shortcuts.help")],
  ];
  return (
    <Dialog open={open} onClose={() => ui.set({ shortcuts: false })} title={t("shortcuts.title")} size="sm">
      <dl className="shortcuts">
        {rows.map(([keys, label], i) => (
          <div key={i}>
            <dt>
              {keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { pathname, search } = useLocation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        ui.openPalette();
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        ui.openPalette();
      } else if (e.key === "?" && !typing) {
        e.preventDefault();
        ui.set({ shortcuts: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
          <SearchTrigger />
          <IconButton label={t("palette.trigger")} className="topbar__search" onClick={() => ui.openPalette()}>
            <Search size={19} />
          </IconButton>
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
          <DbStatus />
          <p className="muted">
            <a className="link" href={DUCKDLE} target="_blank" rel="noopener">
              Duckdle
            </a>{" "}
            <span aria-hidden>/</span>{" "}
            <Link className="link" to={routes.about()}>
              {t("nav.about")}
            </Link>{" "}
            <span aria-hidden>/</span>{" "}
            <a className="link" href="https://github.com/Jonathan8520/InducksButBetter" target="_blank" rel="noreferrer">
              GitHub
            </a>
            <span className="site-foot__keys">
              {" "}
              <span aria-hidden>/</span>{" "}
              <button type="button" className="link link-button" onClick={() => ui.set({ shortcuts: true })}>
                {t("shortcuts.title")}
              </button>
            </span>
          </p>
        </footer>
      </div>

      <TabBar />
      <Explore />
      <CommandPalette />
      <Shortcuts />
      <Toasts />
    </div>
  );
}
