export type Block =
  | { kind: "heading"; text: string; page?: number }
  | { kind: "text"; text: string; page?: number }
  | { kind: "table"; rows: string[][]; page?: number };

export interface Extracted {
  blocks: Block[];
  pageCount: number | null;
  warnings: string[];
}

export interface Chunk {
  ord: number;
  kind: "text" | "table";
  heading: string | null;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
}
