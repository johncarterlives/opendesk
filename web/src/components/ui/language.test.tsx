import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, expect, it } from "vitest";
import { i18n, loadAgentCatalogs } from "@/i18n";
import { Calendar, DateField } from "./date-picker";
import { SearchInput } from "./input";

// The agent app loads its catalogs before rendering (the root route's loader).
beforeAll(() => Promise.all([loadAgentCatalogs("es"), loadAgentCatalogs("fr"), loadAgentCatalogs("cs"), loadAgentCatalogs("zh-CN"), loadAgentCatalogs("he")]));

afterEach(async () => { await i18n.changeLanguage("en"); });

it("uses French calendar names and accessible controls without changing ISO date values", async () => {
  await i18n.changeLanguage("fr");
  const calendar = renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />);
  expect(calendar).toContain("mars 2026");
  expect(calendar).toContain('aria-label="Mois suivant"');
  const field = renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />);
  expect(field).toContain("4 mars 2026");
  expect(renderToStaticMarkup(<SearchInput value="query" onChange={() => {}} />)).toContain('aria-label="Effacer la recherche"');
});

it("writes Spanish dates with the day first and Spanish month names", async () => {
  await i18n.changeLanguage("es");
  const calendar = renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />);
  expect(calendar).toContain("marzo 2026");
  expect(calendar).toContain('aria-label="Mes siguiente"');
  expect(renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />)).toContain("4 mar 2026");
  expect(renderToStaticMarkup(<SearchInput value="query" onChange={() => {}} />)).toContain('aria-label="Borrar la búsqueda"');
});

it("writes German dates with German month names and day order", async () => {
  await i18n.changeLanguage("de");
  expect(renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />)).toContain("März 2026");
  expect(renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />)).toContain("4. März 2026");
});

it("writes Czech dates with Czech month names and the day first, in numbers", async () => {
  await i18n.changeLanguage("cs");
  expect(renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />)).toContain("březen 2026");
  expect(renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />)).toContain("4. 3. 2026");
});

it("heads the Chinese calendar with the year first", async () => {
  await i18n.changeLanguage("zh-CN");
  expect(renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />)).toContain("2026年3月");
  expect(renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />)).toContain("2026年3月4日");
});

it("starts the Hebrew calendar on Sunday and translates the calendar and search controls", async () => {
  await i18n.changeLanguage("he");
  const calendar = renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />);
  expect(calendar).toContain("מרץ 2026");
  expect(calendar).toContain('aria-label="החודש הבא"');
  expect(calendar.indexOf(">א׳<")).toBeGreaterThan(-1);
  expect(calendar.indexOf(">א׳<")).toBeLessThan(calendar.indexOf(">ב׳<"));
  expect(renderToStaticMarkup(<DateField value="2026-03-04" onChange={() => {}} />)).toContain("4 במרץ 2026");
  expect(renderToStaticMarkup(<SearchInput value="query" onChange={() => {}} />)).toContain('aria-label="ניקוי החיפוש"');
});

it("keeps the English calendar and search labels", async () => {
  await i18n.changeLanguage("en");
  const calendar = renderToStaticMarkup(<Calendar value={new Date(2026, 2, 4)} onChange={() => {}} />);
  expect(calendar).toContain("March 2026");
  expect(calendar).toContain('aria-label="Next month"');
  expect(renderToStaticMarkup(<SearchInput value="query" onChange={() => {}} />)).toContain('aria-label="Clear search"');
});
