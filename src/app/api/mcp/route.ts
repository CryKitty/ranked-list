import { mcpDriveAccess } from "@/lib/drive-auth";
import { getSortaFolder, readNewestDriveBoards } from "@/lib/drive-store";
import type { SavedBoard } from "@/lib/types";
import { NextRequest, NextResponse } from "next/server";
const noStore = { "Cache-Control": "no-store" };
const TOOLS = [
  { name: "sorta_list_boards", description: "List every Sorta board with id, name, and item count.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "sorta_get_board", description: "Get one board by id or exact name: columns in order, each column's items with every stored field.", inputSchema: { type: "object", properties: { board: { type: "string", description: "Board id or exact board name." } }, required: ["board"], additionalProperties: false } },
  { name: "sorta_search_items", description: "Case-insensitive substring search on item titles across all boards. Returns board name, column name, and the item.", inputSchema: { type: "object", properties: { query: { type: "string", description: "Substring to match in item titles." } }, required: ["query"], additionalProperties: false } },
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

async function getBoard(ref: string) {
  const all = await boards();
  const board = all.find(b => b.id === ref) ?? all.find(b => b.title === ref);
  if (!board) throw new Error(`No board matching "${ref}".`);
  return {
    id: board.id, name: board.title, slug: board.publicSlug ?? null, settings: board.settings,
    field_definitions: board.settings.fieldDefinitions,
    columns: board.columns.map(column => ({
      ...column, items: (board.cardsByColumn[column.id] ?? []).map(item => ({
        entry: { id: item.entryId, column_id: column.id, item_id: item.itemId }, item,
      })),
    })),
  };
}

async function searchItems(query: string) {
  const needle = query.toLowerCase();
  return (await boards()).flatMap(board => {
    const matches = new Map<string, { board_name: string; column_names: string[]; item: SavedBoard["cardsByColumn"][string][number] }>();
    for (const column of board.columns) {
      for (const item of board.cardsByColumn[column.id] ?? []) {
        if (!item.title?.toLowerCase().includes(needle)) continue;
        const existing = matches.get(item.itemId);
        if (existing) {
          if (!existing.column_names.includes(column.title)) existing.column_names.push(column.title);
        } else {
          matches.set(item.itemId, { board_name: board.title, column_names: [column.title], item });
        }
      }
    }
    return [...matches.values()];
  });
}

export async function POST(request: NextRequest) { const token = process.env.SORTA_MCP_TOKEN; const auth = request.headers.get("authorization") ?? ""; const presented = auth.startsWith("Bearer ") ? auth.slice(7) : ""; if (!token || !presented || !timingSafeEqual(presented, token)) { return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore }); } let body: { id?: unknown; method?: string; params?: Record<string, unknown> }; try { body = await request.json(); } catch { return rpcError(null, -32700, "Parse error", 400); } const { id, method, params } = body; try { if (method === "initialize") { return rpc(id, { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "sorta", version: "1.0.0" } }); } if (method === "notifications/initialized" || method === "ping") return rpc(id, {}); if (method === "tools/list") return rpc(id, { tools: TOOLS }); if (method === "tools/call") { const name = params?.name as string; const args = (params?.arguments ?? {}) as Record<string, unknown>; let result: unknown; if (name === "sorta_list_boards") result = await listBoards(); else if (name === "sorta_get_board") result = await getBoard(String(args.board ?? "")); else if (name === "sorta_search_items") result = await searchItems(String(args.query ?? "")); else return rpcError(id, -32602, `Unknown tool: ${name}`); return rpc(id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: { result } }); } return rpcError(id, -32601, `Method not found: ${method}`); } catch (cause) { return rpc(id, { content: [{ type: "text", text: cause instanceof Error ? cause.message : "Tool failed." }], isError: true }); } }
export async function GET() { return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore }); }
