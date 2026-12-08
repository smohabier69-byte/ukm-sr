import "server-only";
import { unstable_cache } from "next/cache";

import { squareClient, squareLocationId } from "./client";
import type { Categorie, Merk, Montuurvorm, Product, Sterktesoort, Specificatie, Techniek, Variant } from "@/types/product";
import { categorieen as categorieInhoud } from "@/data/categorieen";
import { merken as merkInhoud } from "@/data/merken";
import { producten as statischeProducten } from "@/data/producten";

/**
 * Live sync-laag over de Square-catalogus. Square is de bron van waarheid
 * voor assortiment, prijzen en categorieen zodra de gekoppelde account
 * artikelen bevat; tot die tijd valt de winkel terug op het assortiment uit
 * de prijslijsten (data/producten.ts, zie catalogusbron() onderaan).
 * data/merken.ts en data/categorieen.ts blijven bestaan als
 * puur redactionele inhoud (omschrijving, hero-afbeelding): Square's
 * Catalog API heeft geen veld voor marketingcopy per categorie/merk, dus die
 * twee bestanden zijn nu een content-overlay, geen productdata meer.
 *
 * Zie docs/square-mapping-notes.md voor de volledige onderbouwing van elke
 * beslissing hieronder (facet-categorieen i.p.v. custom attributes,
 * trackInventory:false i.p.v. verzonnen voorraadaantallen, enz.).
 */

const NIEUW_BINNEN_DAGEN = 120;

interface RuwCatalogusObject {
  id: string;
  type: string;
  createdAt?: string;
  categoryData?: { name?: string };
  imageData?: { url?: string; caption?: string };
  itemOptionValueData?: { name?: string; color?: string };
  itemData?: {
    name?: string;
    descriptionHtml?: string;
    imageIds?: string[];
    categories?: { id?: string }[];
    itemOptions?: { itemOptionId?: string }[];
    variations?: RuwCatalogusObject[];
  };
  itemVariationData?: {
    itemId?: string;
    name?: string;
    sku?: string;
    priceMoney?: { amount?: bigint | number; currency?: string };
    itemOptionValues?: { itemOptionId?: string; itemOptionValueId?: string }[];
    trackInventory?: boolean;
  };
}

function decodeHtml(tekst: string): string {
  return tekst.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

/**
 * descriptionHtml wordt door scripts/square-catalog-sync.ts in een vaste,
 * machineleesbare vorm geschreven: eerste <p> is de korte omschrijving, de
 * overige <p>'s de lange beschrijving, en de eerste/tweede <ul> zijn
 * kenmerken/specificaties.
 *
 * De sync-script-versie gaf die twee <ul>'s eerst een onderscheidend
 * data-attribuut, maar Square saniteert descriptionHtml bij het opslaan en
 * strip niet-standaard attributen eruit (geverifieerd tegen de sandbox) - dus
 * dit leest puur op volgorde. Alleen scripts/square-catalog-sync.ts schrijft
 * dit veld en garandeert die volgorde, dus dat is veilig.
 */
function parseDescriptionHtml(html: string | undefined): {
  korteBeschrijving: string;
  beschrijving: string;
  kenmerken: string[];
  specificaties: Specificatie[];
} {
  const safe = html ?? "";
  const paragrafen = [...safe.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => decodeHtml(m[1]));
  const lijsten = [...safe.matchAll(/<ul[^>]*>([\s\S]*?)<\/ul>/g)];

  const kenmerken = lijsten[0]
    ? [...lijsten[0][1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => decodeHtml(m[1]))
    : [];

  const specificaties: Specificatie[] = lijsten[1]
    ? [...lijsten[1][1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => {
        const tekst = decodeHtml(m[1]);
        const idx = tekst.indexOf(": ");
        return idx === -1 ? { label: tekst, waarde: "" } : { label: tekst.slice(0, idx), waarde: tekst.slice(idx + 2) };
      })
    : [];

  return {
    korteBeschrijving: paragrafen[0] ?? "",
    beschrijving: paragrafen.slice(1).join(" "),
    kenmerken,
    specificaties,
  };
}

function slugifyKleur(naam: string): string {
  return naam
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface Catalogusdata {
  producten: Product[];
  categorieen: Categorie[];
  merken: Merk[];
  opgehaaldOp: string;
}

async function haalRuweCatalogusOp(): Promise<RuwCatalogusObject[]> {
  const client = squareClient();
  const objecten: RuwCatalogusObject[] = [];
  let cursor: string | undefined;
  do {
    const res = await client.catalog.search({
      objectTypes: ["ITEM", "CATEGORY", "ITEM_OPTION", "ITEM_OPTION_VAL", "IMAGE"],
      includeRelatedObjects: true,
      cursor,
    });
    objecten.push(...((res.objects ?? []) as RuwCatalogusObject[]));
    if (res.relatedObjects) objecten.push(...(res.relatedObjects as RuwCatalogusObject[]));
    cursor = res.cursor;
  } while (cursor);

  const byId = new Map<string, RuwCatalogusObject>();
  for (const o of objecten) byId.set(o.id, o);
  return [...byId.values()];
}

/**
 * Haalt echte voorraadaantallen op via de Inventory API, alleen voor
 * variaties waarop UKM `trackInventory` heeft aangezet in Square. Variaties
 * zonder IN_STOCK-record (getrackt maar leeg) tellen als 0; niet-getrackte
 * variaties krijgen hier geen entry en blijven in bouwCatalogus() altijd
 * besteltbaar, zoals voorheen.
 */
async function haalVoorraadOp(variatieIds: string[]): Promise<Map<string, number>> {
  const voorraadPerId = new Map<string, number>();
  if (variatieIds.length === 0) return voorraadPerId;

  const client = squareClient();
  // Square staat maximaal 1000 catalogObjectIds per aanvraag toe.
  for (let i = 0; i < variatieIds.length; i += 1000) {
    const stuk = variatieIds.slice(i, i + 1000);
    const pagina = await client.inventory.batchGetCounts({
      catalogObjectIds: stuk,
      locationIds: [squareLocationId()],
      states: ["IN_STOCK"],
    });
    for await (const count of pagina) {
      if (count.catalogObjectId) {
        voorraadPerId.set(count.catalogObjectId, Number(count.quantity ?? "0"));
      }
    }
  }
  return voorraadPerId;
}

function bouwCatalogus(alle: RuwCatalogusObject[], voorraadPerId: Map<string, number>): Catalogusdata {
  const categorieObjecten = alle.filter((o) => o.type === "CATEGORY");
  const itemObjecten = alle.filter((o) => o.type === "ITEM");
  const imageObjecten = alle.filter((o) => o.type === "IMAGE");
  const optieWaardeObjecten = alle.filter((o) => o.type === "ITEM_OPTION_VAL");

  // Foto's die scripts/square-catalog-sync.ts uploadde, hebben het lokale pad
  // als bijschrift. Dan toont de site haar eigen bestand (met brandpunt uit
  // fotofocus.json) in plaats van de Square-kopie; foto's die UKM zelf in
  // Square toevoegt, komen gewoon van Square's CDN.
  const imageUrlById = new Map<string, string>();
  for (const img of imageObjecten) {
    const bijschrift = img.imageData?.caption;
    const bron = bijschrift?.startsWith("/producten/") ? bijschrift : img.imageData?.url;
    if (bron) imageUrlById.set(img.id, bron);
  }

  const optieWaardeById = new Map<string, { naam: string; hex?: string }>();
  for (const ov of optieWaardeObjecten) {
    optieWaardeById.set(ov.id, { naam: ov.itemOptionValueData?.name ?? "", hex: ov.itemOptionValueData?.color });
  }

  const categorieNaamById = new Map<string, string>();
  for (const c of categorieObjecten) if (c.categoryData?.name) categorieNaamById.set(c.id, c.categoryData.name);

  function facetWaarde(prefix: string, categorieIds: string[]): string | undefined {
    for (const id of categorieIds) {
      const naam = categorieNaamById.get(id);
      if (naam?.startsWith(`${prefix}: `)) return naam.slice(prefix.length + 2);
    }
    return undefined;
  }
  function facetWaarden(prefix: string, categorieIds: string[]): string[] {
    const gevonden: string[] = [];
    for (const id of categorieIds) {
      const naam = categorieNaamById.get(id);
      if (naam?.startsWith(`${prefix}: `)) gevonden.push(naam.slice(prefix.length + 2));
    }
    return gevonden;
  }
  function navigatieCategorieSlug(categorieIds: string[]): string | undefined {
    for (const id of categorieIds) {
      const naam = categorieNaamById.get(id);
      if (naam && !naam.includes(": ")) {
        const match = categorieInhoud.find((c) => c.naam === naam);
        if (match) return match.slug;
      }
    }
    return undefined;
  }

  const nu = Date.now();
  const producten: Product[] = [];

  for (const item of itemObjecten) {
    const data = item.itemData;
    if (!data?.name) continue;

    const categorieIds = (data.categories ?? []).map((c) => c.id).filter((id): id is string => !!id);
    // Bij voorkeur de expliciete "Slug: ..."-facetcategorie (garandeert
    // stabiele URL's), maar een item zonder die tag - bijv. gewoon via het
    // Square-dashboard aangemaakt, zonder onze facet-conventie - mag niet
    // stilzwijgend verdwijnen. Dan valt dit terug op de itemnaam; duplicaten
    // worden na de loop ontdubbeld.
    const slug = facetWaarde("Slug", categorieIds) ?? slugifyKleur(data.name);

    const techniekWaarde = facetWaarde("Techniek", categorieIds); // "PTC" | "Non-PTC" | "Nachtzicht"
    const vormWaarde = facetWaarde("Vorm", categorieIds);
    const sterktesoortWaarde = facetWaarde("Sterktesoort", categorieIds); // "Met sterkte" | "Zonder sterkte"
    const kleurfamilieWaarde = facetWaarde("Kleurfamilie", categorieIds);
    const merkWaarde = facetWaarde("Merk", categorieIds);
    const labelWaarden = facetWaarden("Label", categorieIds).map((l) => l.toLowerCase());
    const navSlug = navigatieCategorieSlug(categorieIds);

    const soort: "bril" | "lens" = sterktesoortWaarde ? "lens" : "bril";
    const techniek: Techniek | undefined = techniekWaarde
      ? techniekWaarde === "PTC"
        ? "ptc"
        : techniekWaarde === "Nachtzicht"
          ? "nachtzicht"
          : "non-ptc"
      : undefined;
    const sterktesoort: Sterktesoort | undefined = sterktesoortWaarde
      ? sterktesoortWaarde === "Met sterkte"
        ? "met-sterkte"
        : "zonder-sterkte"
      : undefined;
    const vorm = vormWaarde?.toLowerCase().replace(/ /g, "-") as Montuurvorm | undefined;

    const variaties = data.variations ?? [];
    const heeftKleuropties = (data.itemOptions?.length ?? 0) > 0;

    // Alleen vertrouwen op de Inventory API als een variatie trackInventory
    // heeft aanstaan in Square; anders altijd besteltbaar (geen verzonnen
    // aantal), zoals voorheen.
    const variatieVoorraad = (v: RuwCatalogusObject): number =>
      v.itemVariationData?.trackInventory ? (voorraadPerId.get(v.id) ?? 0) : 999;

    // De sync-script zet de SKU op "<slug>-<variant-id>". Dat id gebruiken we,
    // zodat een kleur in een bestaande winkelwagen blijft kloppen; anders
    // (handmatig in Square aangemaakt) volgt het id uit de kleurnaam.
    const statisch = statischeProducten.find((p) => p.slug === slug);
    const variantId = (v: RuwCatalogusObject, naam: string): string => {
      const sku = v.itemVariationData?.sku ?? "";
      return sku.startsWith(`${slug}-`) ? sku.slice(slug.length + 1) : slugifyKleur(naam);
    };

    const varianten: Variant[] = heeftKleuropties
      ? variaties.map((v) => {
          const ov = v.itemVariationData?.itemOptionValues?.[0];
          const waarde = ov?.itemOptionValueId ? optieWaardeById.get(ov.itemOptionValueId) : undefined;
          const naam = waarde?.naam ?? v.itemVariationData?.name ?? "Standaard";
          const id = variantId(v, naam);
          return {
            id,
            naam,
            swatch: waarde?.hex ? `#${waarde.hex}` : "#cccccc",
            prijs: v.itemVariationData?.priceMoney?.amount
              ? Number(v.itemVariationData.priceMoney.amount) / 100
              : undefined,
            voorraad: variatieVoorraad(v),
            afbeelding:
              statisch?.varianten.find((x) => x.id === id)?.afbeelding ?? imageUrlById.get(data.imageIds?.[0] ?? ""),
          };
        })
      : [];
    // Square sorteert kleuren op zijn eigen manier; houd de volgorde van de prijslijst aan.
    if (statisch) {
      const plek = (id: string) => {
        const i = statisch.varianten.findIndex((x) => x.id === id);
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      };
      varianten.sort((a, b) => plek(a.id) - plek(b.id));
    }

    const eerstePrijs = variaties[0]?.itemVariationData?.priceMoney?.amount;
    const prijs = eerstePrijs ? Number(eerstePrijs) / 100 : 0;

    const { korteBeschrijving, beschrijving, kenmerken, specificaties } = parseDescriptionHtml(data.descriptionHtml);

    // Foto's die UKM zelf in Square zet (Square-CDN) gaan voor. Staan er
    // alleen kopieen van onze eigen bestanden (bijschrift = lokaal pad, door
    // scripts/square-studiofotos-upload.mjs), of geen foto's, dan geldt de
    // volledige fotoreeks uit het assortiment: studiofoto plus de foto van
    // iemand die het product draagt, voor de hover op de productkaart.
    const squareFotos = (data.imageIds ?? []).map((id) => imageUrlById.get(id)).filter((u): u is string => !!u);
    const eigenSquareFotos = squareFotos.some((u) => !u.startsWith("/producten/"));
    const afbeeldingen = eigenSquareFotos
      ? squareFotos
      : (statisch?.afbeeldingen ?? (squareFotos.length ? squareFotos : ["/merk/ukm-logo.jpg"]));

    const toegevoegdOp = item.createdAt ? item.createdAt.slice(0, 10) : new Date(nu).toISOString().slice(0, 10);
    // Artikelen uit de sync-script (herkenbaar aan hun "Slug: ..."-facet) zijn
    // allemaal op dezelfde dag aangemaakt; voor hen bepaalt het "Label:
    // Nieuw"-facet wat nieuw is. Een artikel dat UKM zelf in Square toevoegt,
    // telt de eerste NIEUW_BINNEN_DAGEN dagen als nieuw.
    const uitSync = facetWaarde("Slug", categorieIds) !== undefined;
    const isNieuwBinnen =
      !uitSync && item.createdAt
        ? (nu - new Date(item.createdAt).getTime()) / 86_400_000 <= NIEUW_BINNEN_DAGEN
        : false;

    const labels = [...labelWaarden];
    if (isNieuwBinnen && !labels.includes("nieuw")) labels.push("nieuw");

    const populariteit = labels.includes("bestseller") ? 100 : labels.includes("nieuw") ? 70 : 50;
    // Productniveau-voorraad = som van alle Square-variaties, ook zonder
    // kleuropties (dan is er precies één variatie). Zo blijft "op
    // voorraad"-filtering (opVoorraad in producten.ts) correct ongeacht of
    // het product varianten toont.
    const voorraad = variaties.reduce((totaal, v) => totaal + variatieVoorraad(v), 0);

    // Bijna op: alleen als UKM voor elke kleur een aantal bijhoudt in Square
    // (anders telt een kleur zonder telling als onbeperkt). Toont "Nog X op
    // voorraad" op de productkaart.
    const allesGeteld = variaties.length > 0 && variaties.every((v) => v.itemVariationData?.trackInventory);
    if (allesGeteld && voorraad > 0 && voorraad <= 4) labels.push("bijna-uitverkocht");
    if (voorraad === 0 && !labels.includes("uitverkocht")) labels.push("uitverkocht");

    producten.push({
      id: item.id,
      slug,
      naam: data.name,
      catalogusnaam: data.name,
      soort,
      categorie: navSlug ?? (soort === "bril" ? "ptc" : "lenzen-met-sterkte"),
      subcategorie: soort === "bril" ? (vormWaarde ?? "") : (kleurfamilieWaarde ?? ""),
      merk: merkInhoud.find((m) => m.naam === merkWaarde)?.slug ?? "",
      prijs,
      vanPrijs: undefined, // geblokkeerd door een Square-platformbug op custom attributes, zie docs/square-mapping-notes.md
      afbeeldingen,
      korteBeschrijving,
      beschrijving,
      kenmerken,
      specificaties,
      varianten,
      voorraad,
      populariteit,
      toegevoegdOp,
      labels,
      techniek,
      vorm,
      sterktesoort,
      sterktebereik: soort === "lens" ? specificaties.find((s) => s.label === "Sterkte")?.waarde : undefined,
      kleurfamilie: kleurfamilieWaarde?.toLowerCase(),
      bron: "Square",
    });
  }

  // Items zonder "Slug: ..."-facetcategorie vallen terug op een van de naam
  // afgeleide slug (zie hierboven); bij gelijke productnamen ontdubbelen met
  // een stukje item-id, zodat elke URL uniek blijft.
  const slugAantal = new Map<string, number>();
  for (const p of producten) slugAantal.set(p.slug, (slugAantal.get(p.slug) ?? 0) + 1);
  for (const p of producten) {
    if ((slugAantal.get(p.slug) ?? 0) > 1) p.slug = `${p.slug}-${p.id.slice(-6)}`;
  }

  const categorieen: Categorie[] = categorieInhoud.map((c) => ({
    ...c,
    aantal: producten.filter((p) => p.categorie === c.slug).length,
  }));

  const merken: Merk[] = merkInhoud.map((m) => ({
    ...m,
    aantal: producten.filter((p) => p.merk === m.slug).length,
  }));

  return { producten, categorieen, merken, opgehaaldOp: new Date(nu).toISOString() };
}

/**
 * Het assortiment uit de prijslijsten (data/producten.ts), in dezelfde vorm
 * als de Square-catalogus. Terugvalbron zolang Square geen artikelen heeft.
 */
function statischeCatalogus(): Catalogusdata {
  return {
    producten: statischeProducten,
    categorieen: categorieInhoud.map((c) => ({
      ...c,
      aantal: statischeProducten.filter((p) => p.categorie === c.slug).length,
    })),
    merken: merkInhoud.map((m) => ({
      ...m,
      aantal: statischeProducten.filter((p) => p.merk === m.slug).length,
    })),
    opgehaaldOp: new Date().toISOString(),
  };
}

/**
 * Waar het assortiment vandaan komt (omgevingsvariabele CATALOGUS_BRON):
 *  - "auto" (standaard): Square, tenzij die account geen artikelen bevat of
 *    onbereikbaar is - dan het assortiment uit de prijslijsten. Zo blijft de
 *    winkel gevuld tijdens de overstap naar een nieuwe Square-account.
 *  - "square": altijd Square, ook als die leeg is.
 *  - "statisch": altijd de prijslijsten, Square wordt niet geraadpleegd.
 */
type Catalogusbron = "auto" | "square" | "statisch";

function catalogusbron(): Catalogusbron {
  const waarde = process.env.CATALOGUS_BRON;
  return waarde === "square" || waarde === "statisch" ? waarde : "auto";
}

/**
 * Alleen het Square-antwoord wordt gecachet. De terugval op de prijslijsten
 * zit bewust buiten de cache: dat is code, geen netwerkverzoek, en zo is een
 * wijziging in data/catalogus meteen zichtbaar in plaats van pas na een uur.
 */
/**
 * De Square-account (Moonjewels and more) bevat ook artikelen van andere
 * winkels van dezelfde eigenaar: de Pink by Moon-charms en de sieraden van
 * Moon Jewels & More. Die horen niet op UKM.sr: elk item in de categorie
 * "Pink by Moon" of "Moon Jewels" (of een "Pink: ..."- of "Moon: ..."-
 * subcategorie) wordt hier weggelaten, voordat er voorraad wordt opgevraagd.
 */
const ANDERE_WINKEL_CATEGORIEEN = ["Pink by Moon", "Moon Jewels"];
const ANDERE_WINKEL_VOORVOEGSELS = ["Pink: ", "Moon: "];

function zonderAndereWinkels(alle: RuwCatalogusObject[]): RuwCatalogusObject[] {
  const uitgesloten = new Set(
    alle
      .filter((o) => o.type === "CATEGORY")
      .filter((o) => {
        const naam = o.categoryData?.name ?? "";
        return ANDERE_WINKEL_CATEGORIEEN.includes(naam) || ANDERE_WINKEL_VOORVOEGSELS.some((v) => naam.startsWith(v));
      })
      .map((o) => o.id),
  );
  if (uitgesloten.size === 0) return alle;
  return alle.filter(
    (o) => o.type !== "ITEM" || !(o.itemData?.categories ?? []).some((c) => c.id && uitgesloten.has(c.id)),
  );
}

const haalSquareCatalogusOpGecached = unstable_cache(
  async (): Promise<Catalogusdata> => {
    const alle = zonderAndereWinkels(await haalRuweCatalogusOp());
    const variatieIds = alle
      .filter((o) => o.type === "ITEM")
      .flatMap((o) => (o.itemData?.variations ?? []).map((v) => v.id));
    const voorraadPerId = await haalVoorraadOp(variatieIds);
    return bouwCatalogus(alle, voorraadPerId);
  },
  ["square-catalogus"],
  // 1u is een vangnet; catalog.version.updated/inventory.count.updated-webhooks
  // (app/api/webhooks/square/route.ts) revalideren de tag "square-catalog"
  // direct zodra Square iets meldt.
  { tags: ["square-catalog"], revalidate: 3600 },
);

export async function catalogus(): Promise<Catalogusdata> {
  const bron = catalogusbron();
  if (bron === "statisch") return statischeCatalogus();
  if (bron === "square") return haalSquareCatalogusOpGecached();

  try {
    const uitSquare = await haalSquareCatalogusOpGecached();
    if (uitSquare.producten.length > 0) return uitSquare;
  } catch (fout) {
    console.error("Square-catalogus niet beschikbaar, terugval op de prijslijsten:", fout);
  }
  return statischeCatalogus();
}
