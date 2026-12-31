import type { CardEntry, ColumnDefinition, SavedBoard } from "@/lib/types";
import { DriveAuthError, mcpDriveAccess } from "@/lib/drive-auth";
import { getSortaFolder, readNewestDriveBoards, writeDriveBoard } from "@/lib/drive-store";

const string = { type: "string", minLength: 1 };
const board = { ...string, description: "Board ID or case-insensitive name." };
const column = { ...string, description: "Column ID or case-insensitive name." };
const title_or_id = { ...string, description: "Exact normalized title, item ID or unique entry ID." };
const series = { type: "string", description: "Series name, e.g. The Witcher. An empty string clears it." };
const image_url = { ...string, description: "Direct HTTP(S) image URL stored as imageUrl." };
const position = { oneOf: [{ type: "string", enum: ["top", "bottom"] }, { type: "integer", minimum: 1 }], default: "bottom" };

function tool(name: string, description: string, properties: Record<string, unknown>, ...required: string[]) {
  return { name, description, inputSchema: { type: "object", properties: { board, ...properties },
    required: ["board", ...required], additionalProperties: false } };
}

export const writes = [
  tool("sorta_add_item", "Search first with sorta_search_items to avoid duplicates. Add with optional image_url. Defaults to first column, bottom. Exact duplicates return added:false.",
    { column, title: string, series, image_url, position }, "title"),
  tool("sorta_update_item", "Search first to confirm the card. Change only supplied fields. Use image_url for artwork. A column change appends.",
    { title_or_id, new_title: string, series, image_url, column }, "title_or_id"),
  tool("sorta_move_item", "Search first. Move or reorder at top, bottom (default), or one-based rank.",
    { title_or_id, to_column: column, position }, "title_or_id", "to_column"),
  tool("sorta_delete_item", "Destructive. Search first and confirm the exact card before deleting its entry.",
    { title_or_id }, "title_or_id"),
];

type Args = Record<string, unknown>;
const normalize = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

function resolve<T extends { id: string; title: string }>(choices: T[], value: unknown, kind: string) {
  const key = normalize(String(value));
  const byId = choices.filter(c => c.id === value);
  const matches = byId.length ? byId : choices.filter(c => normalize(c.title) === key);
  if (matches.length !== 1) throw new Error("Unknown or ambiguous " + kind + ". Use a unique ID.");
  return matches[0];
}

function insert(cards: CardEntry[], card: CardEntry, position: unknown = "bottom") {
  const rank = position === "top" ? 1 : position === "bottom" ? cards.length + 1 : position;
  if (typeof rank !== "number" || !Number.isSafeInteger(rank) || rank < 1 || rank > cards.length + 1)
    throw new Error("Position must be top, bottom or a valid one-based rank.");
  cards.splice(rank - 1, 0, card);
  return rank;
}

export function change(boards: SavedBoard[], name: string, args: Args) {
  const schema = writes.find(t => t.name === name)?.inputSchema;
  if (!schema || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid tool arguments.");
  for (const key of new Set([...schema.required, ...Object.keys(args)])) {
    const value = args[key];
    if (!Object.hasOwn(schema.properties, key) || (key !== "position" && (typeof value !== "string" || (key !== "series" && !value.trim()))))
      throw new Error("Invalid or missing field: " + key);
  }
  const seriesName = typeof args.series === "string" ? args.series.trim() : undefined;
  const image = args.image_url as string | undefined;
  if (image !== undefined && (!/^https?:\/\//i.test(image) || !URL.canParse(image)))
    throw new Error("Provide an HTTP(S) image_url.");

  const board = resolve(boards, args.board, "board");
  const entries = board.columns.flatMap(column => (board.cardsByColumn[column.id] ?? [])
    .map((card, index) => ({ card, column, rank: index + 1 })));
  type Entry = typeof entries[number];
  const describe = ({ card, column, rank }: Entry) => ({
    board: board.title, column: column.title, rank, title: card.title, item_id: card.itemId, entry_id: card.entryId,
  });
  const cards = (column: ColumnDefinition) => board.cardsByColumn[column.id] ??= [];
  const now = new Date().toISOString();
  function save(entry: Entry, flags: Record<string, boolean>) {
    board.updatedAt = now;
    return { snapshot: board, result: { ...flags, ...describe(entry) } };
  }

  if (name === "sorta_add_item") {
    const title = String(args.title).trim();
    const existing = entries.find(e => normalize(e.card.title) === normalize(title));
    if (existing) return { snapshot: null, result: { added: false, ...describe(existing) } };
    const column = args.column === undefined ? board.columns[0] : resolve(board.columns, args.column, "column");
    if (!column) throw new Error("Board has no columns.");
    const card = { title, imageUrl: image ?? "", series: seriesName ?? "", addedAt: now,
      itemId: "item-" + crypto.randomUUID(), entryId: "entry-" + crypto.randomUUID() };
    return save({ card, column, rank: insert(cards(column), card, args.position) }, { added: true });
  }

  const ref = String(args.title_or_id).trim();
  const key = normalize(ref);
  const ids = entries.filter(e => e.card.entryId === ref || e.card.itemId === ref);
  const matches = ids.length ? ids : entries.filter(e => normalize(e.card.title) === key);
  if (matches.length !== 1) {
    const words = key.split(" ");
    const near = matches.length ? matches : entries.filter(e => {
      const title = normalize(e.card.title);
      return words.some(word => title.includes(word)) || title.startsWith(key.slice(0, 3));
    });
    throw new Error((matches.length ? "Ambiguous" : "Missing") + " card. Near matches (use entry_id): " +
      JSON.stringify(near.slice(0, 5).map(describe)));
  }
  const entry = matches[0];
  const { card, column, rank } = entry;
  if (name === "sorta_delete_item") {
    cards(column).splice(rank - 1, 1);
    return save(entry, { deleted: true });
  }
  const move = name === "sorta_move_item";
  const target = move ? args.to_column : args.column;
  const dest = target === undefined ? column : resolve(board.columns, target, "column");
  if (!move) {
    if (args.new_title === undefined && seriesName === undefined && image === undefined && target === undefined)
      throw new Error("Supply new_title, series, image_url or column.");
    if (args.new_title !== undefined) card.title = String(args.new_title).trim();
    if (seriesName !== undefined) card.series = seriesName;
    if (image !== undefined) card.imageUrl = image;
  }
  if (move || dest !== column) {
    cards(column).splice(rank - 1, 1);
    entry.rank = insert(cards(dest), card, args.position);
    entry.column = dest;
  }
  return save(entry, move ? { moved: true } : { updated: true });
}

export async function writeItem(name: string, args: Args) {
  const token = await mcpDriveAccess(true).catch((error: unknown) => {
    if (error instanceof DriveAuthError) throw error;
    throw new Error("Google authorization unavailable. Retry later.");
  });
  if (!token) throw new Error("Missing Worker Drive configuration, owner or refresh credential.");
  const folder = await getSortaFolder(token, false);
  if (!folder) throw new Error("Missing Sorta folder.");
  const boards = await readNewestDriveBoards(token, folder, { strict: true });
  const { snapshot, result } = change(boards, name, args);
  if (snapshot) await writeDriveBoard(token, folder, snapshot, { preserveFields: true });
  return result;
}
