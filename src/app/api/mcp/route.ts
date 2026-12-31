import { writes, writeItem } from "./writes";
import { mcpDriveAccess } from "@/lib/drive-auth";
import { getSortaFolder, readNewestDriveBoards } from "@/lib/drive-store";
import type { SavedBoard } from "@/lib/types";
import { NextRequest, NextResponse } from "next/server";
const noStore = { "Cache-Control": "no-store" };
const boardArg = { type: "string", description: "Board ID or case-insensitive name." };
const limitArg = { type: "integer", default: 20, description: "Clamped to 1–50." };
const TOOLS = [
  { name: "sorta_list_boards", description: "List every Sorta board with id, name, and item count.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  {
    name: "sorta_list_columns",
    description: "List column IDs, titles and counts. For top N, call sorta_list_columns then sorta_get_items with limit=N. Never request whole boards.",
    inputSchema: { type: "object", properties: { board: boardArg }, required: ["board"], additionalProperties: false },
  },
  {
    name: "sorta_get_items",
    description: "Read one ranked page in stored order. For top N, use sorta_list_columns first, then limit=N. Page with offset for more than 50. Never request whole boards.",
    inputSchema: {
      type: "object",
      properties: {
        board: boardArg,
        column: { type: "string", description: "Column ID or case-insensitive title. Defaults to the first non-empty column." },
        offset: { type: "integer", minimum: 0, default: 0 },
        limit: limitArg,
      },
      required: ["board"], additionalProperties: false,
    },
  },
  {
    name: "sorta_search_items",
    description: "Search titles across boards by case-insensitive substring. Returns a limited page of ranked matches and the full match count.",
    inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1 }, limit: limitArg }, required: ["query"], additionalProperties: false },
  },
  ...writes,
];
function timingSafeEqual(a: string, b: string) { const enc = new TextEncoder(); const ab = enc.encode(a); const bb = enc.encode(b); let diff = ab.length ^ bb.length; const len = Math.max(ab.length, bb.length); for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0); return diff === 0; }
function rpc(id: unknown, result: unknown) { return NextResponse.json({ jsonrpc: "2.0", id: id ?? null, result }, { headers: noStore }); }
function rpcError(id: unknown, code: number, message: string, status = 200) { return NextResponse.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, { status, headers: noStore }); }

async function boards(): Promise<SavedBoard[]> {
  try {
    const token = await mcpDriveAccess();
    if (token) {
      const folder = await getSortaFolder(token, false);
      return folder ? await readNewestDriveBoards(token, folder, { strict: true }) : [];
    }
  } catch {
    throw new Error("Could not read Sorta boards. Check owner consent and Drive availability.");
  }
  throw new Error("Sorta MCP data access is not configured.");
}

async function listBoards() {
  return (await boards()).map(board => ({
    id: board.id, name: board.title, slug: board.publicSlug ?? null,
    item_count: new Set(Object.values(board.cardsByColumn).flat().map(card => card.itemId)).size,
  }));
}

type Args = Record<string, unknown>;

function resolveName<T extends { id: string; title: string }>(choices: T[], ref: unknown, kind: string) {
  const key = typeof ref === "string" ? ref.trim().toLowerCase() : "";
  const found = choices.find(c => c.id === ref) ?? choices.find(c => key && c.title.toLowerCase() === key);
  if (!found) throw new Error(`Unknown ${kind}. Available: ${choices.map(c => c.title).join(", ") || "(none)"}`);
  return found;
}

function integer(value: unknown, fallback: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Offset and limit must be integers.");
  return value;
}

function pageLimit(args: Args) {
  return Math.max(1, Math.min(50, integer(args.limit, 20)));
}

async function listColumns(args: Args) {
  const board = resolveName(await boards(), args.board, "board");
  return {
    board: board.title,
    columns: board.columns.map(({ id, title }) => ({
      id, title, item_count: board.cardsByColumn[id]?.length ?? 0,
    })),
  };
}

async function getItems(args: Args) {
  const offset = Math.max(0, integer(args.offset, 0));
  const limit = pageLimit(args);
  const board = resolveName(await boards(), args.board, "board");
  const column = args.column === undefined
    ? board.columns.find(c => board.cardsByColumn[c.id]?.length)
    : resolveName(board.columns, args.column, "column");
  const cards = column ? board.cardsByColumn[column.id] ?? [] : [];
  return {
    board: board.title, column: column?.title ?? null, total: cards.length, offset, limit,
    items: cards.slice(offset, offset + limit).map(({ title, series, releaseYear }, index) => ({
      rank: offset + index + 1, title, series: series || undefined, releaseYear: releaseYear || undefined,
    })),
  };
}

async function searchItems(args: Args) {
  const needle = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  if (!needle) throw new Error("Provide a non-empty title query.");
  const limit = pageLimit(args);
  const items: { board: string; column: string; rank: number; title: string; series?: string }[] = [];
  let total_matches = 0;
  for (const board of await boards()) {
    for (const column of board.columns) {
      const cards = board.cardsByColumn[column.id] ?? [];
      for (const [index, { title, series }] of cards.entries()) {
        if (!title?.toLowerCase().includes(needle)) continue;
        total_matches++;
        if (items.length < limit) items.push({ board: board.title, column: column.title, rank: index + 1, title, series: series || undefined });
      }
    }
  }
  return { total_matches, items };
}

export async function POST(request: NextRequest) { const token = process.env.SORTA_MCP_TOKEN; const auth = request.headers.get("authorization") ?? ""; const presented = auth.startsWith("Bearer ") ? auth.slice(7) : ""; if (!token || !presented || !timingSafeEqual(presented, token)) { return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore }); } let body: { id?: unknown; method?: string; params?: Record<string, unknown> }; try { body = await request.json(); } catch { return rpcError(null, -32700, "Parse error", 400); } const { id, method, params } = body; try { if (method === "initialize") { return rpc(id, { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "sorta", version: "1.0.0" } }); } if (method === "notifications/initialized" || method === "ping") return rpc(id, {}); if (method === "tools/list") return rpc(id, { tools: TOOLS }); if (method === "tools/call") {
      const name = params?.name;
      const args = (params?.arguments ?? {}) as Args;
      let result: unknown;
      if (name === "sorta_list_boards") result = await listBoards();
      else if (name === "sorta_list_columns") result = await listColumns(args);
      else if (name === "sorta_get_items") result = await getItems(args);
      else if (name === "sorta_search_items") result = await searchItems(args);
      else if (typeof name === "string" && writes.some(tool => tool.name === name)) result = await writeItem(name, args);
      else return rpcError(id, -32602, `Unknown tool: ${name}`);
      const content = [{ type: "text", text: JSON.stringify(result) }];
      // Preserve the original board listing contract, avoid duplicating pages on the wire.
      return rpc(id, name === "sorta_list_boards" ? { content, structuredContent: { result } } : { content });
    }
    return rpcError(id, -32601, `Method not found: ${method}`); } catch (cause) { return rpc(id, { content: [{ type: "text", text: cause instanceof Error ? cause.message : "Tool failed." }], isError: true }); } }
export async function GET() { return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore }); }
