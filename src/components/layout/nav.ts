import {
  Bird,
  BookMarked,
  FlaskConical,
  House,
  Info,
  Layers,
  Library,
  Orbit,
  PenLine,
  Search,
  Settings,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import { routes } from "../../lib/routes";

export interface NavItem {
  key: string;
  to: string;
  icon: LucideIcon;
  /** Préfixes d'URL qui rendent l'entrée active. */
  match: string[];
}

/** Les grandes entrées : la barre du haut (grand écran) et la barre d'onglets (téléphone). */
export const HOME: NavItem = { key: "home", to: routes.home(), icon: House, match: [] };
export const ASK: NavItem = { key: "ask", to: routes.ask(), icon: Search, match: ["/ask", "/search", "/stories"] };
export const COLLECTION: NavItem = { key: "collection", to: routes.collection(), icon: BookMarked, match: ["/collection"] };

/** Le menu « Explorer » : tout ce qui se feuillette. */
export const BROWSE: NavItem[] = [
  { key: "publications", to: routes.countries(), icon: Library, match: ["/countries", "/publications", "/issues", "/publishers"] },
  { key: "creators", to: routes.creators(), icon: PenLine, match: ["/creators"] },
  { key: "characters", to: routes.characters(), icon: Bird, match: ["/characters"] },
  { key: "universes", to: routes.universes(), icon: Orbit, match: ["/universes"] },
  { key: "series", to: routes.subseriesList(), icon: Layers, match: ["/series"] },
];

/** Au bas du menu : ce qui sert moins souvent. */
export const TOOLS: NavItem[] = [
  { key: "search", to: routes.search(), icon: SlidersHorizontal, match: [] },
  { key: "lab", to: routes.lab(), icon: FlaskConical, match: ["/lab"] },
  { key: "settings", to: routes.settings(), icon: Settings, match: ["/settings"] },
  { key: "about", to: routes.about(), icon: Info, match: ["/about"] },
];

export function isActive(item: NavItem, pathname: string): boolean {
  if (item.to === "/") return pathname === "/";
  return item.match.some((m) => pathname === m || pathname.startsWith(m + "/"));
}
