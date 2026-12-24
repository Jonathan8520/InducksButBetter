import { Bird, House, Layers, Library, PenLine, type LucideIcon } from "lucide-react";
import { routes } from "../../lib/routes";

export interface NavItem {
  key: string;
  to: string;
  icon: LucideIcon;
  /** Préfixes d'URL qui rendent l'entrée active. */
  match: string[];
}

/** L'accueil est la page de recherche. */
export const HOME: NavItem = { key: "home", to: routes.home(), icon: House, match: ["/ask", "/search"] };

/** Ce qui se feuillette : écrit en clair en haut de page, et dans la barre du bas au téléphone. */
export const BROWSE: NavItem[] = [
  { key: "publications", to: routes.magazines(), icon: Library, match: ["/magazines", "/countries", "/publications", "/issues"] },
  { key: "creators", to: routes.creators(), icon: PenLine, match: ["/creators"] },
  { key: "characters", to: routes.characters(), icon: Bird, match: ["/characters", "/universes"] },
];
export const SAGAS: NavItem = { key: "sagas", to: routes.sagas(), icon: Layers, match: ["/series"] };

export function isActive(item: NavItem, pathname: string): boolean {
  return pathname === item.to || item.match.some((m) => pathname === m || pathname.startsWith(`${m}/`));
}
