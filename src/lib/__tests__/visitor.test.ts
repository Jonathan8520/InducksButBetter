/** Ce qui dépend du visiteur : son pays, ses prix, l'adresse de sa recherche. */
import { describe, expect, it, vi } from "vitest";
import { guessCountry } from "../homeCountry";
import { formatPrice } from "../format";
import { searchParams } from "../../data/ask";
import { STORY_KINDS } from "../../data/search";

vi.mock("../../i18n", () => ({ default: { t: (key: string) => key, language: "fr", resolvedLanguage: "fr" } }));
vi.mock("../../db/client", () => ({ one: async () => null, rows: async () => [], placeholders: () => "", fanOut: async () => [] }));

describe("pays du visiteur", () => {
  it("suit la région du navigateur, puis la langue", () => {
    expect(guessCountry(["fr-BE", "fr"], "fr")).toBe("be");
    expect(guessCountry(["en-GB"], "en")).toBe("uk");
    expect(guessCountry(["fr"], "fr")).toBe("fr");
    expect(guessCountry(["da-DK", "en"], "en")).toBe("dk");
    // Un site lu en français sur un téléphone allemand.
    expect(guessCountry(["de-DE"], "fr")).toBe("fr");
    expect(guessCountry([], undefined)).toBe("us");
  });
});

describe("prix d'un numéro", () => {
  it("écrit la monnaie comme on la lit, et tait un prix inconnu", () => {
    expect(formatPrice("FRF???")).toBe("");
    expect(formatPrice("15 cents")).toBe("15 cents");
    expect(formatPrice("EUR 4.50")).toMatch(/4[.,]50/);
  });
});

describe("critères dans l'adresse", () => {
  it("« histoires » est le réglage d'office, tout le reste s'écrit", () => {
    expect(searchParams({ kinds: STORY_KINDS }).kind).toBeUndefined();
    expect(searchParams({ kinds: [] }).kind).toBe("all");
    expect(searchParams({ kinds: ["c"] }).kind).toBe("c");
  });
});
