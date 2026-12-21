import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CitationCard, joinAuthorsAPA } from "@/components/repository/citation-card";
import { fakeDataset } from "@/lib/workspace/fixtures";

beforeEach(() => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
});
afterEach(cleanup);

const PAGE = `${window.location.origin}/repository/${fakeDataset().id}`;

describe("CitationCard", () => {
  const dataset = fakeDataset();
  const withAbout = (about: Partial<typeof dataset.about>) => ({ ...dataset, about: { ...dataset.about, ...about } });

  it("opens on APA, switches to BibTeX, and copies what it shows", async () => {
    const { container } = render(<CitationCard dataset={dataset} path={`/repository/${dataset.id}`} />);

    expect(screen.getByRole("button", { name: "APA" }).getAttribute("aria-pressed")).toBe("true");
    const apa = container.querySelector("pre")!.textContent!;
    expect(apa).toContain(dataset.about.name);
    fireEvent.click(screen.getByRole("button", { name: "Copy APA citation" }));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(apa);
    expect(await screen.findByText("Copied")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    expect(screen.getByRole("button", { name: "BibTeX" }).getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("pre")!.textContent).toMatch(/^@dataset\{/);
  });

  it("ends with the snapshot's own page, and keeps the paper's DOI out of the citation", () => {
    const paper = { relation: "isDescribedBy", url: "https://example.org/paper", doi: "10.5194/gmd-15-7287-2022" };
    const { container } = render(
      <CitationCard dataset={withAbout({ relatedLink: [paper] })} path={`/repository/${dataset.id}`} />
    );
    const apa = container.querySelector("pre")!.textContent!;
    expect(apa.endsWith(PAGE)).toBe(true);
    expect(apa).not.toContain("10.5194");
    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    const bibtex = container.querySelector("pre")!.textContent!;
    expect(bibtex).toContain(`url       = {${PAGE}}`);
    expect(bibtex).not.toContain("doi");

    // The paper has a line of its own, linked.
    const link = screen.getByRole("link", { name: "doi:10.5194/gmd-15-7287-2022" });
    expect(link.getAttribute("href")).toBe("https://doi.org/10.5194/gmd-15-7287-2022");
    expect(link.parentElement!.textContent).toContain("Please also cite the primary publication");
  });

  it("has no publication line without a DOI", () => {
    render(<CitationCard dataset={dataset} path={`/repository/${dataset.id}`} />);
    expect(screen.queryByText(/primary publication/)).toBeNull();
  });

  it("starts with the title when there are no creators", () => {
    const { container } = render(<CitationCard dataset={withAbout({ creator: [] as unknown as typeof dataset.about.creator })} path={`/repository/${dataset.id}`} />);
    expect(container.querySelector("pre")!.textContent).toMatch(/^Fake Snapshot \[Dataset\]\. \(2026\)\. OpenGHM\./);
    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    expect(container.querySelector("pre")!.textContent).not.toContain("author");
  });
});

describe("corner cases: odd authors and missing links", () => {
  it("cites a v3 snapshot with no creators and no relatedLink, and does not split an astral initial", () => {
    const base = fakeDataset();
    // the spec asks for one creator at least; a record that has none must still cite
    const bare = { ...base, about: { ...base.about, creator: [], relatedLink: undefined } } as unknown as typeof base;
    const { container, unmount } = render(<CitationCard dataset={bare} path="/repository/x" siteUrl="https://openghm.org" />);
    const pre = () => container.querySelector("pre")!.textContent!;
    expect(pre()).toBe(`${base.about.name} [Dataset]. (2026). OpenGHM. https://openghm.org/repository/x`);
    expect(screen.queryByText(/primary publication/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    expect(pre()).not.toContain("author");
    unmount();

    // a given name that starts with a character outside the BMP, and a one-word name
    const odd = { ...base, about: { ...base.about, creator: [{ name: "\u{1D49C}da Lovelace" }, { name: "Plato" }] } } as typeof base;
    const again = render(<CitationCard dataset={odd} path="/repository/x" siteUrl="https://openghm.org" />);
    const text = again.container.querySelector("pre")!.textContent!;
    expect(text).toContain("Lovelace, \u{1D49C}.");
    expect(text).not.toContain("\uD835.");
    expect(text).toContain("Plato (2026)");
  });
});

describe("corner cases: family-first names and BibTeX special characters", () => {
  it("keeps a 'Family, Given' name as written instead of splitting on the last space", () => {
    const base = fakeDataset();
    const ds = { ...base, about: { ...base.about, creator: [{ name: "Grogan, Danielle" }] } } as typeof base;
    const { container } = render(<CitationCard dataset={ds} path="/repository/x" siteUrl="https://openghm.org" />);
    expect(container.querySelector("pre")!.textContent).toContain("Grogan, D. (2026)");
    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    expect(container.querySelector("pre")!.textContent).toContain("author    = {Grogan, Danielle}");
  });

  it("escapes braces and LaTeX specials in the BibTeX title and authors", () => {
    const base = fakeDataset();
    const ds = {
      ...base,
      about: { ...base.about, name: "Rain & snow {50% of a_b} #1", creator: [{ name: "Ann O_Neil" }] },
    } as typeof base;
    const { container } = render(<CitationCard dataset={ds} path="/repository/x" siteUrl="https://openghm.org" />);
    fireEvent.click(screen.getByRole("button", { name: "BibTeX" }));
    const text = container.querySelector("pre")!.textContent!;
    expect(text).toContain("title     = {Rain \\& snow \\{50\\% of a\\_b\\} \\#1}");
    expect(text).toContain("author    = {O\\_Neil, Ann}");
  });
});

describe("APA author list", () => {
  it("puts an ampersand before the last author, after a comma", () => {
    expect(joinAuthorsAPA([])).toBe("");
    expect(joinAuthorsAPA(["A, B."])).toBe("A, B.");
    expect(joinAuthorsAPA(["A, X.", "B, Y."])).toBe("A, X., & B, Y.");
    expect(joinAuthorsAPA(["A, X.", "B, Y.", "C, Z."])).toBe("A, X., B, Y., & C, Z.");
    const base = fakeDataset();
    const ds = { ...base, about: { ...base.about, creator: [{ name: "Ann Lee" }, { name: "Bo Kim" }, { name: "Cy Roe" }] } } as typeof base;
    const { container } = render(<CitationCard dataset={ds} path="/repository/x" siteUrl="https://openghm.org" />);
    expect(container.querySelector("pre")!.textContent).toContain("Lee, A., Kim, B., & Roe, C. (2026)");
  });
});
