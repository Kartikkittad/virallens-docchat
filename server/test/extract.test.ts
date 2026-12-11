import { describe, expect, it } from "vitest";
import { blocksFromMarkdown, detectKind, extract, parseCsv } from "../src/ingest/extract.js";
import { chunkBlocks, citableUnits } from "../src/ingest/chunk.js";
import { tablePdf } from "./fixtures.js";

describe("PDF extraction", () => {
  it("reconstructs a positioned table into rows and cells", async () => {
    const ex = await extract("pdf", await tablePdf(), 10);
    const heading = ex.blocks.find((b) => b.kind === "heading");
    expect(heading && "text" in heading && heading.text).toBe("Quarterly Revenue Report");
    const table = ex.blocks.find((b) => b.kind === "table");
    if (table?.kind !== "table") throw new Error("no table detected");
    expect(table.rows[0]).toEqual(["Region", "Q1 2024", "Q2 2024", "Change"]);
    expect(table.rows[2]).toEqual(["EMEA", "$3.1M", "$2.9M", "-6.5%"]);
    expect(table.page).toBe(1);
  });

  it("decides file type from content, not the extension", () => {
    expect(detectKind("evil.pdf", Buffer.from("MZ binary"))).toBeNull();
    expect(detectKind("notes.txt", Buffer.from([0x41, 0x00, 0x42]))).toBeNull();
    expect(detectKind("report.bin", Buffer.from("%PDF-1.7 ..."))).toBe("pdf");
  });
});

describe("chunking", () => {
  it("repeats the header row in every part of a split table", () => {
    const rows = [
      ["SKU", "Description", "Price"],
      ...Array.from({ length: 120 }, (_, i) => [`SKU-${i}`, `Widget model number ${i} with options`, `$${i}.00`]),
    ];
    const chunks = chunkBlocks([{ kind: "heading", text: "Price list" }, { kind: "table", rows, page: 3 }]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.kind).toBe("table");
      expect(c.text.split("\n")[0]).toBe("| SKU | Description | Price |");
      expect(c.heading).toBe("Price list");
      expect(c.pageStart).toBe(3);
    }
    const bodyRows = chunks.flatMap((c) => c.text.split("\n").slice(1));
    expect(bodyRows).toHaveLength(120); // no row lost or duplicated
  });

  it("keeps prose and tables in separate chunks and tracks pages", () => {
    const chunks = chunkBlocks([
      { kind: "text", text: "Intro paragraph.", page: 1 },
      { kind: "table", rows: [["a", "b"], ["1", "2"]], page: 2 },
      { kind: "text", text: "After the table.", page: 2 },
    ]);
    expect(chunks.map((c) => c.kind)).toEqual(["text", "table", "text"]);
    expect(chunks[2].pageStart).toBe(2);
  });

  it("splits text into small citable units and tables into rows", () => {
    expect(citableUnits("| a | b |\n| 1 | 2 |", "table")).toEqual(["| a | b |", "| 1 | 2 |"]);
    expect(citableUnits("First sentence here. ".repeat(30), "text").length).toBeGreaterThan(1);
  });
});

describe("text formats", () => {
  it("parses quoted CSV", () => {
    expect(parseCsv('name,notes\n"Smith, J","said ""hi""\nthen left"\n')).toEqual([
      ["name", "notes"],
      ["Smith, J", 'said "hi"\nthen left'],
    ]);
  });

  it("parses markdown headings and tables", () => {
    expect(blocksFromMarkdown("# Policy\n\nSome text\n\n| A | B |\n|---|---|\n| 1 | 2 |\n")).toEqual([
      { kind: "heading", text: "Policy" },
      { kind: "text", text: "Some text" },
      { kind: "table", rows: [["A", "B"], ["1", "2"]] },
    ]);
  });
});
