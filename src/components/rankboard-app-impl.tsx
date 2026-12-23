"use client";

import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  AutoScrollActivator,
  DndContext,
  DragOverlay,
  DragEndEvent,
  MouseSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  defaultAnimateLayoutChanges,
  horizontalListSortingStrategy,
  rectSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { User } from "@supabase/supabase-js";
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  BookOpen,
  Check,
  Clock,
  CheckCheck,
  CircleDashed,
  Clapperboard,
  ClipboardPaste,
  Edit3,
  Filter,
  Gamepad2,
  Hash,
  Heart,
  ImagePlus,
  ListOrdered,
  LoaderCircle,
  MoveVertical,
  LogIn,
  LogOut,
  MoreHorizontal,
  Moon,
  Music4,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Share2,
  RectangleHorizontal,
  RectangleVertical,
  Rows3,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Tv,
  Upload,
  WandSparkles,
  Wrench,
  X,
  Link2,
} from "lucide-react";
import {
  FieldDefinitionManager,
  MenuSectionButton,
  ToggleSwitch,
} from "@/components/rankboard-fields";
import { VisualThemeControl } from "@/components/visual-theme-control";
import { BoardHistoryDialog } from "@/components/board-history-dialog";
import { AddCardDialog, BoardSetupDialog, EditCardDialog, SeriesInput, ShareBoardDialog, WelcomeDialog } from "@/components/rankboard-dialogs";
import { parseTrelloBoardExport } from "@/lib/trello-import";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { driveRequest, signInWithGoogle, useDriveSync } from "@/lib/drive-client";
import { preserveLocalDriveArtwork } from "@/lib/drive-format";
import { optimizeImageFile } from "@/lib/image-processing";
import { getArtworkDisplayUrl, getArtworkProxyUrl, isTrelloHostedArtworkUrl } from "@/lib/artwork-url";
import {
  loadBoardChangeHistory,
  undoBoardChange,
  type BoardChangeRecord,
} from "@/lib/board-change-history";
import {
  compareTitlesForDisplay,
  getDisplayCardText,
  getSeriesFilterDisplayLabel,
  getTierKey,
  matchesTierFilter,
  normalizeTitleForComparison,
} from "@/lib/rankboard-display";
import {
  AddCardTarget,
  ArtworkPickerState,
  ArtworkSearchMode,
  BoardBackupSnapshot,
  CardDraft,
  CardEditorDraft,
  UpNextEntry,
  ColumnEditorDraft,
  DuplicateCleanupSuggestion,
  MobileAddCardTarget,
  MoveAllCardsState,
  MoveCardState,
  PairwiseQuizReview,
  PairwiseQuizState,
  PendingColumnDelete,
  PendingDuplicateAction,
  PendingMirrorDelete,
  PendingMirrorLinkSuggestion,
  PendingPairwiseQuizResume,
  PendingSharedColumnInclude,
  RankBadge,
  SeriesScrapeSuggestion,
  ShareDraft,
  ThumbnailScrapeSuggestion,
  TierFilter,
  TierRowAddState,
  TierListConversionState,
  TierRowOptionsState,
  TitleTidySuggestion,
} from "@/lib/rankboard-app-types";
import {
  getLastActiveBoardStorageKey,
  getPairwiseQuizProgressStorageKey,
  getUserBoardCacheKey,
  LOCAL_BACKUP_STORAGE_KEY,
  readLocalBoardState,
  writeLocalBoardState,
  readStoredPreferredBoardId,
  SHARED_BOARD_TEMPLATE_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "@/lib/rankboard-storage";
import {
  deletePairwiseQuizProgress,
  ensureNormalizedProfile,
  loadPairwiseQuizProgress,
  loadNormalizedBoards,
  saveBoardSnapshots,
  savePairwiseQuizProgress as savePairwiseQuizProgressRemote,
  syncNormalizedBoards,
  uploadArtworkToStorage,
} from "@/lib/normalized-board-store";
import { BoardFieldDefinition, BoardLayout, BoardSettings, BoardSnapshot, CardEntry, CardFieldType, ColumnSortMode, ColumnDefinition, DateFieldFormat, PairwiseQuizProgress, QuizPair, QuizRating, SaveState, SavedBoard, ShareTierFilter, TierListRowDefinition, TierListViewState } from "@/lib/types";

const QUIZ_SETTLED_MATCHES = 10;
const QUIZ_PLACEMENT_MATCHES = 8;
const QUIZ_RECENT_DUELS = 6;
const DEFAULT_QUIZ_RATING: QuizRating = { rating: 1000, matches: 0 };

function quizPairKey(a: string, b: string) {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

function getRecentQuizPairs(history: PairwiseQuizState["history"]) {
  return new Set(history.slice(-QUIZ_RECENT_DUELS).map(({ pair: [a, b] }) => quizPairKey(a, b)));
}

function chooseQuizPair(
  ratings: PairwiseQuizState["ratings"],
  lastPair: QuizPair | null,
  focusEntryId: string | null,
  recentPairs?: ReadonlySet<string>,
): QuizPair {
  const entries = Object.entries(ratings);
  const focused = focusEntryId && ratings[focusEntryId].matches < QUIZ_SETTLED_MATCHES
    ? focusEntryId
    : null;
  const newcomer = entries
    .filter(([, stats]) => stats.provisional && stats.matches < QUIZ_PLACEMENT_MATCHES)
    .sort(([, a], [, b]) => a.matches - b.matches)[0]?.[0];
  const priority = focused ?? newcomer;
  const lastPairKey = lastPair ? quizPairKey(...lastPair) : null;
  const canPlay = (a: string, b: string) => {
    const key = quizPairKey(a, b);
    return (entries.length === 2 || key !== lastPairKey) && !recentPairs?.has(key);
  };

  if (priority) {
    const stats = ratings[priority];
    const opponents = entries.filter(([id]) => id !== priority);
    const experienced = opponents
      .filter(([, opponent]) => opponent.matches > 0 && !opponent.provisional)
      .sort(([, a], [, b]) => a.rating - b.rating);
    const percentile = [0.25, 0.5, 0.75][stats.matches];
    const target = stats.provisional && percentile !== undefined && experienced.length
      ? experienced[Math.round(percentile * (experienced.length - 1))][1].rating
      : stats.rating;
    const available = opponents.filter(([id]) => canPlay(priority, id));
    const established = stats.provisional
      ? available.filter(([, opponent]) => opponent.matches > 0 && !opponent.provisional)
      : [];
    const pool = established.length ? established : available;
    pool.sort(([, a], [, b]) =>
      Math.abs(a.rating - target) - Math.abs(b.rating - target) || a.matches - b.matches);
    if (pool.length) return [priority, pool[0][0]];
  }

  // Compare match counts from least to most played, then break ties by rating distance.
  let bestPair: QuizPair | null = null;
  let bestFewest = Infinity;
  let bestMost = Infinity;
  let bestDistance = Infinity;
  for (const [index, [aId, a]] of entries.entries()) {
    for (let other = index + 1; other < entries.length; other += 1) {
      const [bId, b] = entries[other];
      if (!canPlay(aId, bId)) continue;

      const fewest = Math.min(a.matches, b.matches);
      const most = Math.max(a.matches, b.matches);
      const distance = Math.abs(a.rating - b.rating);
      if (fewest < bestFewest ||
          (fewest === bestFewest && (most < bestMost ||
            (most === bestMost && distance < bestDistance)))) {
        bestPair = [aId, bId];
        bestFewest = fewest;
        bestMost = most;
        bestDistance = distance;
      }
    }
  }
  // If every eligible pair is recent, relax the window and retain the immediate-repeat rule.
  return bestPair ?? chooseQuizPair(ratings, lastPair, focusEntryId);
}

function getQuizProgress(cards: Pick<CardEntry, "entryId">[], ratings: PairwiseQuizState["ratings"]) {
  let settled = 0;
  let completedMatches = 0;
  for (const { entryId } of cards) {
    const matches = ratings[entryId]?.matches ?? 0;
    if (matches >= QUIZ_SETTLED_MATCHES) settled += 1;
    completedMatches += Math.min(matches, QUIZ_SETTLED_MATCHES);
  }
  const requiredMatches = QUIZ_SETTLED_MATCHES * cards.length;
  return {
    settled,
    fraction: requiredMatches ? completedMatches / requiredMatches : 0,
    duelsLeft: Math.ceil((requiredMatches - completedMatches) / 2),
  };
}

function isQuizSettled(ratings: PairwiseQuizState["ratings"], focusEntryId: string | null) {
  return focusEntryId
    ? (ratings[focusEntryId]?.matches ?? 0) >= QUIZ_SETTLED_MATCHES
    : Object.values(ratings).every(({ matches }) => matches >= QUIZ_SETTLED_MATCHES);
}

function playQuizDuel(state: PairwiseQuizState, score: 0 | 0.5 | 1, keepDueling: boolean): PairwiseQuizState {
  const [aId, bId] = state.pair;
  const a = state.ratings[aId];
  const b = state.ratings[bId];
  const expected = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
  const change = 32 * (score - expected);
  const ratings = {
    ...state.ratings,
    [aId]: {
      rating: a.rating + change,
      matches: a.matches + 1,
      provisional: a.provisional && a.matches + 1 < QUIZ_PLACEMENT_MATCHES,
    },
    [bId]: {
      rating: b.rating - change,
      matches: b.matches + 1,
      provisional: b.provisional && b.matches + 1 < QUIZ_PLACEMENT_MATCHES,
    },
  };
  const history = [...state.history, { pair: state.pair, lastPair: state.lastPair, before: [a, b] }] satisfies PairwiseQuizState["history"];
  return {
    ...state,
    ratings,
    pair: !keepDueling && isQuizSettled(ratings, state.focusEntryId)
      ? state.pair
      : chooseQuizPair(ratings, state.pair, state.focusEntryId, getRecentQuizPairs(history)),
    lastPair: state.pair,
    history,
  };
}

function undoQuizDuel(state: PairwiseQuizState): PairwiseQuizState {
  const step = state.history.at(-1);
  if (!step) return state;

  const [aId, bId] = step.pair;
  return {
    ...state,
    pair: step.pair,
    lastPair: step.lastPair,
    ratings: { ...state.ratings, [aId]: step.before[0], [bId]: step.before[1] },
    history: state.history.slice(0, -1),
  };
}

type ArtworkFieldKind = "landscape" | "portrait";

const initialDraft: CardDraft = {
  upNext: false,
  title: "",
  imageUrl: "",
  imageStoragePath: undefined,
  mobileBoardImageUrl: "",
  mobileTierListImageUrl: "",
  series: "",
  releaseYear: "",
  notes: "",
  customFields: {},
  columnId: "",
  newColumnTitle: "",
};

const NEW_COLUMN_OPTION = "__new_column__";
const DEFAULT_DATE_FIELD_FORMAT: DateFieldFormat = "mm/dd/yyyy";
type BoardHistoryEntry = {
  label: string;
  snapshot: BoardSnapshot;
};
type TierListSeedColumnMode = "seed" | "pool" | "exclude";
type TierListSeedPromptState = {
  columns: Array<{
    id: string;
    title: string;
    cardCount: number;
    mode: TierListSeedColumnMode;
  }>;
  seriesFilter: string;
  tierFilter: ShareTierFilter;
};
const DEFAULT_BOARD_SETTINGS: BoardSettings = {
  cardLabel: "",
  boardIconKey: "",
  boardIconUrl: "",
  boardLayout: "board",
  tierListCardAspectRatio: "square",
  tierListRowOverflow: "wrap",
  tierListExcludedColumnIds: [],
  tierListAutoSeedExcludedColumnIds: [],
  tierListView: undefined,
  publicShare: {
    view: "board",
    columnIds: [],
  },
  pairwiseQuizProgressByColumn: {},
  showSeriesOnCards: false,
  collapseCards: false,
  showTierHighlights: true,
  includeSeriesField: true,
  includeReleaseYearField: true,
  includeImageField: true,
  includeNotesField: true,
  fieldDefinitions: [],
  restoreShowSeriesOnExpand: false,
};


// History entries used to fall back to "latest change" for almost
// every action, which made the Undo confirmation useless. This
// differ compares the before/after snapshots and names the actual
// change ("adding 'Bravo' to To Play", "flagging 'Delta' as
// Up Next", "moving 'Echo' from 2023 to To Play"...).
function describeBoardChange(previous: BoardSnapshot, next: BoardSnapshot): string {
  const prevCols = new Map(previous.columns.map((column) => [column.id, column]));
  const nextCols = new Map(next.columns.map((column) => [column.id, column]));
  const changes: string[] = [];

  for (const column of next.columns) {
    if (!prevCols.has(column.id)) {
      changes.push(`adding the column '${column.title}'`);
    }
  }
  for (const column of previous.columns) {
    if (!nextCols.has(column.id)) {
      changes.push(`deleting the column '${column.title}'`);
    }
  }
  for (const column of next.columns) {
    const before = prevCols.get(column.id);
    if (before && before.title !== column.title) {
      changes.push(`renaming '${before.title}' to '${column.title}'`);
    }
  }

  const prevLoc = new Map<string, { columnId: string; card: CardEntry }>();
  const nextLoc = new Map<string, { columnId: string; card: CardEntry }>();
  for (const [columnId, cards] of Object.entries(previous.cardsByColumn)) {
    for (const card of cards) {
      prevLoc.set(card.entryId, { columnId, card });
    }
  }
  for (const [columnId, cards] of Object.entries(next.cardsByColumn)) {
    for (const card of cards) {
      nextLoc.set(card.entryId, { columnId, card });
    }
  }
  const colTitle = (id: string) => nextCols.get(id)?.title ?? prevCols.get(id)?.title ?? "a column";

  for (const [entryId, nl] of nextLoc) {
    const pl = prevLoc.get(entryId);
    if (!pl) {
      changes.push(`adding '${nl.card.title}' to ${colTitle(nl.columnId)}`);
      continue;
    }
    if (pl.columnId !== nl.columnId) {
      changes.push(`moving '${nl.card.title}' from ${colTitle(pl.columnId)} to ${colTitle(nl.columnId)}`);
      continue;
    }
    if (JSON.stringify(pl.card) !== JSON.stringify(nl.card)) {
      if (pl.card.title !== nl.card.title) {
        changes.push(`renaming '${pl.card.title}' to '${nl.card.title}'`);
      } else if (Boolean(pl.card.upNext) !== Boolean(nl.card.upNext)) {
        changes.push(
          nl.card.upNext
            ? `flagging '${nl.card.title}' as Up Next`
            : `removing the Up Next flag from '${nl.card.title}'`,
        );
      } else if (pl.card.imageUrl !== nl.card.imageUrl) {
        changes.push(`changing the artwork for '${nl.card.title}'`);
      } else {
        changes.push(`editing '${nl.card.title}'`);
      }
    }
  }
  for (const [entryId, pl] of prevLoc) {
    if (!nextLoc.has(entryId)) {
      changes.push(`deleting '${pl.card.title}' from ${colTitle(pl.columnId)}`);
    }
  }

  if (changes.length === 0) {
    for (const column of next.columns) {
      const beforeOrder = (previous.cardsByColumn[column.id] ?? []).map((card) => card.entryId).join(",");
      const afterOrder = (next.cardsByColumn[column.id] ?? []).map((card) => card.entryId).join(",");
      if (beforeOrder !== afterOrder) {
        changes.push(`reordering cards in ${column.title}`);
        break;
      }
    }
  }
  if (changes.length === 0) {
    const beforeOrder = previous.columns.map((column) => column.id).join(",");
    const afterOrder = next.columns.map((column) => column.id).join(",");
    if (beforeOrder !== afterOrder) {
      changes.push("reordering the columns");
    }
  }
  if (changes.length === 0) {
    for (const column of next.columns) {
      const before = prevCols.get(column.id);
      if (before && JSON.stringify(before) !== JSON.stringify(column)) {
        changes.push(`changing settings for ${column.title}`);
        break;
      }
    }
  }

  if (changes.length === 0) {
    return "latest change";
  }
  if (changes.length === 1) {
    return changes[0];
  }
  return `${changes[0]} and ${changes.length - 1} more change${changes.length - 1 === 1 ? "" : "s"}`;
}

function createStarterBoardSnapshot(): BoardSnapshot {
  const starterColumnId = makeId("column");
  const starterColumn: ColumnDefinition = {
    id: starterColumnId,
    title: "New Column",
    description: "",
    type: "ranked",
    accent: COLUMN_ACCENTS[0] ?? "from-amber-300 via-orange-400 to-rose-500",
  };

  return {
    columns: [starterColumn],
    cardsByColumn: {
      [starterColumnId]: [],
    },
  };
}

function createTierListBoardSnapshot(): BoardSnapshot {
  const rows = createDefaultTierListRows().map((row) => ({
    id: makeId("column"),
    title: row.title,
    description: "",
    type: "ranked" as const,
    accent: row.accent,
    dontRank: true,
    sortMode: "manual" as const,
  }));

  return {
    columns: rows,
    cardsByColumn: Object.fromEntries(rows.map((row) => [row.id, []])),
  };
}

function createDefaultTierListRows(): TierListRowDefinition[] {
  return [
    { id: makeId("tier-row"), title: "S", accent: "from-amber-300 via-yellow-400 to-orange-500" },
    { id: makeId("tier-row"), title: "A", accent: "from-rose-300 via-pink-400 to-fuchsia-500" },
    { id: makeId("tier-row"), title: "B", accent: "from-cyan-300 via-sky-400 to-blue-500" },
    { id: makeId("tier-row"), title: "C", accent: "from-emerald-300 via-green-400 to-teal-500" },
    { id: makeId("tier-row"), title: "D", accent: "from-violet-300 via-indigo-400 to-purple-500" },
    { id: makeId("tier-row"), title: "Pool", accent: "from-slate-300 via-slate-400 to-slate-500" },
  ];
}

function getTierListPoolRowId(rows: Array<Pick<TierListRowDefinition, "id" | "title">>) {
  return (
    rows.find((row) => ["unsorted", "pool"].includes(row.title.trim().toLowerCase()))?.id ??
    rows[rows.length - 1]?.id ??
    ""
  );
}

function getTierListUnsortedColumnId(columns: ColumnDefinition[]) {
  return getTierListPoolRowId(columns);
}

function getTierListRankedCards(columns: ColumnDefinition[], cardsByColumn: Record<string, CardEntry[]>) {
  const unsortedColumnId = getTierListUnsortedColumnId(columns);
  const rankedCards: CardEntry[] = [];

  for (const column of columns) {
    if (column.id === unsortedColumnId) {
      continue;
    }
    rankedCards.push(...(cardsByColumn[column.id] ?? []));
  }

  return {
    rankedCards,
    unsortedCards: unsortedColumnId ? (cardsByColumn[unsortedColumnId] ?? []) : [],
    unsortedColumnId,
  };
}

function createEmptyBoard(title = "New Board", layout: BoardLayout = "board"): SavedBoard {
  const timestamp = new Date().toISOString();
  const starterSnapshot = createStarterBoardSnapshot();

  return {
    id: makeId("board"),
    title,
    settings: getDefaultBoardSettings(title, layout),
    columns: starterSnapshot.columns,
    cardsByColumn: starterSnapshot.cardsByColumn,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function getTierListEligibleCards(
  columns: ColumnDefinition[],
  cardsByColumn: Record<string, CardEntry[]>,
  excludedColumnIds: string[] = [],
) {
  const eligibleCards: CardEntry[] = [];
  const eligibleCardsByEntryId = new Map<string, CardEntry>();
  const eligibleItemIds = new Set<string>();
  const excludedColumnIdSet = new Set(excludedColumnIds);

  for (const column of columns) {
    if (column.mirrorsEntireBoard || !isRankedColumn(column) || excludedColumnIdSet.has(column.id)) {
      continue;
    }

    for (const card of cardsByColumn[column.id] ?? []) {
      if (
        card.mirroredFromEntryId ||
        eligibleCardsByEntryId.has(card.entryId) ||
        eligibleItemIds.has(card.itemId)
      ) {
        continue;
      }

      eligibleCards.push(card);
      eligibleCardsByEntryId.set(card.entryId, card);
      eligibleItemIds.add(card.itemId);
    }
  }

  return {
    eligibleCards,
    eligibleCardsByEntryId,
  };
}

function normalizeTierListViewState(
  tierListView: TierListViewState | undefined,
  columns: ColumnDefinition[],
  cardsByColumn: Record<string, CardEntry[]>,
  excludedColumnIds: string[] = [],
  allowedEntryIds?: Set<string>,
): TierListViewState {
  const { eligibleCards } = getTierListEligibleCards(columns, cardsByColumn, excludedColumnIds);
  const eligibleEntryIds = new Set(
    eligibleCards
      .map((card) => card.entryId)
      .filter((entryId) => !allowedEntryIds || allowedEntryIds.has(entryId)),
  );
  const rows =
    tierListView?.rows && tierListView.rows.length > 0
      ? tierListView.rows.map((row, index) => ({
          id: row.id || makeId("tier-row"),
          title: row.title?.trim() || `Row ${index + 1}`,
          accent: row.accent || (COLUMN_ACCENTS[index % COLUMN_ACCENTS.length] ?? COLUMN_ACCENTS[0]),
        }))
      : createDefaultTierListRows();
  const poolRowId = getTierListPoolRowId(rows);
  const normalizedEntryIdsByRow: Record<string, string[]> = {};
  const assignedEntryIds = new Set<string>();

  for (const row of rows) {
    const rawEntryIds = tierListView?.entryIdsByRow?.[row.id] ?? [];
    normalizedEntryIdsByRow[row.id] = rawEntryIds.filter((entryId) => {
      if (!eligibleEntryIds.has(entryId) || assignedEntryIds.has(entryId)) {
        return false;
      }

      assignedEntryIds.add(entryId);
      return true;
    });
  }

  const unassignedEntryIds = eligibleCards
    .map((card) => card.entryId)
    .filter((entryId) => eligibleEntryIds.has(entryId) && !assignedEntryIds.has(entryId));

  normalizedEntryIdsByRow[poolRowId] = [
    ...(normalizedEntryIdsByRow[poolRowId] ?? []),
    ...unassignedEntryIds,
  ];

  return {
    rows,
    entryIdsByRow: normalizedEntryIdsByRow,
  };
}

function shouldSeedTierListFromKanban(tierListView: TierListViewState) {
  const poolRowId = getTierListPoolRowId(tierListView.rows);

  return tierListView.rows.every((row) => {
    if (row.id === poolRowId) {
      return true;
    }

    return (tierListView.entryIdsByRow[row.id] ?? []).length === 0;
  });
}

function seedTierListFromKanbanRankings(
  tierListView: TierListViewState,
  columns: ColumnDefinition[],
  cardsByColumn: Record<string, CardEntry[]>,
  excludedColumnIds: string[] = [],
  options?: {
    seriesFilter?: string;
    tierFilter?: ShareTierFilter;
  },
): TierListViewState {
  const poolRowId = getTierListPoolRowId(tierListView.rows);
  const rankedRows = tierListView.rows.filter((row) => row.id !== poolRowId);
  const excludedColumnIdSet = new Set(excludedColumnIds);
  const selectedSeries = options?.seriesFilter?.trim() ?? "";
  const selectedTierFilter = options?.tierFilter ?? "all";
  const shouldFilterPool = Boolean(selectedSeries) || selectedTierFilter !== "all";

  if (rankedRows.length === 0) {
    return tierListView;
  }

  const assignedEntryIds = new Set<string>();
  const assignedItemIds = new Set<string>();
  const rankedEntryIds: string[] = [];
  const rankedColumns = columns.filter(
    (item) => !item.mirrorsEntireBoard && isRankedColumn(item) && !excludedColumnIdSet.has(item.id),
  );
  const maxRankedColumnLength = Math.max(
    0,
    ...rankedColumns.map((column) => cardsByColumn[column.id]?.length ?? 0),
  );

  for (let rankIndex = 0; rankIndex < maxRankedColumnLength; rankIndex += 1) {
    for (const column of rankedColumns) {
      const card = cardsByColumn[column.id]?.[rankIndex];

      if (
        !card ||
        card.mirroredFromEntryId ||
        assignedEntryIds.has(card.entryId) ||
        assignedItemIds.has(card.itemId) ||
        (selectedSeries && card.series !== selectedSeries) ||
        !matchesTierFilter(rankIndex + 1, selectedTierFilter)
      ) {
        continue;
      }

      assignedEntryIds.add(card.entryId);
      assignedItemIds.add(card.itemId);
      rankedEntryIds.push(card.entryId);
    }
  }

  if (rankedEntryIds.length === 0) {
    return tierListView;
  }

  const nextEntryIdsByRow: Record<string, string[]> = Object.fromEntries(
    tierListView.rows.map((row) => [row.id, []]),
  );

  for (const [index, entryId] of rankedEntryIds.entries()) {
    const rowIndex = Math.min(
      rankedRows.length - 1,
      Math.floor((index * rankedRows.length) / rankedEntryIds.length),
    );
    nextEntryIdsByRow[rankedRows[rowIndex].id] = [
      ...(nextEntryIdsByRow[rankedRows[rowIndex].id] ?? []),
      entryId,
    ];
  }

  nextEntryIdsByRow[poolRowId] = shouldFilterPool
    ? []
    : (tierListView.entryIdsByRow[poolRowId] ?? []).filter(
        (entryId) => !assignedEntryIds.has(entryId),
      );

  return {
    ...tierListView,
    entryIdsByRow: nextEntryIdsByRow,
  };
}

function findTierListRowIdForEntry(entryId: string, tierListView: TierListViewState) {
  return (
    tierListView.rows.find((row) =>
      (tierListView.entryIdsByRow[row.id] ?? []).includes(entryId),
    )?.id ?? null
  );
}

const COLUMN_ACCENTS = [
  "from-amber-300 via-orange-400 to-rose-500",
  "from-sky-300 via-cyan-400 to-teal-500",
  "from-fuchsia-300 via-pink-400 to-rose-500",
  "from-violet-300 via-indigo-400 to-blue-500",
  "from-lime-300 via-emerald-400 to-teal-500",
  "from-red-300 via-orange-400 to-amber-500",
];

function makeFieldId(prefix = "field") {
  return `${prefix}-${crypto.randomUUID()}`;
}

function singularizeCardLabel(label: string) {
  const trimmed = label.trim();

  if (!trimmed) {
    return "";
  }

  if (/ies$/i.test(trimmed) && trimmed.length > 3) {
    return `${trimmed.slice(0, -3)}y`;
  }

  if (/s$/i.test(trimmed) && !/ss$/i.test(trimmed) && trimmed.length > 1) {
    return trimmed.slice(0, -1);
  }

  return trimmed;
}

function deriveDefaultCardLabel(boardTitle: string) {
  const cleanedTitle = boardTitle.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const vocabularyFallback = getBoardVocabulary(boardTitle).singular;

  if (!cleanedTitle || /^new board$/i.test(cleanedTitle) || /^sorta$/i.test(cleanedTitle)) {
    return "Card";
  }

  const words = cleanedTitle.split(" ");
  const lastWord = words.at(-1) ?? cleanedTitle;
  const normalizedLastWord = lastWord.toLowerCase();
  const pluralKinds = new Set([
    "albums",
    "animes",
    "books",
    "cards",
    "characters",
    "films",
    "games",
    "manga",
    "movies",
    "shows",
    "songs",
    "waifus",
  ]);

  if (words.length === 1 || pluralKinds.has(normalizedLastWord)) {
    return singularizeCardLabel(lastWord);
  }

  return vocabularyFallback;
}

function getDefaultFieldDefinitions(boardTitle: string): BoardFieldDefinition[] {
  const boardKind = getBoardKind(boardTitle);

  return [
    {
      id: "series",
      label: boardKind === "show" ? "Franchise" : "Series",
      type: "short_text",
      visible: true,
      showOnCardFront: true,
      builtInKey: "series",
    },
    {
      id: "artwork",
      label: "Artwork",
      type: "short_text",
      visible: true,
      showOnCardFront: true,
      builtInKey: "imageUrl",
    },
  ];
}

function normalizeFieldDefinitions(
  fieldDefinitions: BoardFieldDefinition[] | undefined,
  boardTitle: string,
  legacySettings?: Partial<BoardSettings>,
) {
  const defaults = getDefaultFieldDefinitions(boardTitle);

  if (!fieldDefinitions || fieldDefinitions.length === 0) {
    return defaults.map((field) => ({
      ...field,
      visible:
        field.builtInKey === "series"
          ? legacySettings?.includeSeriesField ?? field.visible
          : field.builtInKey === "releaseYear"
            ? legacySettings?.includeReleaseYearField ?? field.visible
            : field.builtInKey === "imageUrl"
              ? legacySettings?.includeImageField ?? field.visible
              : field.builtInKey === "notes"
                ? legacySettings?.includeNotesField ?? field.visible
                : field.visible,
    }));
  }

  return fieldDefinitions.map((field) => ({
    ...field,
    showOnCardFront:
      field.builtInKey === "imageUrl"
        ? field.showOnCardFront ?? true
        : field.showOnCardFront ?? false,
    showLabelOnCardFront: field.showLabelOnCardFront ?? true,
    options: field.type === "select" ? field.options ?? [] : undefined,
    dateFormat:
      field.type === "date"
        ? field.dateFormat ?? DEFAULT_DATE_FIELD_FORMAT
        : undefined,
  }));
}

function normalizePublicShareSettings(settings?: Partial<BoardSettings>["publicShare"]): NonNullable<BoardSettings["publicShare"]> {
  return {
    view: normalizeBoardLayout(settings?.view),
    columnIds: settings?.columnIds ?? [],
  };
}

function normalizeBoardLayout(layout?: BoardLayout): BoardLayout {
  return layout === "tier-list" ? "tier-list" : "board";
}

function normalizeTierListCardAspectRatio(value?: BoardSettings["tierListCardAspectRatio"]) {
  return value === "portrait" || value === "landscape" ? value : "square";
}

function normalizeTierListRowOverflow(value?: BoardSettings["tierListRowOverflow"]) {
  return value === "scroll" ? "scroll" : "wrap";
}

function getTierListArtworkVariant(
  cardAspectRatio: "portrait" | "square" | "landscape",
  isMobileViewport: boolean,
): "tier-list" | undefined {
  return isMobileViewport || cardAspectRatio === "portrait"
    ? "tier-list"
    : undefined;
}

function getTierListCardContainerClass(
  cardAspectRatio: "portrait" | "square" | "landscape",
  isMobileViewport: boolean,
) {
  if (isMobileViewport) {
    return "m-[5px] basis-[92px] w-[92px] shrink-0 self-start";
  }

  if (cardAspectRatio === "landscape") {
    return "m-[5px] basis-[306px] w-[306px] shrink-0 self-start";
  }

  if (cardAspectRatio === "portrait") {
    return "m-[5px] basis-[124px] w-[124px] shrink-0 self-start";
  }

  return "m-[5px] basis-[186px] w-[186px] shrink-0 self-start";
}

function getTierListOverlayWidthClass(
  cardAspectRatio: "portrait" | "square" | "landscape",
  isMobileViewport: boolean,
) {
  if (isMobileViewport) {
    return "w-[72px]";
  }

  if (cardAspectRatio === "landscape") {
    return "w-[258px]";
  }

  if (cardAspectRatio === "portrait") {
    return "w-[112px]";
  }

  return "w-[156px]";
}

function getTierListRankFilteredEntryIds(
  columns: ColumnDefinition[],
  cardsByColumn: Record<string, CardEntry[]>,
  excludedColumnIds: string[] = [],
  options?: {
    seriesFilter?: string;
    tierFilter?: ShareTierFilter;
  },
) {
  const selectedSeries = options?.seriesFilter?.trim() ?? "";
  const selectedTierFilter = options?.tierFilter ?? "all";
  const excludedColumnIdSet = new Set(excludedColumnIds);
  const allowedEntryIds = new Set<string>();
  const assignedItemIds = new Set<string>();
  const rankedColumns = columns.filter(
    (column) => !column.mirrorsEntireBoard && isRankedColumn(column) && !excludedColumnIdSet.has(column.id),
  );
  const maxRankedColumnLength = Math.max(
    0,
    ...rankedColumns.map((column) => cardsByColumn[column.id]?.length ?? 0),
  );

  for (let rankIndex = 0; rankIndex < maxRankedColumnLength; rankIndex += 1) {
    for (const column of rankedColumns) {
      const card = cardsByColumn[column.id]?.[rankIndex];

      if (
        !card ||
        card.mirroredFromEntryId ||
        assignedItemIds.has(card.itemId) ||
        (selectedSeries && card.series !== selectedSeries) ||
        !matchesTierFilter(rankIndex + 1, selectedTierFilter)
      ) {
        continue;
      }

      allowedEntryIds.add(card.entryId);
      assignedItemIds.add(card.itemId);
    }
  }

  return allowedEntryIds;
}

function getFullInsertIndexFromVisibleCards(
  fullCards: CardEntry[],
  visibleCards: CardEntry[],
  visibleInsertIndex: number,
) {
  const nextVisibleCard = visibleCards[visibleInsertIndex];

  if (!nextVisibleCard) {
    return fullCards.length;
  }

  const fullIndex = fullCards.findIndex((card) => card.entryId === nextVisibleCard.entryId);
  return fullIndex >= 0 ? fullIndex : fullCards.length;
}

function formatDateFieldValue(value: string, format: DateFieldFormat) {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return "";
  }

  const isoDateMatch = trimmedValue.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);

  if (!isoDateMatch) {
    return trimmedValue;
  }

  const [, year, month, day] = isoDateMatch;

  if (format === "yyyy" || !month || !day) {
    return year;
  }

  if (format === "dd/mm/yyyy") {
    return `${day}/${month}/${year}`;
  }

  return `${month}/${day}/${year}`;
}

function normalizeDateFieldInput(value: string, format: DateFieldFormat) {
  if (format === "yyyy") {
    return value.replace(/[^\d]/g, "").slice(0, 4);
  }

  const digits = value.replace(/[^\d]/g, "").slice(0, 8);

  if (digits.length <= 2) {
    return digits;
  }

  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }

  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function makeId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function isRankedColumn(column: ColumnDefinition) {
  return column.type === "ranked" && !column.dontRank && (column.sortMode ?? "manual") === "manual";
}

function getColumnSortMode(column: ColumnDefinition): ColumnSortMode {
  return column.sortMode ?? "manual";
}

function getFocusedColumnIdFromLane(lane: HTMLDivElement | null) {
  if (!lane) {
    return null;
  }

  const laneRect = lane.getBoundingClientRect();
  const laneCenter = laneRect.left + laneRect.width / 2;
  const laneVerticalCenter = laneRect.top + laneRect.height / 2;
  const columnElements = Array.from(lane.querySelectorAll<HTMLElement>("[data-column-id]"));

  if (columnElements.length === 0) {
    return null;
  }

  let bestId: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const element of columnElements) {
    const rect = element.getBoundingClientRect();
    const isFullWidthRow = rect.width >= laneRect.width * 0.7;
    const center = isFullWidthRow ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
    const distance = Math.abs(center - (isFullWidthRow ? laneVerticalCenter : laneCenter));
    const columnId = element.dataset.columnId;

    if (columnId && distance < bestDistance) {
      bestDistance = distance;
      bestId = columnId;
    }
  }

  return bestId;
}

function isColumnAutoSorted(column: ColumnDefinition) {
  return getColumnSortMode(column) !== "manual";
}

function sortCardsForColumn(cards: CardEntry[], column: ColumnDefinition) {
  const sortMode = getColumnSortMode(column);

  if (sortMode === "title-asc") {
    return [...cards].sort((left, right) => compareTitlesForDisplay(left.title, right.title));
  }

  if (sortMode === "title-desc") {
    return [...cards].sort((left, right) => compareTitlesForDisplay(right.title, left.title));
  }

  if (sortMode === "added-desc" || sortMode === "added-asc") {
    // Cards added before addedAt existed have no timestamp: they are the
    // oldest cards in the column. The sort is stable, so untimestamped
    // cards (and same-timestamp ties) keep their current relative order —
    // newest-first parks the legacy cards at the bottom in board order,
    // oldest-first lifts them to the top in board order.
    const direction = sortMode === "added-desc" ? -1 : 1;

    return [...cards].sort((left, right) => {
      const leftTime = left.addedAt ? Date.parse(left.addedAt) : Number.NaN;
      const rightTime = right.addedAt ? Date.parse(right.addedAt) : Number.NaN;
      const leftMissing = Number.isNaN(leftTime);
      const rightMissing = Number.isNaN(rightTime);

      if (leftMissing && rightMissing) return 0;
      if (leftMissing) return direction === 1 ? -1 : 1;
      if (rightMissing) return direction === 1 ? 1 : -1;

      return (leftTime - rightTime) * direction;
    });
  }

  return cards;
}

function filterCards(
  cards: CardEntry[],
  searchTerm: string,
  seriesFilter: string,
) {
  return cards.filter((card) => {
    const haystack = `${card.title} ${card.series}`.toLowerCase();
    const matchesSearch =
      searchTerm.length === 0 || haystack.includes(searchTerm.toLowerCase());
    const matchesSeries =
      seriesFilter.length === 0 || card.series === seriesFilter;

    return matchesSearch && matchesSeries;
  });
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function getSeriesScrapeScopedColumns(
  columns: ColumnDefinition[],
  scopeColumnId?: string,
) {
  if (scopeColumnId) {
    return columns.filter((column) => column.id === scopeColumnId);
  }

  return columns.filter((column) => !column.mirrorsEntireBoard);
}

function buildMaintenancePreviewCard(
  card: Partial<CardEntry> & Pick<CardEntry, "entryId" | "itemId" | "title">,
  overrides?: Partial<CardEntry>,
): CardEntry {
  return {
    entryId: card.entryId,
    itemId: card.itemId,
    title: card.title,
    imageUrl: card.imageUrl ?? "",
    imageStoragePath: card.imageStoragePath,
    mobileBoardImageUrl: card.mobileBoardImageUrl ?? "",
    mobileTierListImageUrl: card.mobileTierListImageUrl ?? "",
    series: card.series ?? "",
    releaseYear: card.releaseYear ?? "",
    notes: card.notes ?? "",
    customFieldValues: card.customFieldValues ?? {},
    mirroredFromEntryId: card.mirroredFromEntryId,
    ...overrides,
  };
}

function MaintenancePreviewCard({
  card,
  isDarkMode,
  collapseCards,
  showSeries,
  showArtwork,
  showTierHighlights,
  frontFieldDefinitions,
  rankBadge = null,
  className,
}: {
  card: CardEntry;
  isDarkMode: boolean;
  collapseCards: boolean;
  showSeries: boolean;
  showArtwork: boolean;
  showTierHighlights: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  rankBadge?: RankBadge | null;
  className?: string;
}) {
  return (
    <div className={clsx("w-full shrink-0 sm:w-[240px]", className)}>
      <CardTile
        card={card}
        collapseCards={collapseCards}
        isDarkMode={isDarkMode}
        showSeries={showSeries}
        showArtwork={showArtwork}
        showTierHighlights={showTierHighlights}
        frontFieldDefinitions={frontFieldDefinitions}
        rankBadge={rankBadge}
        compactImageOnly={false}
        showDragCursor={false}
      />
    </div>
  );
}

function trimBackupSnapshots(snapshots: BoardBackupSnapshot[]) {
  return snapshots
    .sort((left, right) => right.savedAt.localeCompare(left.savedAt))
    .slice(0, 10);
}

function buildBackupSnapshot(
  boards: SavedBoard[],
  activeBoardId: string,
  savedAt = new Date().toISOString(),
): BoardBackupSnapshot {
  return {
    savedAt,
    activeBoardId,
    boards: boards.map((board) => normalizeSavedBoard(board)),
  };
}

function getFilenameFromRemoteImageUrl(url: string) {
  try {
    const parsed = new URL(url);
    const lastSegment = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
    const sanitized = lastSegment.split("?")[0]?.trim();

    if (sanitized) {
      return sanitized;
    }
  } catch {
    // Fall through to the generic filename below.
  }

  return `imported-artwork-${crypto.randomUUID()}.jpg`;
}

function isLocalizableRemoteArtworkUrl(value: string) {
  return isTrelloHostedArtworkUrl(value);
}

function mergeBoardsWithActiveSnapshot(
  boards: SavedBoard[],
  activeBoardId: string,
  columns: ColumnDefinition[],
  cardsByColumn: Record<string, CardEntry[]>,
  options?: {
    touchUpdatedAt?: boolean;
  },
) {
  return boards.map((board) =>
    board.id === activeBoardId
      ? {
          ...board,
          columns,
          cardsByColumn,
          updatedAt: options?.touchUpdatedAt ? new Date().toISOString() : board.updatedAt,
        }
      : board,
  );
}

function readBoardsFromBackupRow(data: {
  columns?: unknown;
  cards_by_column?: unknown;
  updated_at?: string | null;
}) {
  const columnsPayload = data.columns as
    | ColumnDefinition[]
    | { version?: number; boards?: SavedBoard[]; activeBoardId?: string; recentSnapshots?: BoardBackupSnapshot[] }
    | undefined;
  const remoteBoardsPayload =
    columnsPayload &&
    !Array.isArray(columnsPayload) &&
    (columnsPayload.version === 2 || columnsPayload.version === 3) &&
    Array.isArray(columnsPayload.boards) &&
    columnsPayload.boards.length > 0
      ? columnsPayload
      : null;

  if (remoteBoardsPayload) {
    const boards = remoteBoardsPayload.boards ?? [];
    return {
      boards: boards.map((board) => normalizeSavedBoard(board)),
      activeBoardId: remoteBoardsPayload.activeBoardId ?? boards[0]?.id ?? null,
      recentSnapshots: Array.isArray(remoteBoardsPayload.recentSnapshots)
        ? trimBackupSnapshots(remoteBoardsPayload.recentSnapshots)
        : [],
      updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
    };
  }

  const legacyColumns = Array.isArray(columnsPayload) ? columnsPayload : null;
  const legacyCards = (data.cards_by_column as Record<string, CardEntry[]> | undefined) ?? null;

  if (legacyColumns && legacyCards) {
    const migratedBoard: SavedBoard = {
      ...createEmptyBoard("Sorta"),
      columns: legacyColumns,
      cardsByColumn: legacyCards,
      updatedAt: typeof data.updated_at === "string" ? data.updated_at : new Date().toISOString(),
    };

    return {
      boards: [migratedBoard],
      activeBoardId: migratedBoard.id,
      recentSnapshots: [],
      updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
    };
  }

  return null;
}

async function readLocalBoardsSnapshot() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const storedValue = await readLocalBoardState();

    if (!storedValue) {
      return null;
    }

    const parsedState = JSON.parse(storedValue) as
      | {
          version?: number;
          activeBoardId?: string;
          boards?: SavedBoard[];
        }
      | {
          columns?: ColumnDefinition[];
          cardsByColumn?: Record<string, CardEntry[]>;
        };

    if ("boards" in parsedState && Array.isArray(parsedState.boards) && parsedState.boards.length > 0) {
      const boards = parsedState.boards.map((board) => normalizeSavedBoard(board));
      const activeBoardId =
        parsedState.activeBoardId && boards.some((board) => board.id === parsedState.activeBoardId)
          ? parsedState.activeBoardId
          : boards[0]?.id ?? null;

      return activeBoardId
        ? {
            boards,
            activeBoardId,
          }
        : null;
    }

    const legacyColumns = "columns" in parsedState ? parsedState.columns : undefined;
    const legacyCards = "cardsByColumn" in parsedState ? parsedState.cardsByColumn : undefined;

    if (legacyColumns && legacyCards) {
      const migratedBoard: SavedBoard = {
        ...createEmptyBoard("Sorta"),
        columns: legacyColumns,
        cardsByColumn: legacyCards,
      };

      return {
        boards: [migratedBoard],
        activeBoardId: migratedBoard.id,
      };
    }
  } catch {
    // Ignore bad local cache data and fall back to an empty signed-out board.
  }

  return null;
}

function buildImageSearchUrl(
  title: string,
  artworkField: ArtworkFieldKind,
  supplementalQuery = "wallpaper",
) {
  const trimmedTitle = title.trim();
  const trimmedSupplementalQuery = supplementalQuery.trim();

  if (!trimmedTitle) {
    return null;
  }

  const url = new URL("https://www.google.com/search");
  url.searchParams.set("as_st", "y");
  url.searchParams.set("as_epq", trimmedTitle);
  if (trimmedSupplementalQuery) {
    url.searchParams.set("as_q", trimmedSupplementalQuery);
  }
  url.searchParams.set("tbm", "isch");
  url.searchParams.set("udm", "2");
  url.searchParams.set("imgar", artworkField === "portrait" ? "t" : "w");
  url.searchParams.set("tbs", artworkField === "portrait" ? "iar:t" : "iar:w");

  return url.toString();
}

function openUrlInNewTab(url: string) {
  if (typeof window === "undefined") {
    return;
  }

  window.open(url, "_blank");
}

async function openArtworkLookup(
  title: string,
  mode: ArtworkSearchMode = "image",
  artworkField: ArtworkFieldKind = "landscape",
  series = "",
) {
  const trimmedTitle = title.trim();
  const trimmedSeries = series.trim();

  if (!trimmedTitle || typeof window === "undefined") {
    return;
  }

  if (mode === "gif") {
    const gifQuery = [trimmedTitle, trimmedSeries].filter(Boolean).join(" ");
    const url = new URL(`https://tenor.com/search/${encodeURIComponent(gifQuery)}-gifs`);
    openUrlInNewTab(url.toString());
    return;
  }

  const imageSearchUrl = buildImageSearchUrl(trimmedTitle, artworkField, "wallpaper");

  if (!imageSearchUrl) {
    return;
  }

  openUrlInNewTab(imageSearchUrl);
}

function createCardDraft(card: CardEntry): CardEditorDraft {
  return {
    upNext: card.upNext ?? false,
    title: card.title,
    imageUrl: card.imageUrl,
    imageStoragePath: card.imageStoragePath,
    mobileBoardImageUrl: card.mobileBoardImageUrl ?? "",
    mobileTierListImageUrl: card.mobileTierListImageUrl ?? "",
    series: card.series,
    releaseYear: card.releaseYear ?? "",
    notes: card.notes ?? "",
    customFields: { ...(card.customFieldValues ?? {}) },
  };
}

function makeInsertDropId(columnId: string, insertIndex: number) {
  return `insert::${columnId}::${insertIndex}`;
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Image could not be read."));
    reader.readAsDataURL(blob);
  });
}

function parseDropTargetId(overId: string) {
  if (!overId.startsWith("insert::")) {
    return null;
  }

  const [, columnId, insertIndex] = overId.split("::");
  const parsedIndex = Number(insertIndex);

  if (!columnId || Number.isNaN(parsedIndex)) {
    return null;
  }

  return {
    columnId,
    insertIndex: parsedIndex,
  };
}

function isStarterBoard(
  boardColumns: ColumnDefinition[],
  boardCardsByColumn: Record<string, CardEntry[]>,
) {
  if (boardColumns.length !== 1) {
    return false;
  }

  if (boardColumns[0]?.title !== "New Column") {
    return false;
  }

  if ((boardCardsByColumn[boardColumns[0]?.id ?? ""] ?? []).length !== 0) {
    return false;
  }

  return Object.values(boardCardsByColumn).every((cards) => cards.length === 0);
}

function isEphemeralStarterBoard(board: SavedBoard) {
  return (board.title === "Sorta" || board.title === "New Board") && isStarterBoard(board.columns, board.cardsByColumn);
}

function isDisposableLocalStarter(board: SavedBoard) {
  const column = board.columns[0];
  return !board.isPublic && isEphemeralStarterBoard(board)
    && normalizeBoardLayout(board.settings.boardLayout) === "board"
    && column.type === "ranked" && !column.description?.trim() && !column.mirrorsEntireBoard;
}

function isDisposableDriveStarter(board: SavedBoard) {
  return !board.importedFromDrive && isDisposableLocalStarter(board);
}

function normalizeSavedBoard(board: SavedBoard | (Omit<SavedBoard, "settings"> & { settings?: Partial<BoardSettings> })) {
  const boardLayout = normalizeBoardLayout(board.settings?.boardLayout);

  return {
    ...board,
    columns: board.columns.map((column) => ({
      ...column,
      dontRank: column.dontRank ?? false,
      sortMode: column.sortMode ?? "manual",
      excludedMirrorItemIds: column.excludedMirrorItemIds ?? [],
      excludeFromBoardMirrors: column.excludeFromBoardMirrors ?? false,
      confirmMirrorClones: column.confirmMirrorClones ?? false,
    })),
    settings: {
      ...getDefaultBoardSettings(board.title, boardLayout),
      ...board.settings,
      boardLayout,
      tierListCardAspectRatio: normalizeTierListCardAspectRatio(board.settings?.tierListCardAspectRatio),
      tierListRowOverflow: normalizeTierListRowOverflow(board.settings?.tierListRowOverflow),
      tierListExcludedColumnIds: board.settings?.tierListExcludedColumnIds ?? [],
      tierListAutoSeedExcludedColumnIds: board.settings?.tierListAutoSeedExcludedColumnIds ?? [],
      publicShare: normalizePublicShareSettings(board.settings?.publicShare),
      fieldDefinitions: normalizeFieldDefinitions(board.settings?.fieldDefinitions, board.title, {
        ...board.settings,
        boardLayout,
      }),
    },
    cardsByColumn: Object.fromEntries(
      Object.entries(board.cardsByColumn).map(([columnId, cards]) => [
        columnId,
        cards.map((card) => ({
          ...card,
          customFieldValues: card.customFieldValues ?? {},
        })),
      ]),
    ),
    isPublic: board.isPublic ?? false,
    publicSlug: board.publicSlug ?? null,
    lastPublishedAt: board.lastPublishedAt ?? null,
  } satisfies SavedBoard;
}

function cloneBoardFromTemplate(board: SavedBoard): SavedBoard {
  const clonedAt = new Date().toISOString();
  const nextBoardId = makeId("board");
  const columnIdMap = new Map<string, string>();
  const itemIdMap = new Map<string, string>();
  const entryIdMap = new Map<string, string>();

  for (const column of board.columns) {
    columnIdMap.set(column.id, makeId("column"));
  }

  for (const cards of Object.values(board.cardsByColumn)) {
    for (const card of cards) {
      if (!itemIdMap.has(card.itemId)) {
        itemIdMap.set(card.itemId, makeId("item"));
      }
      if (!entryIdMap.has(card.entryId)) {
        entryIdMap.set(card.entryId, makeId("entry"));
      }
    }
  }

  const nextColumns = board.columns.map((column) => ({
    ...column,
    id: columnIdMap.get(column.id) ?? makeId("column"),
    autoMirrorToColumnId: column.autoMirrorToColumnId ? columnIdMap.get(column.autoMirrorToColumnId) : undefined,
    excludedMirrorItemIds: (column.excludedMirrorItemIds ?? [])
      .map((itemId) => itemIdMap.get(itemId))
      .filter((itemId): itemId is string => Boolean(itemId)),
  }));

  const nextCardsByColumn = Object.fromEntries(
    Object.entries(board.cardsByColumn).map(([columnId, cards]) => [
      columnIdMap.get(columnId) ?? makeId("column"),
      cards.map((card) => ({
        ...card,
        entryId: entryIdMap.get(card.entryId) ?? makeId("entry"),
        itemId: itemIdMap.get(card.itemId) ?? makeId("item"),
        mirroredFromEntryId: card.mirroredFromEntryId
          ? entryIdMap.get(card.mirroredFromEntryId) ?? undefined
          : undefined,
      })),
    ]),
  ) as Record<string, CardEntry[]>;

  return normalizeSavedBoard({
    ...board,
    id: nextBoardId,
    title: `${board.title} Copy`,
    settings: {
      ...board.settings,
      publicShare: {
        view: board.settings?.publicShare?.view ?? "board",
        columnIds: [],
      },
    },
    columns: nextColumns,
    cardsByColumn: nextCardsByColumn,
    isPublic: false,
    publicSlug: null,
    lastPublishedAt: null,
    createdAt: clonedAt,
    updatedAt: clonedAt,
  });
}

function countCardsInBoard(board: SavedBoard) {
  return Object.values(board.cardsByColumn).reduce(
    (columnTotal, cards) => columnTotal + cards.length,
    0,
  );
}

function getLatestBoardTimestamp(boards: SavedBoard[]) {
  return boards.reduce<string | null>((latest, board) => {
    if (!board.updatedAt) {
      return latest;
    }

    if (!latest || board.updatedAt > latest) {
      return board.updatedAt;
    }

    return latest;
  }, null);
}

function choosePreferredBoards(
  normalizedBoards: SavedBoard[],
  backupBoards: SavedBoard[],
) {
  if (normalizedBoards.length === 0) {
    return backupBoards;
  }

  if (backupBoards.length === 0) {
    return normalizedBoards;
  }

  const normalizedById = new Map(normalizedBoards.map((board) => [board.id, board]));
  const backupById = new Map(backupBoards.map((board) => [board.id, board]));
  const orderedIds = [
    ...backupBoards.map((board) => board.id),
    ...normalizedBoards.map((board) => board.id).filter((id) => !backupById.has(id)),
  ];

  return orderedIds.map((boardId) => {
    const normalizedBoard = normalizedById.get(boardId);
    const backupBoard = backupById.get(boardId);

    if (!normalizedBoard) {
      return backupBoard!;
    }

    if (!backupBoard) {
      return normalizedBoard;
    }

    const normalizedCardCount = countCardsInBoard(normalizedBoard);
    const backupCardCount = countCardsInBoard(backupBoard);
    const normalizedColumnCount = normalizedBoard.columns.length;
    const backupColumnCount = backupBoard.columns.length;

    if (backupCardCount > normalizedCardCount) {
      return backupBoard;
    }

    if (backupCardCount < normalizedCardCount) {
      return normalizedBoard;
    }

    if (backupColumnCount > normalizedColumnCount) {
      return backupBoard;
    }

    if (backupColumnCount < normalizedColumnCount) {
      return normalizedBoard;
    }

    if (backupBoard.updatedAt && (!normalizedBoard.updatedAt || backupBoard.updatedAt > normalizedBoard.updatedAt)) {
      return backupBoard;
    }

    return normalizedBoard;
  });
}

function chooseSessionPreferredBoards(
  remoteBoards: SavedBoard[],
  localBoards: SavedBoard[],
) {
  if (localBoards.length === 0) {
    return remoteBoards;
  }

  if (remoteBoards.length === 0) {
    return localBoards;
  }

  const hasRealRemoteBoards = remoteBoards.some((board) => !isEphemeralStarterBoard(board));
  const sanitizedLocalBoards =
    hasRealRemoteBoards
      ? localBoards.filter((board) => !isEphemeralStarterBoard(board))
      : localBoards;

  if (sanitizedLocalBoards.length === 0) {
    return remoteBoards;
  }

  const remoteById = new Map(remoteBoards.map((board) => [board.id, board]));
  const localById = new Map(sanitizedLocalBoards.map((board) => [board.id, board]));
  const orderedIds = [
    ...sanitizedLocalBoards.map((board) => board.id),
    ...remoteBoards.map((board) => board.id).filter((id) => !localById.has(id)),
  ];

  return orderedIds.map((boardId) => {
    const remoteBoard = remoteById.get(boardId);
    const localBoard = localById.get(boardId);

    if (!remoteBoard) {
      return localBoard!;
    }

    if (!localBoard) {
      return remoteBoard;
    }

    return choosePreferredBoards([remoteBoard], [localBoard])[0] ?? remoteBoard;
  });
}

function getBoardKind(boardTitle: string) {
  const normalizedTitle = boardTitle.toLowerCase();

  if (
    normalizedTitle.includes("waifu") ||
    normalizedTitle.includes("husbando") ||
    normalizedTitle.includes("character")
  ) {
    return "character";
  }

  if (normalizedTitle.includes("movie") || normalizedTitle.includes("film")) {
    return "movie";
  }

  if (normalizedTitle.includes("show") || normalizedTitle.includes("tv")) {
    return "show";
  }

  if (normalizedTitle.includes("anime")) {
    return "anime";
  }

  return "game";
}

type BoardIconKey = "rank" | "character" | "movie" | "show" | "anime" | "game" | "music" | "book";
const BOARD_ICON_OPTIONS: BoardIconKey[] = ["rank", "game", "movie", "show", "anime", "music", "book", "character"];

function getBoardIconCandidates(boardTitle: string): BoardIconKey[] {
  const normalizedTitle = boardTitle.toLowerCase();

  if (normalizedTitle.trim() === "sorta" || normalizedTitle.trim() === "new board") {
    return ["rank", "game", "movie", "show", "anime", "music", "book", "character"];
  }

  if (normalizedTitle.includes("music") || normalizedTitle.includes("album") || normalizedTitle.includes("song")) {
    return ["music", "movie", "show", "anime", "book", "character", "game", "rank"];
  }

  if (normalizedTitle.includes("manga") || normalizedTitle.includes("book") || normalizedTitle.includes("novel")) {
    return ["book", "anime", "movie", "show", "music", "character", "game", "rank"];
  }

  if (normalizedTitle.includes("media")) {
    return ["movie", "show", "anime", "music", "book", "character", "game", "rank"];
  }

  switch (getBoardKind(boardTitle)) {
    case "character":
      return ["character", "movie", "show", "anime", "music", "book", "game", "rank"];
    case "movie":
      return ["movie", "show", "anime", "music", "book", "character", "game", "rank"];
    case "show":
      return ["show", "movie", "anime", "music", "book", "character", "game", "rank"];
    case "anime":
      return ["anime", "show", "movie", "book", "music", "character", "game", "rank"];
    default:
      return ["game", "movie", "show", "anime", "music", "book", "character", "rank"];
  }
}

function resolveBoardIconKey(boardTitle: string, usedIcons?: Set<BoardIconKey>) {
  const candidates = getBoardIconCandidates(boardTitle);
  if (!usedIcons || usedIcons.size === 0) {
    return candidates[0] ?? "game";
  }
  return candidates.find((icon) => !usedIcons.has(icon)) ?? candidates[0] ?? "game";
}

function renderBoardKindIcon(iconKey: BoardIconKey, className?: string) {
  switch (iconKey) {
    case "rank":
      return <Hash className={className} strokeWidth={1.75} />;
    case "character":
      return <Heart className={className} />;
    case "movie":
      return <Clapperboard className={className} />;
    case "show":
      return <Tv className={className} />;
    case "anime":
      return <Sparkles className={className} />;
    case "music":
      return <Music4 className={className} />;
    case "book":
      return <BookOpen className={className} />;
    default:
      return <Gamepad2 className={className} />;
  }
}

function renderBoardIcon(iconKey: BoardIconKey, iconUrl: string | undefined, className?: string) {
  if (iconUrl?.trim()) {
    return <img alt="" className={clsx("object-contain", className)} src={iconUrl} />;
  }

  return renderBoardKindIcon(iconKey, className);
}


function getCardContentScore(card: CardEntry) {
  let score = 0;

  if (card.imageUrl.trim()) {
    score += 3;
  }

  if (card.series.trim()) {
    score += 2;
  }

  if ((card.notes ?? "").trim()) {
    score += 2;
  }

  if (card.mirroredFromEntryId) {
    score -= 2;
  }

  score += Math.min(card.title.trim().length / 50, 1);

  return score;
}

function getSuggestedTitleCleanup(title: string) {
  const trimmed = title.trim();

  if (!trimmed) {
    return null;
  }

  const cleaned = trimmed
    .replace(/^\s*\d+\s*[\.\)\-:]\s*/, "")
    .replace(/\s+([:!?,])/g, "$1")
    .replace(/\s*:\s*/g, ": ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!cleaned || cleaned === trimmed) {
    return null;
  }

  return cleaned;
}

function stripSequelMarkers(title: string) {
  return title
    .replace(/\s+\((?:19|20)\d{2}\)\s*$/i, "")
    .replace(/\s+(?:part|episode|season|vol(?:ume)?)\s+(?:\d+|[ivxlcdm]+)\b/gi, "")
    .replace(/\s+(?:\d+|[ivxlcdm]+)\b\s*$/i, "")
    .trim();
}

function getSuggestedSeriesFromTitle(title: string, existingSeries: string[] = []) {
  const trimmed = title.trim();

  if (!trimmed) {
    return null;
  }

  const beforeColon = stripSequelMarkers(trimmed.split(":")[0]?.trim() ?? "");
  const subtitleBreak = stripSequelMarkers(trimmed.match(/^(.*?)\s+-\s+/)?.[1] ?? "");
  const strippedWhole = stripSequelMarkers(trimmed);
  const candidates = [beforeColon, subtitleBreak, strippedWhole]
    .map((value) => value.trim())
    .filter((value, index, array) => value.length > 1 && array.indexOf(value) === index);

  const normalizedExistingSeries = existingSeries
    .map((series) => ({
      original: series,
      normalized: normalizeTitleForComparison(stripSequelMarkers(series)),
    }))
    .filter((series) => series.normalized.length > 0)
    .sort((left, right) => right.normalized.length - left.normalized.length);

  for (const candidate of candidates) {
    const normalizedCandidate = normalizeTitleForComparison(candidate);
    const firstToken = normalizedCandidate.split(" ")[0] ?? "";
    const matchingSeries = normalizedExistingSeries.find(
      (series) =>
        series.normalized === normalizedCandidate ||
        normalizedCandidate.startsWith(series.normalized) ||
        series.normalized.startsWith(normalizedCandidate) ||
        (firstToken.length > 2 && series.normalized.startsWith(`${firstToken} `)),
    );

    if (matchingSeries) {
      return matchingSeries.original;
    }
  }

  return candidates[0] ?? null;
}

function getBoardVocabulary(boardTitle: string) {
  const normalizedTitle = boardTitle.toLowerCase();

  if (
    normalizedTitle.includes("waifu") ||
    normalizedTitle.includes("husbando") ||
    normalizedTitle.includes("character")
  ) {
    return {
      singular: "Character",
      titleExamples: '"Makima", "2B", "Rin Tohsaka", etc.',
      seriesExamples: '"Chainsaw Man", "NieR", "Fate", etc.',
    };
  }

  if (normalizedTitle.includes("movie") || normalizedTitle.includes("film")) {
    return {
      singular: "Movie",
      titleExamples: '"The Lighthouse", "Blade Runner 2049", etc.',
      seriesExamples: '"Alien", "Scream", "Mad Max", etc.',
    };
  }

  if (normalizedTitle.includes("show") || normalizedTitle.includes("tv")) {
    return {
      singular: "Show",
      titleExamples: '"Severance", "Breaking Bad", etc.',
      seriesExamples: '"Star Trek", "Love Live!", "Monogatari", etc.',
    };
  }

  if (normalizedTitle.includes("anime")) {
    return {
      singular: "Anime",
      titleExamples: '"Frieren", "Mob Psycho 100", etc.',
      seriesExamples: '"Gundam", "Fate", "Monogatari", etc.',
    };
  }

  return {
    singular: "Game",
    titleExamples: '"Tears of the Kingdom", "The Last of Us Part II", etc.',
    seriesExamples: '"The Legend of Zelda", "Shin Megami Tensei", etc.',
  };
}

function getBoardVocabularyWithSettings(boardTitle: string, settings?: Partial<BoardSettings>) {
  const vocabulary = getBoardVocabulary(boardTitle);
  const customLabel = settings?.cardLabel?.trim();

  if (!customLabel) {
    return vocabulary;
  }

  return {
    ...vocabulary,
    singular: customLabel,
  };
}

function getCardLinkedSiblings(cardsByColumn: Record<string, CardEntry[]>, entryId: string | null) {
  if (!entryId) {
    return [];
  }

  const allCards = Object.values(cardsByColumn).flat();
  const currentCard = allCards.find((card) => card.entryId === entryId);

  if (!currentCard) {
    return [];
  }

  return allCards.filter(
    (card) => card.entryId !== currentCard.entryId && card.itemId === currentCard.itemId,
  );
}

function getDefaultBoardSettings(boardTitle: string, boardLayout: BoardLayout = "board"): BoardSettings {
  const boardKind = getBoardKind(boardTitle);

  return {
    ...DEFAULT_BOARD_SETTINGS,
    boardLayout,
    cardLabel: deriveDefaultCardLabel(boardTitle),
    collapseCards: false,
    showTierHighlights: true,
    includeSeriesField: boardKind !== "show",
    includeReleaseYearField: false,
    includeImageField: true,
    includeNotesField: false,
    fieldDefinitions: getDefaultFieldDefinitions(boardTitle),
  };
}

type PersistBoardStateOptions = {
  boards?: SavedBoard[];
  activeBoardId?: string;
  columns?: ColumnDefinition[];
  cardsByColumn?: Record<string, CardEntry[]>;
  debounceMs?: number;
};

const REMOTE_PERSIST_IDLE_DELAY_MS = 15_000;
const REMOTE_PERSIST_MAX_WAIT_MS = 60_000;

function mergePersistOptions(
  current: PersistBoardStateOptions | null,
  incoming?: PersistBoardStateOptions,
) {
  if (!incoming) {
    return null;
  }

  if (!current) {
    return incoming;
  }

  return {
    ...current,
    ...incoming,
    debounceMs: incoming.debounceMs ?? current.debounceMs,
  };
}

function formatLastSavedAt(savedAt: string | null) {
  if (!savedAt) {
    return "Not saved yet";
  }

  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  }).format(new Date(savedAt));
}

function getSaveStatusLabel(saveState: SaveState, localOnly = false) {
  if (saveState === "error" || saveState === "offline") {
    return "Needs attention";
  }

  if (saveState === "saved") {
    return "Synced";
  }

  if (saveState === "saved-local") {
    return localOnly ? "Saved locally" : "Saved locally";
  }

  if (saveState === "saving") {
    return "Syncing";
  }

  return "Pending";
}

function getSaveStatusTitle(
  saveState: SaveState,
  lastSavedAt: string | null,
  saveErrorMessage: string | null,
  localOnly = false,
) {
  if (saveState === "error" || saveState === "offline") {
    return saveErrorMessage ?? "Changes could not be saved.";
  }

  if (saveState === "saved-local") {
    return localOnly
      ? `Saved on this device only. Sign in with Google to sync across devices. Last saved ${formatLastSavedAt(lastSavedAt)}`
      : `Saved on this device. Sync to the server is still pending. Last saved ${formatLastSavedAt(lastSavedAt)}`;
  }

  return localOnly
    ? `Saved on this device only. Sign in with Google to sync across devices. Last saved ${formatLastSavedAt(lastSavedAt)}`
    : `Synced with the server. Last saved ${formatLastSavedAt(lastSavedAt)}`;
}

function SaveStatusIcon({
  saveState,
  isPersisting,
}: {
  saveState: SaveState;
  isPersisting: boolean;
}) {
  if (isPersisting || saveState === "saving") {
    return <LoaderCircle className="h-4 w-4 animate-spin" />;
  }

  if (saveState === "saved") {
    return <CheckCheck className="h-4 w-4" />;
  }

  if (saveState === "saved-local") {
    return <Check className="h-4 w-4" />;
  }

  if (saveState === "pending") {
    return <CircleDashed className="h-4 w-4" />;
  }

  if (saveState === "error" || saveState === "offline") {
    return <AlertCircle className="h-4 w-4" />;
  }

  return <Check className="h-4 w-4" />;
}

function HoverTooltip({
  label,
  isDarkMode,
  scope,
  disabled = false,
  align = "center",
  placement = "top",
  forceVisible = false,
}: {
  label: string;
  isDarkMode: boolean;
  scope?: string;
  disabled?: boolean;
  align?: "center" | "right";
  placement?: "top" | "bottom" | "right";
  forceVisible?: boolean;
}) {
  if (disabled) {
    return null;
  }

  const scopeClass =
    scope === "boards"
      ? "group-hover/boards:opacity-100"
      : scope === "rename"
        ? "group-hover/rename:opacity-100"
        : scope === "column"
          ? "group-hover/column:opacity-100"
          : scope === "column-trigger"
            ? "group-hover/column-trigger:opacity-100"
          : scope === "edit"
            ? "group-hover/edit:opacity-100"
            : scope === "save"
              ? "group-hover/save:opacity-100"
          : "group-hover:opacity-100";

  const alignClass =
    placement === "right"
      ? "translate-x-0"
      : align === "right"
      ? "right-0 left-auto translate-x-0"
      : "left-1/2 -translate-x-1/2";
  const placementClass =
    placement === "right"
      ? "left-[calc(100%+0.5rem)] top-1/2 -translate-y-1/2"
      : placement === "bottom"
      ? "top-[calc(100%+0.5rem)]"
      : "bottom-[calc(100%+0.5rem)]";

  return (
    <span
      className={clsx(
        "pointer-events-none absolute z-[280] whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold shadow-[0_12px_28px_rgba(15,23,42,0.18)] transition",
        "z-[500]",
        alignClass,
        placementClass,
        forceVisible ? "opacity-100" : "opacity-0",
        scopeClass,
        isDarkMode ? "bg-slate-800 text-slate-100" : "bg-slate-950 text-white",
      )}
    >
      {label}
    </span>
  );
}

function SaveStatusButton({
  isDarkMode,
  isPersisting,
  saveState,
  lastSavedAt,
  saveErrorMessage,
  className,
  isMobileViewport = false,
  requiresLogin = false,
  onRequireLogin,
  onSync,
}: {
  isDarkMode: boolean;
  isPersisting: boolean;
  saveState: SaveState;
  lastSavedAt: string | null;
  saveErrorMessage: string | null;
  className?: string;
  isMobileViewport?: boolean;
  requiresLogin?: boolean;
  onRequireLogin?: () => void;
  onSync?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isTooltipOpen, setIsTooltipOpen] = useState(false);
  const tooltipLabel = requiresLogin
    ? getSaveStatusTitle(saveState, lastSavedAt, saveErrorMessage, true)
    : saveState === "error" || saveState === "offline"
      ? getSaveStatusTitle(saveState, lastSavedAt, saveErrorMessage)
      : `${getSaveStatusLabel(saveState)}. Last saved ${formatLastSavedAt(lastSavedAt)}`;
  const actionLabel = requiresLogin
    ? tooltipLabel
    : `${tooltipLabel}. Sync now.`;

  useEffect(() => {
    if (!isMobileViewport || !isTooltipOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsTooltipOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isMobileViewport, isTooltipOpen]);

  return (
    <div ref={rootRef} className={clsx("relative shrink-0", className)}>
      <button
        aria-label={actionLabel}
        className={clsx(
          "group/save inline-flex h-11 w-11 items-center justify-center rounded-2xl transition",
          isDarkMode
            ? "bg-white/10 text-slate-200 hover:bg-white/15"
            : "border border-slate-200 bg-white text-slate-700 hover:border-slate-950 hover:bg-slate-100",
        )}
        onClick={() => {
          if (requiresLogin) {
            setIsTooltipOpen((current) => !current);
            onRequireLogin?.();
            return;
          }
          setIsTooltipOpen(false);
          onSync?.();
        }}
        onBlur={() => {
          if (isMobileViewport) {
            setIsTooltipOpen(false);
          }
        }}
        title={isMobileViewport ? undefined : actionLabel}
        type="button"
      >
        <SaveStatusIcon isPersisting={isPersisting} saveState={saveState} />
        <HoverTooltip
          align="right"
          forceVisible={isMobileViewport && isTooltipOpen}
          isDarkMode={isDarkMode}
          label={actionLabel}
          placement={isMobileViewport ? "bottom" : "top"}
          scope="save"
        />
      </button>
    </div>
  );
}

const DriveArtworkContext = createContext(false);

export function RankboardApp() {
  // Keep the Supabase editor integration dormant while Drive handles account sync.
  const supabase = getSupabaseBrowserClient(false);
  const authEnabled = Boolean(supabase);
  const defaultBoard = createEmptyBoard("Sorta");
  const [boards, setBoards] = useState<SavedBoard[]>([defaultBoard]);
  const [activeBoardId, setActiveBoardId] = useState(defaultBoard.id);
  const [columns, setColumns] = useState<ColumnDefinition[]>(defaultBoard.columns);
  const [cardsByColumn, setCardsByColumn] =
    useState<Record<string, CardEntry[]>>(defaultBoard.cardsByColumn);
  const [draft, setDraft] = useState<CardDraft>(initialDraft);
  const [addCardTarget, setAddCardTarget] = useState<AddCardTarget | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("");
  const [seriesFilter, setSeriesFilter] = useState("");
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editingCardItemId, setEditingCardItemId] = useState<string | null>(null);
  const [editingCardDraft, setEditingCardDraft] =
    useState<CardEditorDraft | null>(null);
  const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
  const [freshColumnEditId, setFreshColumnEditId] = useState<string | null>(null);
  const [editingColumnDraft, setEditingColumnDraft] =
    useState<ColumnEditorDraft | null>(null);
  const [openColumnMenuId, setOpenColumnMenuId] = useState<string | null>(null);
  const [openColumnSortMenuId, setOpenColumnSortMenuId] = useState<string | null>(null);
  const [openColumnFilterMenuId, setOpenColumnFilterMenuId] = useState<string | null>(null);
  const [openColumnMirrorMenuId, setOpenColumnMirrorMenuId] = useState<string | null>(null);
  const [openColumnColumnsMenuId, setOpenColumnColumnsMenuId] = useState<string | null>(null);
  const [openColumnMaintenanceMenuId, setOpenColumnMaintenanceMenuId] = useState<string | null>(null);
  const [columnTierFilters, setColumnTierFilters] = useState<Record<string, TierFilter>>({});
  const [columnUpNextFilters, setColumnUpNextFilters] = useState<Record<string, boolean>>({});
  const [columnSearchTerms, setColumnSearchTerms] = useState<Record<string, string>>({});
  const [isBoardSearchOpen, setIsBoardSearchOpen] = useState(false);
  const [pendingUndoLabel, setPendingUndoLabel] = useState<string | null>(null);
  const [hasLoadedPersistedState, setHasLoadedPersistedState] = useState(false);
  const [hasLoadedRemoteState, setHasLoadedRemoteState] = useState(false);
  const [draggingColumnId, setDraggingColumnId] = useState<string | null>(null);
  const [mobileFocusedColumnId, setMobileFocusedColumnId] = useState<string | null>(null);
  const [isCardDragging, setIsCardDragging] = useState(false);
  const [isDesktopAddCardCooldownActive, setIsDesktopAddCardCooldownActive] = useState(false);
  const [activeDragEntryId, setActiveDragEntryId] = useState<string | null>(null);
  const [activeBoardInsertTarget, setActiveBoardInsertTarget] = useState<{
    columnId: string;
    insertIndex: number;
  } | null>(null);
  const [activeTierListInsertTarget, setActiveTierListInsertTarget] = useState<{
    columnId: string;
    insertIndex: number;
  } | null>(null);
  const [customBoardDrag, setCustomBoardDrag] = useState<{
    entryId: string;
    sourceColumnId: string;
    sourceIndex: number;
    pointerOffsetX: number;
    pointerOffsetY: number;
    width: number;
  } | null>(null);
  const [dragPointerKind, setDragPointerKind] = useState<"mouse" | "touch" | null>(null);
  const [isDragGapSuppressed, setIsDragGapSuppressed] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(authEnabled);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [mobileLaneIndex, setMobileLaneIndex] = useState(0);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false);
  const [isMobileActionsOpen, setIsMobileActionsOpen] = useState(false);
  const [isBoardsMenuOpen, setIsBoardsMenuOpen] = useState(false);
  const [isMobileBoardRenameArmed, setIsMobileBoardRenameArmed] = useState(false);
  const [isHeaderSeriesMenuOpen, setIsHeaderSeriesMenuOpen] = useState(false);
  const [isMobileSearchMenuOpen, setIsMobileSearchMenuOpen] = useState(false);
  const [mobileFilterTrayMode, setMobileFilterTrayMode] = useState<"search" | "series" | null>(null);
  const [isCustomizationMenuOpen, setIsCustomizationMenuOpen] = useState(false);
  const [isMaintenanceMenuOpen, setIsMaintenanceMenuOpen] = useState(false);
  const [isTransferMenuOpen, setIsTransferMenuOpen] = useState(false);
  const [isMobileQuickAddPanelOpen, setIsMobileQuickAddPanelOpen] = useState(false);
  const [isMobileQuickSharePanelOpen, setIsMobileQuickSharePanelOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [shareDraft, setShareDraft] = useState<ShareDraft>({
    view: "board",
    columnIds: [],
  });
  const [copiedShareUrl, setCopiedShareUrl] = useState<string | null>(null);
  const [isWelcomeModalOpen, setIsWelcomeModalOpen] = useState(false);
  const [isSaveLoginModalOpen, setIsSaveLoginModalOpen] = useState(false);
  const [isCreateBoardModalOpen, setIsCreateBoardModalOpen] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardSettings, setNewBoardSettings] = useState<BoardSettings>(
    getDefaultBoardSettings("New Board"),
  );
  useEffect(() => {
    if (!searchTerm.trim()) {
      setDebouncedSearchTerm("");
      return;
    }

    const timeout = window.setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
    }, 250);

    return () => window.clearTimeout(timeout);
  }, [searchTerm]);
  const [starterBoardDisplayTitle, setStarterBoardDisplayTitle] = useState(defaultBoard.title);
  const [starterBoardTitlePhase, setStarterBoardTitlePhase] = useState<"idle" | "exit" | "enter">("idle");
  const [isBoardIconModalOpen, setIsBoardIconModalOpen] = useState(false);
  const [isEditingBoardTitle, setIsEditingBoardTitle] = useState(false);
  const [boardTitleDraft, setBoardTitleDraft] = useState("");
  const [history, setHistory] = useState<BoardHistoryEntry[]>([]);
  const [isBoardHistoryOpen, setIsBoardHistoryOpen] = useState(false);
  const [boardChangeHistory, setBoardChangeHistory] = useState<BoardChangeRecord[]>([]);
  const [isBoardChangeHistoryLoading, setIsBoardChangeHistoryLoading] = useState(false);
  const [boardChangeHistoryError, setBoardChangeHistoryError] = useState<string | null>(null);
  const [pendingBoardHistoryAction, setPendingBoardHistoryAction] = useState<{
    mode: "undo" | "restore";
    change: BoardChangeRecord;
  } | null>(null);
  const [mobileUndoNotice, setMobileUndoNotice] = useState<string | null>(null);
  const [draftDuplicateAction, setDraftDuplicateAction] =
    useState<PendingDuplicateAction | null>(null);
  const [editingDuplicateAction, setEditingDuplicateAction] =
    useState<PendingDuplicateAction | null>(null);
  const [duplicateCleanupSuggestions, setDuplicateCleanupSuggestions] = useState<DuplicateCleanupSuggestion[]>([]);
  const [isDuplicateCleanupModalOpen, setIsDuplicateCleanupModalOpen] = useState(false);
  const [titleTidySuggestions, setTitleTidySuggestions] = useState<TitleTidySuggestion[]>([]);
  const [isTitleTidyModalOpen, setIsTitleTidyModalOpen] = useState(false);
  const [seriesScrapeSuggestions, setSeriesScrapeSuggestions] = useState<SeriesScrapeSuggestion[]>([]);
  const [isSeriesScrapeModalOpen, setIsSeriesScrapeModalOpen] = useState(false);
  const [isSeriesScrapeLoading, setIsSeriesScrapeLoading] = useState(false);
  const [seriesScrapeScopeColumnId, setSeriesScrapeScopeColumnId] = useState<string | undefined>(undefined);
  const [thumbnailScrapeSuggestions, setThumbnailScrapeSuggestions] = useState<ThumbnailScrapeSuggestion[]>([]);
  const [isThumbnailScrapeModalOpen, setIsThumbnailScrapeModalOpen] = useState(false);
  const [isThumbnailScrapeLoading, setIsThumbnailScrapeLoading] = useState(false);
  const [thumbnailScrapeScopeColumnId, setThumbnailScrapeScopeColumnId] = useState<string | undefined>(undefined);
  const [artworkPicker, setArtworkPicker] = useState<ArtworkPickerState | null>(null);
  const [pendingMirrorDelete, setPendingMirrorDelete] = useState<PendingMirrorDelete | null>(null);
  const [pendingMirrorUnlink, setPendingMirrorUnlink] = useState<{
    entryId: string;
    title: string;
    siblingColumnTitle: string | null;
  } | null>(null);
  const [pendingMirrorLinkSuggestions, setPendingMirrorLinkSuggestions] = useState<PendingMirrorLinkSuggestion[] | null>(null);
  const [pendingCardDelete, setPendingCardDelete] = useState<{
    columnId: string;
    entryId: string;
    title: string;
  } | null>(null);
  const [pendingColumnDelete, setPendingColumnDelete] = useState<PendingColumnDelete | null>(null);
  const [pendingSharedColumnInclude, setPendingSharedColumnInclude] = useState<PendingSharedColumnInclude | null>(null);
  const [isResetTierListConfirmOpen, setIsResetTierListConfirmOpen] = useState(false);
  const [tierRowOptionsState, setTierRowOptionsState] = useState<TierRowOptionsState | null>(null);
  const [pairwiseQuizState, setPairwiseQuizState] = useState<PairwiseQuizState | null>(null);
  const [keepQuizDueling, setKeepQuizDueling] = useState(false);
  const [pairwiseQuizReview, setPairwiseQuizReview] = useState<PairwiseQuizReview | null>(null);
  const [pendingPairwiseQuizResume, setPendingPairwiseQuizResume] = useState<PendingPairwiseQuizResume | null>(null);
  const [pairwiseQuizSavedNotice, setPairwiseQuizSavedNotice] = useState<string | null>(null);
  const [isSavingPairwiseQuiz, setIsSavingPairwiseQuiz] = useState(false);
  const [pendingBoardDelete, setPendingBoardDelete] = useState<SavedBoard | null>(null);
  const [moveAllCardsState, setMoveAllCardsState] = useState<MoveAllCardsState | null>(null);
  const [moveCardState, setMoveCardState] = useState<MoveCardState | null>(null);
  const [tierRowAddState, setTierRowAddState] = useState<TierRowAddState | null>(null);
  const [tierRowInsertState, setTierRowInsertState] = useState<TierRowAddState | null>(null);
  const [tierListConversionState, setTierListConversionState] = useState<TierListConversionState | null>(null);
  const [tierListSeedPromptState, setTierListSeedPromptState] = useState<TierListSeedPromptState | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isPersisting, setIsPersisting] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const mobileQuickAddLandscapeArtworkRef = useRef<HTMLInputElement>(null);
  const mobileQuickAddPortraitArtworkRef = useRef<HTMLInputElement>(null);
  const [artworkPasteError, setArtworkPasteError] = useState<{
    target: "draft" | "edit";
    message: string;
  } | null>(null);
  const [isUploadingArtwork, setIsUploadingArtwork] = useState(false);
  const [persistRequestId, setPersistRequestId] = useState(0);
  const [isAddFieldSettingsOpen, setIsAddFieldSettingsOpen] = useState(false);
  const [isEditFieldSettingsOpen, setIsEditFieldSettingsOpen] = useState(false);
  const [isBoardFieldSettingsModalOpen, setIsBoardFieldSettingsModalOpen] = useState(false);
  const [revealedMobileAddColumnIndex, setRevealedMobileAddColumnIndex] = useState<number | null>(null);
  const [revealedMobileAddCardTarget, setRevealedMobileAddCardTarget] = useState<MobileAddCardTarget | null>(null);
  const [revealedMobileAddTierRowIndex, setRevealedMobileAddTierRowIndex] = useState<number | null>(null);
  const [mobileQuickAddArtworkMenuField, setMobileQuickAddArtworkMenuField] = useState<ArtworkFieldKind | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const boardIconUploadInputRef = useRef<HTMLInputElement | null>(null);
  const addArtworkInputRef = useRef<HTMLInputElement | null>(null);
  const editArtworkInputRef = useRef<HTMLInputElement | null>(null);
  const artworkUploadFieldRef = useRef<{ target: "draft" | "edit"; field: ArtworkFieldKind } | null>(null);
  const mobileActionsCloseLockUntilRef = useRef(0);
  const mobileActionsHeightUnlockTimeoutRef = useRef<number | null>(null);
  const isMobileActionsOpenRef = useRef(false);
  const mobileQuickAddTitleInputRef = useRef<HTMLInputElement | null>(null);
  const boardLaneRef = useRef<HTMLDivElement | null>(null);
  const pendingBoardDragRef = useRef<{
    entryId: string;
    columnId: string;
    sourceIndex: number;
    pointerId: number;
    pointerType: "mouse" | "touch" | "pen";
    startX: number;
    startY: number;
    latestX: number;
    latestY: number;
    rect: DOMRect;
    longPressTimeout: number | null;
    activated: boolean;
  } | null>(null);
  const suppressBoardCardClickUntilRef = useRef(0);
  const dragGapSuppressTimeoutRef = useRef<number | null>(null);
  const desktopAddCardCooldownTimeoutRef = useRef<number | null>(null);
  const dragPointerCoordsRef = useRef<{ x: number; y: number } | null>(null);
  const lastBoardInsertTargetRef = useRef<{ columnId: string; insertIndex: number } | null>(null);
  const dragAutoScrollFrameRef = useRef<number | null>(null);
  const boardInsertRefreshFrameRef = useRef<number | null>(null);
  const customBoardDragOverlayRef = useRef<HTMLDivElement | null>(null);
  const pendingBoardDropViewportRestoreRef = useRef<{
    columnId: string;
    entryId: string;
    gapTop: number;
  } | null>(null);
  const columnMenuBoundaryRef = useRef<HTMLDivElement | null>(null);
  const previousSnapshotRef = useRef<BoardSnapshot | null>(null);
  const skipNextHistoryRef = useRef(true);
  const pendingHistoryLabelRef = useRef<string | null>(null);
  const mobileUndoNoticeTimeoutRef = useRef<number | null>(null);
  const hasDismissedWelcomeRef = useRef(false);
  const hasHandledNewBoardQueryRef = useRef(false);
  const hasHandledSharedCopyQueryRef = useRef(false);
  const latestColumnsRef = useRef(columns);
  const latestCardsByColumnRef = useRef(cardsByColumn);
  const latestBoardsRef = useRef(boards);
  const boardTitleHeaderRef = useRef<HTMLDivElement | null>(null);
  const latestActiveBoardIdRef = useRef(activeBoardId);
  const pendingPersistOptionsRef = useRef<PersistBoardStateOptions | null>(null);
  const pendingPersistDelayRef = useRef<number>(REMOTE_PERSIST_IDLE_DELAY_MS);
  const pendingPersistStartedAtRef = useRef<number | null>(null);
  const pendingPersistGenerationRef = useRef(0);
  const isRemotePersistInFlightRef = useRef(false);
  const hasQueuedPersistAfterCurrentRef = useRef(false);
  const recentBackupSnapshotsRef = useRef<BoardBackupSnapshot[]>([]);
  const isSigningOutRef = useRef(false);
  const hasAutoOpenedBoardSetupRef = useRef(false);
  const artworkLocalizationSignatureByBoardRef = useRef<Record<string, string>>({});

  const effectiveSearchTerm = debouncedSearchTerm.trim();
  const filtering = effectiveSearchTerm.length > 0 || seriesFilter.length > 0;
  const hasActiveSearchInput = searchTerm.trim().length > 0 || effectiveSearchTerm.length > 0;
  // The filter tray is series-only now: board search lives in the
  // header (see the expanding search field), and letting an active
  // search also summon this tray duplicated the search box.
  const activeMobileFilterTrayMode =
    mobileFilterTrayMode === "series" && seriesFilter.length > 0
      ? "series"
      : seriesFilter.length > 0
        ? "series"
        : null;
  const mobileBoardLaneInset = "0.5rem";
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 4,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 120,
        tolerance: 10,
      },
    }),
  );

  const allSeries = Array.from(
    new Set(
      Object.values(cardsByColumn)
        .flat()
        .map((card) => card.series)
        .filter(Boolean),
    ),
  ).sort(compareTitlesForDisplay);
  const activeBoard =
    boards.find((board) => board.id === activeBoardId) ?? normalizeSavedBoard(defaultBoard);
  const activeBoardTitle =
    activeBoard.title ?? "Sorta";
  const displayActiveBoardTitle =
    activeBoardTitle === "Sorta" && isStarterBoard(columns, cardsByColumn)
      ? starterBoardDisplayTitle
      : activeBoardTitle;
  const activeBoardSettings = activeBoard.settings ?? DEFAULT_BOARD_SETTINGS;
  const activeBoardLayout =
    activeBoardSettings.boardLayout === "tier-list" ? "tier-list" : "board";
  const tierListExcludedColumnIds = activeBoardSettings.tierListExcludedColumnIds ?? [];
  const tierListAutoSeedExcludedColumnIds = activeBoardSettings.tierListAutoSeedExcludedColumnIds ?? [];
  const tierListCardAspectRatio = normalizeTierListCardAspectRatio(activeBoardSettings.tierListCardAspectRatio);
  const tierListRowOverflow = normalizeTierListRowOverflow(activeBoardSettings.tierListRowOverflow);
  const normalizedTierListView = normalizeTierListViewState(
    activeBoardSettings.tierListView,
    columns,
    cardsByColumn,
    tierListExcludedColumnIds,
  );
  const tierListCardsByEntryId = getTierListEligibleCards(columns, cardsByColumn, tierListExcludedColumnIds).eligibleCardsByEntryId;
  const tierListRows = normalizedTierListView.rows.map((row) => ({
    row,
    cards: (normalizedTierListView.entryIdsByRow[row.id] ?? [])
      .map((entryId) => tierListCardsByEntryId.get(entryId))
      .filter((card): card is CardEntry => Boolean(card)),
  }));
  const tierListPoolRowId = getTierListPoolRowId(normalizedTierListView.rows);
  const tierListPoolCards =
    tierListRows.find((item) => item.row.id === tierListPoolRowId)?.cards ?? [];
  const shareOptions =
    shareDraft.view === "tier-list"
      ? normalizedTierListView.rows
      : columns;
  const shareOptionLabel = shareDraft.view === "tier-list" ? "Rows" : "Columns";
  const defaultAddCardColumnId =
    columns.find((column) => !column.mirrorsEntireBoard)?.id ??
    columns[0]?.id ??
    "";
  const addCardSelectorOptions =
    activeBoardLayout === "tier-list"
      ? normalizedTierListView.rows.map((row) => ({ id: row.id, title: row.title }))
      : columns.filter((column) => !column.mirrorsEntireBoard);
  const boardVocabulary = getBoardVocabularyWithSettings(activeBoardTitle, activeBoardSettings);
  const activeBoardKind = getBoardKind(activeBoardTitle);
  const activeMobileActionsSubmenu =
    isMobileQuickAddPanelOpen
      ? "add"
      : isMobileQuickSharePanelOpen
        ? "share"
        : isMobileSearchMenuOpen
      ? "search"
      : isCustomizationMenuOpen
        ? "customization"
        : isMaintenanceMenuOpen
          ? "maintenance"
          : isTransferMenuOpen
            ? "settings"
            : null;
  const mobileActionStackStep = 54;
  const activeMobileActionTravelOffset =
    activeMobileActionsSubmenu === "add"
      ? `${mobileActionStackStep * 4}px`
      : activeMobileActionsSubmenu === "customization"
        ? `${mobileActionStackStep * 3}px`
        : activeMobileActionsSubmenu === "maintenance"
          ? `${mobileActionStackStep * 2}px`
          : activeMobileActionsSubmenu === "search"
            ? `${mobileActionStackStep}px`
            : "0px";
  const mobileActionPillWidth = "12.625rem";
  const mobileActionPillClassName = clsx(
    "inline-flex h-12 items-center justify-center rounded-full border px-4 text-center text-sm font-semibold shadow-[0_18px_34px_rgba(15,23,42,0.18)] transition relative motion-safe:animate-[mobile-action-item-rise_220ms_cubic-bezier(0.22,1,0.36,1)_both]",
    isDarkMode
      ? "border-white/10 bg-slate-900/96 text-slate-100"
      : "border-white/80 bg-white/96 text-slate-900",
  );
  const mobileActionPopoverClassName = clsx(
    "absolute bottom-[calc(100%+0.8rem)] left-1/2 z-[110] w-[min(calc(100vw-2.2rem),340px)] overflow-hidden rounded-(--sorta-radius-28) border shadow-[0_24px_60px_rgba(19,27,68,0.24)] [translate:-50%_0] backdrop-blur",
    "motion-safe:animate-[mobile-action-panel-rise_240ms_cubic-bezier(0.22,1,0.36,1)]",
    isDarkMode
      ? "border-white/10 bg-slate-900/95 text-slate-100"
      : "border-white/80 bg-white/95 text-slate-900",
  );
  const hasBlockingMenuOpen =
    isBoardsMenuOpen ||
    isActionsMenuOpen ||
    isMobileActionsOpen ||
    isCustomizationMenuOpen ||
    isMaintenanceMenuOpen ||
    isTransferMenuOpen ||
    openColumnMenuId !== null ||
    openColumnSortMenuId !== null ||
    openColumnFilterMenuId !== null ||
    openColumnMirrorMenuId !== null ||
    openColumnColumnsMenuId !== null ||
    openColumnMaintenanceMenuId !== null;
  const moveCardPreview = getMoveCardPreview(moveCardState);
  const quizCards = pairwiseQuizState
    ? cardsByColumn[pairwiseQuizState.columnId] ?? []
    : [];
  const quizProgress = getQuizProgress(quizCards, pairwiseQuizState?.ratings ?? {});
  const hasOpenModal =
    (Boolean(addCardTarget) && !isMobileQuickAddPanelOpen) ||
    Boolean(editingCardId && editingCardDraft) ||
    isImportModalOpen ||
    isShareModalOpen ||
    isWelcomeModalOpen ||
    isSaveLoginModalOpen ||
    isCreateBoardModalOpen ||
    isBoardIconModalOpen ||
    isBoardHistoryOpen ||
    Boolean(pendingBoardHistoryAction) ||
    isDuplicateCleanupModalOpen ||
    isTitleTidyModalOpen ||
    isSeriesScrapeModalOpen ||
    isThumbnailScrapeModalOpen ||
    Boolean(artworkPicker) ||
    Boolean(pendingMirrorDelete) ||
    Boolean(pendingMirrorUnlink) ||
    Boolean(pendingMirrorLinkSuggestions) ||
    Boolean(pendingCardDelete) ||
    Boolean(pendingColumnDelete) ||
    Boolean(pendingSharedColumnInclude) ||
    isResetTierListConfirmOpen ||
    Boolean(pairwiseQuizState) ||
    Boolean(pairwiseQuizReview) ||
    Boolean(pendingPairwiseQuizResume) ||
    Boolean(pendingBoardDelete) ||
    Boolean(moveAllCardsState) ||
    Boolean(moveCardState) ||
    Boolean(tierRowAddState) ||
    Boolean(tierRowInsertState) ||
    Boolean(tierListConversionState) ||
    Boolean(tierListSeedPromptState) ||
    isBoardFieldSettingsModalOpen;
  const activeBoardFieldDefinitions = normalizeFieldDefinitions(
    activeBoardSettings.fieldDefinitions,
    activeBoardTitle,
    activeBoardSettings,
  );
  const seriesFieldDefinition = activeBoardFieldDefinitions.find((field) => field.builtInKey === "series");
  const releaseYearFieldDefinition = activeBoardFieldDefinitions.find((field) => field.builtInKey === "releaseYear");
  const imageFieldDefinition = activeBoardFieldDefinitions.find((field) => field.builtInKey === "imageUrl");
  const notesFieldDefinition = activeBoardFieldDefinitions.find((field) => field.builtInKey === "notes");
  const shouldShowSeriesField = Boolean(seriesFieldDefinition?.visible) && activeBoardKind !== "show";
  const shouldShowReleaseYearField = Boolean(releaseYearFieldDefinition?.visible);
  const shouldShowImageField = Boolean(imageFieldDefinition?.visible);
  const shouldShowArtworkOnCards =
    Boolean(imageFieldDefinition?.visible) && (imageFieldDefinition?.showOnCardFront ?? true);
  const shouldShowNotesField = Boolean(notesFieldDefinition?.visible);
  const visibleCustomFieldDefinitions = activeBoardFieldDefinitions.filter(
    (field) => field.visible && !field.builtInKey,
  );
  const seriesFieldLabel = seriesFieldDefinition?.label ?? "Series";
  const releaseYearFieldLabel = releaseYearFieldDefinition?.label ?? "Release Year";
  const notesFieldLabel = notesFieldDefinition?.label ?? "Notes";
  const boardIconKeysById = new Map<string, BoardIconKey>();
  const usedBoardIcons = new Set<BoardIconKey>();
  const activeDragColumnId =
    activeBoardLayout === "tier-list" && activeDragEntryId
      ? findTierListRowIdForEntry(activeDragEntryId, normalizedTierListView)
      : activeDragEntryId
        ? findColumnIdForEntry(activeDragEntryId)
        : null;
  const activeDragCard = activeDragEntryId
    ? tierListCardsByEntryId.get(activeDragEntryId) ??
      (findColumnIdForEntry(activeDragEntryId)
        ? (cardsByColumn[findColumnIdForEntry(activeDragEntryId)!] ?? []).find(
            (card) => card.entryId === activeDragEntryId,
          ) ?? null
        : null)
    : null;
  const activeDragBoardColumn =
    activeBoardLayout === "board" && activeDragColumnId
      ? columns.find((column) => column.id === activeDragColumnId) ?? null
      : null;
  const activeDragRankBadge =
    activeDragCard && activeDragBoardColumn && isRankedColumn(activeDragBoardColumn)
      ? {
          value: Math.max(
            1,
            (cardsByColumn[activeDragColumnId!] ?? []).findIndex((card) => card.entryId === activeDragCard.entryId) + 1,
          ),
        }
      : null;

  for (const board of boards) {
    const configuredIconKey = board.settings?.boardIconKey as BoardIconKey | undefined;
    const iconKey = configuredIconKey || resolveBoardIconKey(board.title, usedBoardIcons);
    boardIconKeysById.set(board.id, iconKey);
    usedBoardIcons.add(iconKey);
  }

  const resetToSignedOutBoard = useCallback(async () => {
    const localSnapshot = await readLocalBoardsSnapshot();
    const signedOutBoards = localSnapshot?.boards ?? [createEmptyBoard("Sorta")];
    const signedOutActiveBoardId =
      localSnapshot?.activeBoardId && signedOutBoards.some((board) => board.id === localSnapshot.activeBoardId)
        ? localSnapshot.activeBoardId
        : signedOutBoards[0]?.id ?? "";
    const signedOutBoard =
      signedOutBoards.find((board) => board.id === signedOutActiveBoardId) ?? signedOutBoards[0];

    if (!signedOutBoard) {
      return;
    }

    skipNextHistoryRef.current = true;
    previousSnapshotRef.current = {
      columns: signedOutBoard.columns,
      cardsByColumn: signedOutBoard.cardsByColumn,
    };
    latestBoardsRef.current = signedOutBoards;
    latestActiveBoardIdRef.current = signedOutActiveBoardId;
    latestColumnsRef.current = signedOutBoard.columns;
    latestCardsByColumnRef.current = signedOutBoard.cardsByColumn;

    setBoards(signedOutBoards);
    setActiveBoardId(signedOutActiveBoardId);
    setColumns(signedOutBoard.columns);
    setCardsByColumn(signedOutBoard.cardsByColumn);
    setHistory([]);
    setSearchTerm("");
    setSeriesFilter("");
    setIsEditingBoardTitle(false);
    setBoardTitleDraft("");
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsBoardsMenuOpen(false);
    resetMobileActionPanels();
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnColumnsMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
    setEditingCardId(null);
    setEditingCardItemId(null);
    setEditingCardDraft(null);
    setEditingColumnId(null);
    setEditingColumnDraft(null);
    setAddCardTarget(null);
    setDraft(initialDraft);
    setHasLoadedRemoteState(false);
    setLastSavedAt(null);
    setSaveState("idle");
    setSaveErrorMessage(null);
  }, []);

  const writeLocalBackupSnapshot = useCallback((snapshot: BoardBackupSnapshot) => {
    try {
      const storedValue = window.localStorage.getItem(LOCAL_BACKUP_STORAGE_KEY);
      const existingSnapshots = storedValue ? JSON.parse(storedValue) as BoardBackupSnapshot[] : [];
      const serializedSnapshot = JSON.stringify({
        activeBoardId: snapshot.activeBoardId,
        boards: snapshot.boards,
      });
      const nextSnapshots = trimBackupSnapshots([
        snapshot,
        ...existingSnapshots.filter(
          (existing) =>
            JSON.stringify({
              activeBoardId: existing.activeBoardId,
              boards: existing.boards,
            }) !== serializedSnapshot,
        ),
      ]);
      window.localStorage.setItem(LOCAL_BACKUP_STORAGE_KEY, JSON.stringify(nextSnapshots));
      recentBackupSnapshotsRef.current = nextSnapshots;
    } catch {
      // Ignore backup storage failures and keep the primary save path moving.
    }
  }, []);

  const buildPersistedColumnsPayload = useCallback((nextBoards: SavedBoard[], nextActiveBoardId: string) => {
    const snapshot = buildBackupSnapshot(nextBoards, nextActiveBoardId);
    const serializedSnapshot = JSON.stringify({
      activeBoardId: snapshot.activeBoardId,
      boards: snapshot.boards,
    });
    const nextRecentSnapshots = trimBackupSnapshots([
      snapshot,
      ...recentBackupSnapshotsRef.current.filter(
        (existing) =>
          JSON.stringify({
            activeBoardId: existing.activeBoardId,
            boards: existing.boards,
          }) !== serializedSnapshot,
      ),
    ]);

    recentBackupSnapshotsRef.current = nextRecentSnapshots;

    return {
      payload: {
        version: 3,
        activeBoardId: nextActiveBoardId,
        boards: nextBoards,
        recentSnapshots: nextRecentSnapshots,
      },
      snapshot,
    };
  }, []);

  const buildEffectiveBoardsSnapshot = useCallback((options?: PersistBoardStateOptions) => {
    return mergeBoardsWithActiveSnapshot(
      options?.boards ?? latestBoardsRef.current,
      options?.activeBoardId ?? latestActiveBoardIdRef.current,
      options?.columns ?? latestColumnsRef.current,
      options?.cardsByColumn ?? latestCardsByColumnRef.current,
      { touchUpdatedAt: true },
    );
  }, []);

  const importDriveBoards = useCallback((remoteBoards: SavedBoard[], preserveActiveEdits: boolean) => {
    const activeId = latestActiveBoardIdRef.current;
    const storedBoards = latestBoardsRef.current;
    const activeBoard = storedBoards.find((board) => board.id === activeId);
    const hasActiveEdits = preserveActiveEdits && activeBoard && (
      JSON.stringify(activeBoard.columns) !== JSON.stringify(latestColumnsRef.current) ||
      JSON.stringify(activeBoard.cardsByColumn) !== JSON.stringify(latestCardsByColumnRef.current)
    );
    const localBoards = hasActiveEdits ? buildEffectiveBoardsSnapshot() : storedBoards;
    const localById = new Map(localBoards.map((board) => [board.id, board]));
    const remoteIds = new Set<string>();
    const imports = new Map<string, SavedBoard>();
    for (const board of remoteBoards) {
      if (isEphemeralStarterBoard(board)) continue;
      remoteIds.add(board.id);
      const local = localById.get(board.id);
      if (!local || Date.parse(board.updatedAt) > Date.parse(local.updatedAt)) {
        imports.set(board.id, normalizeSavedBoard({ ...board, importedFromDrive: true }));
      }
    }

    const starter = localById.get(activeId);
    const replaceStarter = imports.size > 0 && starter && !remoteIds.has(activeId)
      && isDisposableDriveStarter({
        ...starter,
        columns: latestColumnsRef.current,
        cardsByColumn: latestCardsByColumnRef.current,
      });
    const merged = localBoards
      .filter((board) => !replaceStarter || board.id !== activeId)
      .map((board) => imports.get(board.id) ?? (
        remoteIds.has(board.id) && !board.importedFromDrive
          ? { ...board, importedFromDrive: true }
          : board
      ));
    for (const [id, board] of imports) {
      if (!localById.has(id)) merged.push(board);
    }
    if (!imports.size && merged.every((board, index) => board === storedBoards[index])) return storedBoards;
    latestBoardsRef.current = merged;
    setBoards(merged);

    const selectionTime = (board: SavedBoard) => {
      const selectedAt = Date.parse(board.defaultSelectedAt ?? "");
      return Number.isFinite(selectedAt) ? selectedAt : -Infinity;
    };
    const active = replaceStarter
      ? [...imports.values()].sort((left, right) =>
          (selectionTime(right) - selectionTime(left)) ||
          (Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
        )[0]
      : imports.get(activeId);
    if (active) {
      skipNextHistoryRef.current = true;
      if (replaceStarter) {
        latestActiveBoardIdRef.current = active.id;
        setActiveBoardId(active.id);
        setIsCreateBoardModalOpen(false);
      }
      latestColumnsRef.current = active.columns;
      latestCardsByColumnRef.current = active.cardsByColumn;
      setColumns(active.columns);
      setCardsByColumn(active.cardsByColumn);
      setHistory([]);
    }
    return merged;
  }, [buildEffectiveBoardsSnapshot]);

  const drive = useDriveSync(boards, hasLoadedPersistedState, importDriveBoards, isDisposableDriveStarter);
  const displayedSaveState = drive.error ? "error" : drive.syncing ? "saving" :
    drive.signedIn && drive.lastSyncAt ? "saved" : saveState;

  const queuePersistBoardState = useCallback((options?: PersistBoardStateOptions) => {
    pendingPersistOptionsRef.current = options ?? null;
    const now = Date.now();
    const pendingStartedAt = pendingPersistStartedAtRef.current ?? now;
    pendingPersistStartedAtRef.current = pendingStartedAt;
    const remainingMaxWait = Math.max(
      0,
      REMOTE_PERSIST_MAX_WAIT_MS - (now - pendingStartedAt),
    );
    pendingPersistDelayRef.current = Math.min(
      options?.debounceMs ?? REMOTE_PERSIST_IDLE_DELAY_MS,
      remainingMaxWait,
    );
    pendingPersistGenerationRef.current += 1;
    setSaveState("pending");
    setPersistRequestId((current) => current + 1);
  }, []);

  const persistBoardState = useCallback(async (options?: PersistBoardStateOptions) => {
    if (!supabase || !currentUser) {
      return;
    }

    if (isRemotePersistInFlightRef.current) {
      pendingPersistOptionsRef.current = mergePersistOptions(
        pendingPersistOptionsRef.current,
        options,
      );
      pendingPersistDelayRef.current = 0;
      hasQueuedPersistAfterCurrentRef.current = true;
      setSaveState("pending");
      return;
    }

    pendingPersistStartedAtRef.current = null;

    const nextBoards = buildEffectiveBoardsSnapshot(options);
    const nextActiveBoardId = options?.activeBoardId ?? latestActiveBoardIdRef.current;
    const nextCardsByColumn = options?.cardsByColumn ?? latestCardsByColumnRef.current;
    const { payload, snapshot } = buildPersistedColumnsPayload(nextBoards, nextActiveBoardId);

    isRemotePersistInFlightRef.current = true;
    setIsPersisting(true);
    setSaveState("saving");
    setSaveErrorMessage(null);

    try {
      const { error } = await supabase.from("board_states").upsert({
        owner_id: currentUser.id,
        columns: payload,
        cards_by_column: nextCardsByColumn,
        updated_at: new Date().toISOString(),
      });

      let normalizedError: unknown = null;
      let backupError: unknown = null;
      const backupSaved = !error;

      if (error) {
        backupError = error;
      }

      let normalizedSaved = false;

      try {
        await ensureNormalizedProfile(supabase, currentUser);
        await syncNormalizedBoards(supabase, currentUser, nextBoards);
        normalizedSaved = true;
        try {
          await saveBoardSnapshots(supabase, currentUser, nextBoards);
        } catch (snapshotError) {
          console.error("Board snapshot save failed.", snapshotError);
        }
      } catch (persistError) {
        normalizedError = persistError;
        console.error("Normalized board sync failed.", persistError);
      }

      if (!normalizedSaved && !backupSaved) {
        throw backupError ?? normalizedError ?? new Error("Changes could not be saved.");
      }

      setLastSavedAt(new Date().toISOString());
      setSaveState("saved");
      setSaveErrorMessage(null);
      writeLocalBackupSnapshot(snapshot);
    } catch (error) {
      console.error(error);
      setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "error");
      setSaveErrorMessage(error instanceof Error ? error.message : "Changes could not be saved.");
    } finally {
      setIsPersisting(false);
      isRemotePersistInFlightRef.current = false;

      if (hasQueuedPersistAfterCurrentRef.current) {
        hasQueuedPersistAfterCurrentRef.current = false;
        setPersistRequestId((current) => current + 1);
      }
    }
  }, [buildEffectiveBoardsSnapshot, buildPersistedColumnsPayload, currentUser, supabase, writeLocalBackupSnapshot]);

  const requestImmediateServerSync = useCallback(() => {
    if (authEnabled && !currentUser) {
      setIsSaveLoginModalOpen(true);
      return;
    }

    if (!supabase || !currentUser) {
      return;
    }

    const pendingOptions = pendingPersistOptionsRef.current ?? undefined;
    pendingPersistOptionsRef.current = null;
    pendingPersistDelayRef.current = 0;
    pendingPersistStartedAtRef.current = null;
    pendingPersistGenerationRef.current += 1;
    void persistBoardState(pendingOptions);
  }, [authEnabled, currentUser, persistBoardState, supabase]);

  function findDuplicateCard(
    title: string,
    preferredColumnId?: string,
    excludeItemId?: string,
  ) {
    const normalizedTitle = normalizeTitleForComparison(title);

    if (!normalizedTitle) {
      return null;
    }

    const searchableColumns = [
      ...columns.filter((column) => column.id === preferredColumnId && !column.mirrorsEntireBoard),
      ...columns.filter((column) => column.id !== preferredColumnId && !column.mirrorsEntireBoard),
    ];

    for (const column of searchableColumns) {
      const duplicate = (cardsByColumn[column.id] ?? []).find(
        (card) =>
          !card.mirroredFromEntryId &&
          card.itemId !== excludeItemId &&
          normalizeTitleForComparison(card.title) === normalizedTitle,
      );

      if (duplicate) {
        return {
          column,
          card: duplicate,
        };
      }
    }

    return null;
  }

  function updateColumnsAndPersist(
    updater: (current: ColumnDefinition[]) => ColumnDefinition[],
    options?: { nextCardsByColumn?: Record<string, CardEntry[]> },
  ) {
    let nextColumnsSnapshot = latestColumnsRef.current;
    setColumns((current) => {
      const nextColumns = updater(current);
      nextColumnsSnapshot = nextColumns;
      latestColumnsRef.current = nextColumns;
      return nextColumns;
    });

    const persistOptions: PersistBoardStateOptions = {
      columns: nextColumnsSnapshot,
    };

    if (options?.nextCardsByColumn) {
      latestCardsByColumnRef.current = options.nextCardsByColumn;
      persistOptions.cardsByColumn = options.nextCardsByColumn;
    }

    queuePersistBoardState(persistOptions);
  }

  function applyColumnSortMode(column: ColumnDefinition, cards: CardEntry[]) {
    return sortCardsForColumn(cards, column);
  }

  useEffect(() => {
    try {
      const storedBackups = window.localStorage.getItem(LOCAL_BACKUP_STORAGE_KEY);
      recentBackupSnapshotsRef.current = storedBackups ? JSON.parse(storedBackups) as BoardBackupSnapshot[] : [];
    } catch {
      recentBackupSnapshotsRef.current = [];
    }

    if (authEnabled) {
      try {
        const preferredBoardId = readStoredPreferredBoardId();

        if (preferredBoardId) {
          setActiveBoardId(preferredBoardId);
        }
      } catch {
        // Ignore local preference parsing failures for auth-enabled mode.
      }
      setHasLoadedPersistedState(true);
      return;
    }

    let cancelled = false;
    async function loadBoardState() {
      try {
        const storedValue = await readLocalBoardState();

        if (cancelled) return;
        if (!storedValue) return;

        const parsedState = JSON.parse(storedValue) as
          | {
              version?: number;
              activeBoardId?: string;
              boards?: SavedBoard[];
            }
          | {
              columns?: ColumnDefinition[];
              cardsByColumn?: Record<string, CardEntry[]>;
            };

        if ("boards" in parsedState && Array.isArray(parsedState.boards) && parsedState.boards.length > 0) {
          const nextBoards = parsedState.boards.map((board) => normalizeSavedBoard(board));
          const preferredBoardId = readStoredPreferredBoardId();
          const nextActiveBoardId =
            preferredBoardId && nextBoards.some((board) => board.id === preferredBoardId)
              ? preferredBoardId
              : parsedState.activeBoardId && nextBoards.some((board) => board.id === parsedState.activeBoardId)
                ? parsedState.activeBoardId
              : nextBoards[0].id;
          const storedActiveBoard =
            nextBoards.find((board) => board.id === nextActiveBoardId) ?? nextBoards[0];
          const retainedBoards = nextBoards.filter((board) => !isDisposableLocalStarter(board));
          const replacement = isDisposableLocalStarter(storedActiveBoard)
            ? [...retainedBoards].sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0]
            : undefined;
          const nextActiveBoard = replacement ?? storedActiveBoard;

          skipNextHistoryRef.current = true;
          setBoards(retainedBoards.length > 0 ? retainedBoards : [storedActiveBoard]);
          setActiveBoardId(nextActiveBoard.id);
          setColumns(nextActiveBoard.columns);
          setCardsByColumn(nextActiveBoard.cardsByColumn);
        } else {
          const legacyColumns = "columns" in parsedState ? parsedState.columns : undefined;
          const legacyCards = "cardsByColumn" in parsedState ? parsedState.cardsByColumn : undefined;
          const starterSnapshot = createStarterBoardSnapshot();
          const migratedBoard: SavedBoard = {
            ...createEmptyBoard("Sorta"),
            columns: legacyColumns ?? starterSnapshot.columns,
            cardsByColumn: legacyCards ?? starterSnapshot.cardsByColumn,
          };

          skipNextHistoryRef.current = true;
          setBoards([migratedBoard]);
          setActiveBoardId(migratedBoard.id);
          setColumns(migratedBoard.columns);
          setCardsByColumn(migratedBoard.cardsByColumn);
        }
      } catch {
        // Ignore bad local data and fall back to demo content.
      } finally {
        if (!cancelled) setHasLoadedPersistedState(true);
      }
    }
    void loadBoardState();
    return () => { cancelled = true; };
  }, [authEnabled]);

  useEffect(() => {
    try {
      const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
      setIsDarkMode(storedTheme === "dark");
    } catch {
      setIsDarkMode(false);
    }
  }, []);

  useEffect(() => {
    if (isMobileActionsOpen) {
      isMobileActionsOpenRef.current = true;
      return;
    }

    if (!mobileActionsHeightUnlockTimeoutRef.current) {
      isMobileActionsOpenRef.current = false;
    }
  }, [isMobileActionsOpen]);

  useEffect(() => {
    return () => {
      if (mobileActionsHeightUnlockTimeoutRef.current) {
        window.clearTimeout(mobileActionsHeightUnlockTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isMobileQuickAddPanelOpen) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      mobileQuickAddTitleInputRef.current?.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [isMobileQuickAddPanelOpen]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const mediaQuery = window.matchMedia("(max-width: 1023px)");
    const syncViewport = () => setIsMobileViewport(mediaQuery.matches);

    syncViewport();
    mediaQuery.addEventListener("change", syncViewport);

    return () => mediaQuery.removeEventListener("change", syncViewport);
  }, []);

  useEffect(() => {
    if (!isMobileViewport) {
      setRevealedMobileAddColumnIndex(null);
      setRevealedMobileAddCardTarget(null);
      setRevealedMobileAddTierRowIndex(null);
    }
  }, [isMobileViewport]);

  useEffect(() => {
    const preference = currentUser?.user_metadata?.theme_preference;

    if (preference === "dark") {
      setIsDarkMode(true);
    } else if (preference === "light") {
      setIsDarkMode(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (!hasLoadedPersistedState) {
      return;
    }

    if (authEnabled && currentUser && !hasLoadedRemoteState) {
      return;
    }

    const effectiveBoards = mergeBoardsWithActiveSnapshot(
      boards,
      activeBoardId,
      columns,
      cardsByColumn,
    );

    const serializedState = JSON.stringify({
      version: 2,
      activeBoardId,
      boards: effectiveBoards,
    });

    let cancelled = false;
    void writeLocalBoardState(serializedState).then(
      () => {
        if (cancelled) return;
        setLastSavedAt(new Date().toISOString());
        setSaveState((current) =>
          !currentUser || current === "idle" ? "saved-local" : current,
        );
      },
      (error: unknown) => {
        console.error("Local board save failed.", error);
        if (!cancelled) {
          setSaveErrorMessage("Board could not be saved in this browser.");
          setSaveState("error");
        }
      },
    );

    if (currentUser) {
      try {
        window.localStorage.setItem(getUserBoardCacheKey(currentUser.id), serializedState);
      } catch {
        // The main local snapshot remains available via IndexedDB.
      }
    }

    writeLocalBackupSnapshot(buildBackupSnapshot(effectiveBoards, activeBoardId));
    return () => { cancelled = true; };
  }, [activeBoardId, authEnabled, boards, cardsByColumn, columns, currentUser, hasLoadedPersistedState, hasLoadedRemoteState, writeLocalBackupSnapshot]);

  useEffect(() => {
    if (!hasLoadedPersistedState) {
      return;
    }

    const nextSnapshot: BoardSnapshot = { columns, cardsByColumn };
    const previousSnapshot = previousSnapshotRef.current;

    if (skipNextHistoryRef.current) {
      skipNextHistoryRef.current = false;
      previousSnapshotRef.current = nextSnapshot;
      return;
    }

    if (previousSnapshot) {
      const previousSerialized = JSON.stringify(previousSnapshot);
      const nextSerialized = JSON.stringify(nextSnapshot);

      if (previousSerialized !== nextSerialized) {
        setHistory((current) => [
          ...current.slice(-19),
          {
            label: pendingHistoryLabelRef.current ?? describeBoardChange(previousSnapshot, nextSnapshot),
            snapshot: previousSnapshot,
          },
        ]);
        pendingHistoryLabelRef.current = null;
      }
    }

    previousSnapshotRef.current = nextSnapshot;
  }, [cardsByColumn, columns, hasLoadedPersistedState]);

  useEffect(() => {
    setBoards((current) =>
      current.map((board) =>
        board.id === activeBoardId
          ? JSON.stringify(board.columns) === JSON.stringify(columns) &&
            JSON.stringify(board.cardsByColumn) === JSON.stringify(cardsByColumn)
            ? board
            : {
                ...board,
                columns,
                cardsByColumn,
                updatedAt: new Date().toISOString(),
              }
          : board,
      ),
    );
  }, [activeBoardId, cardsByColumn, columns]);

  useEffect(() => {
    latestColumnsRef.current = columns;
    latestCardsByColumnRef.current = cardsByColumn;
  }, [cardsByColumn, columns, queuePersistBoardState]);

  useEffect(() => {
    const syncedState = syncBoardMirrorColumns(columns, cardsByColumn);

    if (syncedState !== cardsByColumn) {
      skipNextHistoryRef.current = true;
      latestCardsByColumnRef.current = syncedState;
      setCardsByColumn(syncedState);
      queuePersistBoardState({ cardsByColumn: syncedState });
    }
  }, [cardsByColumn, columns, queuePersistBoardState]);

  useEffect(() => {
    latestBoardsRef.current = boards;
    latestActiveBoardIdRef.current = activeBoardId;
  }, [activeBoardId, boards]);

  useEffect(() => {
    setRevealedMobileAddColumnIndex(null);
    setRevealedMobileAddCardTarget(null);
    setRevealedMobileAddTierRowIndex(null);
  }, [activeBoardId, columns.length, normalizedTierListView.rows.length]);

  useEffect(() => {
    if (!tierRowOptionsState) {
      return;
    }

    function closeTierRowOptions(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-tier-row-options-root='true']")) {
        return;
      }
      setTierRowOptionsState(null);
    }

    window.addEventListener("pointerdown", closeTierRowOptions);
    return () => window.removeEventListener("pointerdown", closeTierRowOptions);
  }, [tierRowOptionsState]);

  useEffect(() => {
    if (
      !revealedMobileAddColumnIndex &&
      !revealedMobileAddCardTarget &&
      revealedMobileAddTierRowIndex === null
    ) {
      return;
    }

    function clearIfOutside(event: Event) {
      const target = event.target as HTMLElement | null;

      if (target?.closest("[data-mobile-inline-add-root='true']")) {
        return;
      }

      setRevealedMobileAddColumnIndex(null);
      setRevealedMobileAddCardTarget(null);
      setRevealedMobileAddTierRowIndex(null);
    }

    function clearOnScroll() {
      setRevealedMobileAddCardTarget(null);
      setRevealedMobileAddTierRowIndex(null);
    }

    window.addEventListener("pointerdown", clearIfOutside);
    window.addEventListener("touchstart", clearIfOutside);
    window.addEventListener("scroll", clearOnScroll, true);

    return () => {
      window.removeEventListener("pointerdown", clearIfOutside);
      window.removeEventListener("touchstart", clearIfOutside);
      window.removeEventListener("scroll", clearOnScroll, true);
    };
  }, [revealedMobileAddCardTarget, revealedMobileAddColumnIndex, revealedMobileAddTierRowIndex]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const root = document.documentElement;
    const visualViewport = window.visualViewport;
    const widthQuery = window.matchMedia("(min-width: 640px)");

    const syncAppHeight = () => {
      if (isMobileViewport && isMobileActionsOpenRef.current) {
        return;
      }

      const nextHeight = visualViewport?.height ?? window.innerHeight;
      root.style.setProperty("--app-height", `${Math.round(nextHeight)}px`);
    };

    syncAppHeight();

    visualViewport?.addEventListener("resize", syncAppHeight);
    window.addEventListener("resize", syncAppHeight);
    window.addEventListener("orientationchange", syncAppHeight);
    widthQuery.addEventListener("change", syncAppHeight);

    return () => {
      visualViewport?.removeEventListener("resize", syncAppHeight);
      window.removeEventListener("resize", syncAppHeight);
      window.removeEventListener("orientationchange", syncAppHeight);
      widthQuery.removeEventListener("change", syncAppHeight);
      root.style.setProperty("--app-height", "100dvh");
    };
  }, [isMobileViewport]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        getLastActiveBoardStorageKey(currentUser?.id ?? null),
        activeBoardId,
      );
      if (currentUser) {
        window.localStorage.setItem(getLastActiveBoardStorageKey(), activeBoardId);
      }
    } catch {
      // Ignore local preference persistence failures.
    }
  }, [activeBoardId, currentUser]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDarkMode);
    const themeColorMeta = document.querySelector("meta[name='theme-color']");
    themeColorMeta?.setAttribute("content", isDarkMode ? "#1f2937" : "#fff4d6");
    window.localStorage.setItem(THEME_STORAGE_KEY, isDarkMode ? "dark" : "light");
  }, [isDarkMode]);

  useEffect(() => {
    if (!supabase) {
      setIsAuthLoading(false);
      return;
    }

    let mounted = true;

    supabase.auth.getUser().then(({ data }) => {
      if (!mounted) {
        return;
      }

      setCurrentUser(data.user ?? null);
      setHasLoadedRemoteState(data.user ? false : true);
      setIsAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      isSigningOutRef.current = false;
      setCurrentUser(session?.user ?? null);
      if (event !== "TOKEN_REFRESHED") {
        setHasLoadedRemoteState(session?.user ? false : true);
      }
      setIsAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    if (!authEnabled || isAuthLoading || !hasLoadedPersistedState || currentUser) {
      return;
    }

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const hasPendingSharedCopy =
        params.get("copyShared") === "1" &&
        Boolean(window.localStorage.getItem(SHARED_BOARD_TEMPLATE_STORAGE_KEY));

      if (hasPendingSharedCopy) {
        return;
      }
    }

    void resetToSignedOutBoard();
  }, [authEnabled, currentUser, hasLoadedPersistedState, isAuthLoading, resetToSignedOutBoard]);

  useEffect(() => {
    if (!authEnabled || isAuthLoading || !hasLoadedPersistedState) {
      return;
    }

    if (currentUser) {
      hasDismissedWelcomeRef.current = false;
      setIsWelcomeModalOpen(false);
      return;
    }

    if (!hasDismissedWelcomeRef.current) {
      setIsWelcomeModalOpen(true);
    }
  }, [authEnabled, currentUser, hasLoadedPersistedState, isAuthLoading]);

  useEffect(() => {
    if (typeof window === "undefined" || hasHandledNewBoardQueryRef.current) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("new") !== "1") {
      return;
    }

    hasHandledNewBoardQueryRef.current = true;
    setNewBoardTitle("");
    setNewBoardSettings(getDefaultBoardSettings("New Board"));
    setIsCreateBoardModalOpen(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    params.delete("new");
    const nextQuery = params.toString();
    const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
  }, []);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      hasHandledSharedCopyQueryRef.current ||
      !hasLoadedPersistedState ||
      isAuthLoading ||
      !hasLoadedRemoteState
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("copyShared") !== "1") {
      return;
    }

    hasHandledSharedCopyQueryRef.current = true;

    try {
      const rawTemplate = window.localStorage.getItem(SHARED_BOARD_TEMPLATE_STORAGE_KEY);

      if (rawTemplate) {
        const parsedBoard = normalizeSavedBoard(JSON.parse(rawTemplate) as SavedBoard);
        const nextBoard = cloneBoardFromTemplate(parsedBoard);

        let nextBoardsSnapshot: SavedBoard[] = [];

        skipNextHistoryRef.current = true;
        setBoards((current) => {
          const nonStarterBoards =
            current.length > 1 ? current.filter((board) => !isEphemeralStarterBoard(board)) : current;
          const nextBoards = [...nonStarterBoards, nextBoard];
          latestBoardsRef.current = nextBoards;
          nextBoardsSnapshot = nextBoards;
          return nextBoards;
        });
        latestActiveBoardIdRef.current = nextBoard.id;
        latestColumnsRef.current = nextBoard.columns;
        latestCardsByColumnRef.current = nextBoard.cardsByColumn;
        setActiveBoardId(nextBoard.id);
        setColumns(nextBoard.columns);
        setCardsByColumn(nextBoard.cardsByColumn);
        setHistory([]);
        setIsBoardsMenuOpen(false);
        setIsActionsMenuOpen(false);
        setIsMobileActionsOpen(false);
        try {
          const serializedState = JSON.stringify({
            version: 2,
            activeBoardId: nextBoard.id,
            boards: nextBoardsSnapshot,
          });
          void writeLocalBoardState(serializedState).catch(() => {});
          if (currentUser) {
            window.localStorage.setItem(getUserBoardCacheKey(currentUser.id), serializedState);
          }
        } catch {
          // Ignore local cache failures; the in-memory board has still been created.
        }
        void persistBoardState({
          boards: nextBoardsSnapshot,
          activeBoardId: nextBoard.id,
          cardsByColumn: nextBoard.cardsByColumn,
        });
      }
    } catch {
      // Ignore bad shared-template payloads and continue into the main app.
    } finally {
      window.localStorage.removeItem(SHARED_BOARD_TEMPLATE_STORAGE_KEY);
      params.delete("copyShared");
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
    }
  }, [currentUser, hasLoadedPersistedState, hasLoadedRemoteState, isAuthLoading, persistBoardState]);

  useEffect(() => {
    if (activeBoardLayout !== "board") {
      clearPendingBoardDrag();
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const pending = pendingBoardDragRef.current;

      if (pending && pending.pointerId === event.pointerId) {
        pending.latestX = event.clientX;
        pending.latestY = event.clientY;

        const movedX = event.clientX - pending.startX;
        const movedY = event.clientY - pending.startY;
        const distance = Math.hypot(movedX, movedY);

        if (!pending.activated) {
          if (pending.pointerType === "mouse" && distance >= 4) {
            beginCustomBoardDrag(pending);
          } else if (pending.pointerType !== "mouse" && distance >= 10) {
            clearPendingBoardDrag();
          }
        }
      }

      if (customBoardDrag) {
        updateCustomBoardDragPointer({
          x: event.clientX,
          y: event.clientY,
        });

        event.preventDefault();
      }
    };

    const handleTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0] ?? event.changedTouches[0];
      const pending = pendingBoardDragRef.current;

      if (!touch) {
        return;
      }

      if (pending && pending.pointerType !== "mouse") {
        pending.latestX = touch.clientX;
        pending.latestY = touch.clientY;

        if (!pending.activated) {
          const movedX = touch.clientX - pending.startX;
          const movedY = touch.clientY - pending.startY;
          const distance = Math.hypot(movedX, movedY);

          if (distance >= 10) {
            clearPendingBoardDrag();
          }
        }
      }

      if (customBoardDrag) {
        updateCustomBoardDragPointer({
          x: touch.clientX,
          y: touch.clientY,
        });

        if (event.cancelable) {
          event.preventDefault();
        }
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      const pending = pendingBoardDragRef.current;

      if (pending && pending.pointerId === event.pointerId && !pending.activated) {
        clearPendingBoardDrag();
        return;
      }

      if (customBoardDrag) {
        finishCustomBoardDrag(true);
      }
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const pending = pendingBoardDragRef.current;

      if (pending && pending.pointerId === event.pointerId) {
        clearPendingBoardDrag();
      }

      if (customBoardDrag) {
        finishCustomBoardDrag(false);
      }
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("touchmove", handleTouchMove, { passive: false });

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("touchmove", handleTouchMove);
    };
  }, [activeBoardLayout, customBoardDrag, filtering, isDragGapSuppressed]);

  useEffect(() => {
    if (!isCardDragging || activeBoardLayout === "board") {
      return;
    }

    function handlePointerMove(event: PointerEvent) {
      const nextPointerCoordinates = {
        x: event.clientX,
        y: event.clientY,
      };
      dragPointerCoordsRef.current = nextPointerCoordinates;
    }

    function handleTouchMove(event: TouchEvent) {
      const touch = event.touches[0] ?? event.changedTouches[0];
      if (!touch) {
        return;
      }
      const nextPointerCoordinates = {
        x: touch.clientX,
        y: touch.clientY,
      };
      dragPointerCoordsRef.current = nextPointerCoordinates;
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("touchmove", handleTouchMove);
    };
  }, [activeBoardLayout, isCardDragging]);

  useEffect(() => {
    return () => {
      if (desktopAddCardCooldownTimeoutRef.current) {
        window.clearTimeout(desktopAddCardCooldownTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isMobileBoardRenameArmed) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!boardTitleHeaderRef.current?.contains(event.target as Node)) {
        setIsMobileBoardRenameArmed(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isMobileBoardRenameArmed]);

  useEffect(() => {
    return () => {
      if (mobileUndoNoticeTimeoutRef.current) {
        window.clearTimeout(mobileUndoNoticeTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (hasOpenModal && isMobileActionsOpen) {
      setIsMobileActionsOpen(false);
    }
  }, [hasOpenModal, isMobileActionsOpen]);

  useEffect(() => {
    if (!isCardDragging) {
      if (dragAutoScrollFrameRef.current) {
        window.cancelAnimationFrame(dragAutoScrollFrameRef.current);
        dragAutoScrollFrameRef.current = null;
      }
      return;
    }

    const isTouchDrag = dragPointerKind === "touch";
    const getAutoScrollStep = (distanceIntoEdge: number, threshold: number, maxStep: number, minStep: number) => {
      const proximity = Math.max(0, Math.min(1, distanceIntoEdge / threshold));
      if (proximity <= 0) {
        return 0;
      }

      const easedProximity =
        activeBoardLayout === "board" && isMobileViewport && isTouchDrag
          ? proximity * proximity * proximity
          : proximity * proximity;

      return minStep + (maxStep - minStep) * easedProximity;
    };
    const edgeThreshold =
      activeBoardLayout === "tier-list"
        ? isMobileViewport && isTouchDrag
          ? 190
          : 170
        : isMobileViewport && isTouchDrag
          ? 156
          : 140;
    const maxScrollStep =
      activeBoardLayout === "tier-list"
        ? isMobileViewport && isTouchDrag
          ? 18
          : 14
        : isMobileViewport && isTouchDrag
          ? 28
          : 14;
    const minScrollStep = isMobileViewport && isTouchDrag ? 0.7 : 2;

    const tick = () => {
      const coords = dragPointerCoordsRef.current;

      if (coords) {
        let didAutoScrollBoard = false;
        if (activeBoardLayout === "tier-list") {
          const tierLane = boardLaneRef.current;

          if (tierLane) {
            const laneRect = tierLane.getBoundingClientRect();
            let laneDeltaY = 0;

            if (coords.y <= laneRect.top + edgeThreshold) {
              laneDeltaY = -getAutoScrollStep(laneRect.top + edgeThreshold - coords.y, edgeThreshold, maxScrollStep, minScrollStep);
            } else if (coords.y >= laneRect.bottom - edgeThreshold) {
              laneDeltaY = getAutoScrollStep(coords.y - (laneRect.bottom - edgeThreshold), edgeThreshold, maxScrollStep, minScrollStep);
            }

            if (laneDeltaY !== 0) {
              tierLane.scrollTop += laneDeltaY;
            }
          }
        }

        if (activeBoardLayout === "board" && boardLaneRef.current) {
          const laneRect = boardLaneRef.current.getBoundingClientRect();
          const horizontalEdgeThreshold =
            isMobileViewport && isTouchDrag
              ? Math.max(56, Math.min(108, laneRect.width * 0.2))
              : Math.max(72, Math.min(132, laneRect.width * 0.18));
          const maxHorizontalStep = isMobileViewport && isTouchDrag ? 22 : 16;
          const minHorizontalStep = isMobileViewport && isTouchDrag ? 0.8 : 3;
          let deltaX = 0;

          if (coords.x <= laneRect.left + horizontalEdgeThreshold) {
            deltaX = -getAutoScrollStep(laneRect.left + horizontalEdgeThreshold - coords.x, horizontalEdgeThreshold, maxHorizontalStep, minHorizontalStep);
          } else if (coords.x >= laneRect.right - horizontalEdgeThreshold) {
            deltaX = getAutoScrollStep(coords.x - (laneRect.right - horizontalEdgeThreshold), horizontalEdgeThreshold, maxHorizontalStep, minHorizontalStep);
          }

          if (deltaX !== 0) {
            boardLaneRef.current.scrollLeft += deltaX;
            didAutoScrollBoard = true;
          }
        }

        const scrollContainer = document
          .elementsFromPoint(coords.x, coords.y)
          .map((element) => element.closest("[data-column-scroll-id]"))
          .find(Boolean) as HTMLElement | null;
        const fallbackInsertTarget = lastBoardInsertTargetRef.current;
        const fallbackScrollContainer =
          !scrollContainer && activeBoardLayout === "board" && fallbackInsertTarget
            ? document.querySelector<HTMLElement>(
                `[data-column-scroll-id="${fallbackInsertTarget.columnId}"]`,
              )
            : null;
        const targetScrollContainer = scrollContainer ?? fallbackScrollContainer;

        if (targetScrollContainer) {
          const rect = targetScrollContainer.getBoundingClientRect();
          const columnAutoScrollBoost =
            activeBoardLayout === "board" && isMobileViewport && isTouchDrag ? 1.4 : 1;
          let deltaY = 0;

          if (coords.y <= rect.top + edgeThreshold) {
            deltaY = -getAutoScrollStep(rect.top + edgeThreshold - coords.y, edgeThreshold, maxScrollStep, minScrollStep);
          } else if (coords.y >= rect.bottom - edgeThreshold) {
            deltaY = getAutoScrollStep(coords.y - (rect.bottom - edgeThreshold), edgeThreshold, maxScrollStep, minScrollStep);
          }

          if (deltaY !== 0) {
            targetScrollContainer.scrollTop += deltaY * columnAutoScrollBoost;
            didAutoScrollBoard = didAutoScrollBoard || activeBoardLayout === "board";
          }

          if (
            activeBoardLayout === "tier-list" &&
            targetScrollContainer.scrollWidth > targetScrollContainer.clientWidth
          ) {
            const horizontalEdgeThreshold = isMobileViewport && isTouchDrag
              ? Math.max(58, Math.min(112, rect.width * 0.22))
              : Math.max(42, Math.min(86, rect.width * 0.16));
            const maxHorizontalStep = isMobileViewport && isTouchDrag ? 15 : 14;
            const minHorizontalStep = isMobileViewport && isTouchDrag ? 1.5 : 3;
            let deltaX = 0;

            if (coords.x <= rect.left + horizontalEdgeThreshold) {
              deltaX = -getAutoScrollStep(rect.left + horizontalEdgeThreshold - coords.x, horizontalEdgeThreshold, maxHorizontalStep, minHorizontalStep);
            } else if (coords.x >= rect.right - horizontalEdgeThreshold) {
              deltaX = getAutoScrollStep(coords.x - (rect.right - horizontalEdgeThreshold), horizontalEdgeThreshold, maxHorizontalStep, minHorizontalStep);
            }

            if (deltaX !== 0) {
              targetScrollContainer.scrollLeft += deltaX;
            }
          }
        }

        if (activeBoardLayout === "board" && !isDragGapSuppressed) {
          if (didAutoScrollBoard) {
            applyActiveBoardInsertTarget(resolveBoardInsertTarget(coords), {
              syncVisualState: true,
            });
          }
        }
      }

      dragAutoScrollFrameRef.current = window.requestAnimationFrame(tick);
    };

    dragAutoScrollFrameRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (dragAutoScrollFrameRef.current) {
        window.cancelAnimationFrame(dragAutoScrollFrameRef.current);
        dragAutoScrollFrameRef.current = null;
      }
    };
  }, [
    activeBoardLayout,
    dragPointerKind,
    isCardDragging,
    isDragGapSuppressed,
    isMobileViewport,
    resolveBoardInsertTarget,
  ]);

  useEffect(() => {
    if (!customBoardDrag) {
      return;
    }

    syncCustomBoardOverlayPosition();
  }, [customBoardDrag]);

  useEffect(() => {
    return () => {
      if (boardInsertRefreshFrameRef.current) {
        window.cancelAnimationFrame(boardInsertRefreshFrameRef.current);
        boardInsertRefreshFrameRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const pendingRestore = pendingBoardDropViewportRestoreRef.current;

    if (!pendingRestore || activeBoardLayout !== "board") {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const scrollContainer = document.querySelector<HTMLElement>(
        `[data-column-scroll-id="${pendingRestore.columnId}"]`,
      );
      const droppedCard = document.querySelector<HTMLElement>(
        `[data-column-id="${pendingRestore.columnId}"] [data-card-entry-id="${pendingRestore.entryId}"]`,
      );

      if (!scrollContainer || !droppedCard) {
        pendingBoardDropViewportRestoreRef.current = null;
        return;
      }

      const scrollRect = scrollContainer.getBoundingClientRect();
      const droppedCardRect = droppedCard.getBoundingClientRect();
      const nextCardTop = droppedCardRect.top - scrollRect.top;
      const delta = nextCardTop - pendingRestore.gapTop;

      if (Math.abs(delta) > 1) {
        scrollContainer.scrollTop += delta;
      }

      pendingBoardDropViewportRestoreRef.current = null;
    });

    return () => window.cancelAnimationFrame(frame);
  }, [activeBoardLayout, cardsByColumn]);

  useEffect(() => {
    if (!freshColumnEditId || activeBoardLayout !== "board" || !boardLaneRef.current) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const lane = boardLaneRef.current;

      if (!lane) {
        return;
      }

      const columnElement = lane.querySelector<HTMLElement>(
        `[data-column-id="${freshColumnEditId}"]`,
      );

      columnElement?.scrollIntoView({
        behavior: isMobileViewport ? "smooth" : "auto",
        block: "nearest",
        inline: "center",
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [activeBoardLayout, freshColumnEditId, isMobileViewport]);

  useEffect(() => {
    if (activeBoardTitle === "Sorta" && isStarterBoard(columns, cardsByColumn)) {
      setStarterBoardDisplayTitle("Sorta");
      setStarterBoardTitlePhase("idle");
      const exitTimer = window.setTimeout(() => {
        setStarterBoardTitlePhase("exit");
      }, 5000);
      const swapTimer = window.setTimeout(() => {
        const renamedBoards = latestBoardsRef.current.map((board) =>
          board.id === activeBoardId && board.title === "Sorta" && isStarterBoard(board.columns, board.cardsByColumn)
            ? {
                ...board,
                title: "New Board",
                updatedAt: new Date().toISOString(),
              }
            : board,
        );

        latestBoardsRef.current = renamedBoards;
        setBoards(renamedBoards);
        setStarterBoardDisplayTitle("New Board");
        setStarterBoardTitlePhase("enter");
        queuePersistBoardState({ boards: renamedBoards, activeBoardId });
      }, 5180);
      const settleTimer = window.setTimeout(() => {
        setStarterBoardTitlePhase("idle");
      }, 5400);

      return () => {
        window.clearTimeout(exitTimer);
        window.clearTimeout(swapTimer);
        window.clearTimeout(settleTimer);
      };
    }

    setStarterBoardDisplayTitle(activeBoardTitle);
    setStarterBoardTitlePhase("idle");
  }, [activeBoardId, activeBoardTitle, cardsByColumn, columns, queuePersistBoardState]);

  useEffect(() => {
    if (
      authEnabled ||
      hasAutoOpenedBoardSetupRef.current ||
      isCreateBoardModalOpen ||
      !hasLoadedPersistedState
    ) {
      return;
    }

    if (boards.length === 1 && (activeBoardTitle === "Sorta" || activeBoardTitle === "New Board") && isStarterBoard(columns, cardsByColumn)) {
      hasAutoOpenedBoardSetupRef.current = true;
      setNewBoardTitle("");
      setNewBoardSettings(getDefaultBoardSettings("New Board"));
      setIsCreateBoardModalOpen(true);
      setIsActionsMenuOpen(false);
      setIsMobileActionsOpen(false);
    }
  }, [
    activeBoardTitle,
    authEnabled,
    boards.length,
    cardsByColumn,
    columns,
    hasLoadedPersistedState,
    hasLoadedRemoteState,
    isCreateBoardModalOpen,
  ]);

  useEffect(() => {
    if (!hasLoadedPersistedState) {
      return;
    }

    if (!supabase || !currentUser) {
      setHasLoadedRemoteState(true);
      return;
    }

    const client = supabase;
    const user = currentUser;
    let cancelled = false;

    try {
      const cachedValue = window.localStorage.getItem(getUserBoardCacheKey(user.id));

      if (cachedValue) {
        const parsedState = JSON.parse(cachedValue) as {
          activeBoardId?: string;
          boards?: SavedBoard[];
        };

        if (Array.isArray(parsedState.boards) && parsedState.boards.length > 0) {
          const nextBoards = parsedState.boards.map((board) => normalizeSavedBoard(board));
          const preferredBoardId = readStoredPreferredBoardId(user.id);
          const nextActiveBoardId =
            preferredBoardId && nextBoards.some((board) => board.id === preferredBoardId)
              ? preferredBoardId
              : parsedState.activeBoardId && nextBoards.some((board) => board.id === parsedState.activeBoardId)
                ? parsedState.activeBoardId
              : nextBoards[0]?.id;
          const nextActiveBoard =
            nextBoards.find((board) => board.id === nextActiveBoardId) ?? nextBoards[0];

          if (nextActiveBoard) {
            skipNextHistoryRef.current = true;
            setBoards(nextBoards);
            setActiveBoardId(nextActiveBoard.id);
            setColumns(nextActiveBoard.columns);
            setCardsByColumn(nextActiveBoard.cardsByColumn);
          }
        }
      }
    } catch {
      // Ignore user-scoped cache failures and continue to remote load.
    }

    async function loadBoardState() {
      try {
        let normalizedBoards: SavedBoard[] = [];
        let normalizedLoadError: unknown = null;

        try {
          await ensureNormalizedProfile(client, user);
          normalizedBoards = await loadNormalizedBoards(client, user.id);
        } catch (error) {
          normalizedLoadError = error;
          console.error("Normalized board load failed; falling back to board_states backup.", error);
        }

        if (cancelled) {
          return;
        }

        const { data, error } = await client
          .from("board_states")
          .select("*")
          .eq("owner_id", user.id)
          .maybeSingle();

        if (cancelled) {
          return;
        }

        if (error) {
          throw error;
        }

        const backupState = data ? readBoardsFromBackupRow(data) : null;
        const localBoards = latestBoardsRef.current;
        const localActiveBoardId = latestActiveBoardIdRef.current;
        const remotePreferredBoards = backupState?.boards.length
          ? choosePreferredBoards(normalizedBoards, backupState.boards)
          : normalizedBoards;
        const preferredBoards = chooseSessionPreferredBoards(remotePreferredBoards, localBoards);
        const preferredActiveBoardId = readStoredPreferredBoardId(user.id);
        const preferredLatestTimestamp =
          backupState?.boards.length && preferredBoards.some((board) => backupState.boards.some((backupBoard) => backupBoard.id === board.id))
            ? getLatestBoardTimestamp(preferredBoards) ?? backupState?.updatedAt ?? null
            : getLatestBoardTimestamp(preferredBoards);

        if (preferredBoards.length > 0) {
          const localActiveBoardId = latestActiveBoardIdRef.current;
          const remoteActiveBoardId =
            preferredActiveBoardId && preferredBoards.some((board) => board.id === preferredActiveBoardId)
              ? preferredActiveBoardId
              : localActiveBoardId && preferredBoards.some((board) => board.id === localActiveBoardId)
                ? localActiveBoardId
                : preferredBoards[0].id;
          const nextActiveBoard =
            preferredBoards.find((board) => board.id === remoteActiveBoardId) ??
            preferredBoards[0];

          skipNextHistoryRef.current = true;
          setBoards(preferredBoards);
          setActiveBoardId(remoteActiveBoardId);
          setColumns(nextActiveBoard.columns);
          skipNextHistoryRef.current = true;
          setCardsByColumn(nextActiveBoard.cardsByColumn);
          setLastSavedAt(preferredLatestTimestamp);
          setSaveState("saved");
          setHasLoadedRemoteState(true);
          return;
        }

        if (backupState?.boards.length) {
          recentBackupSnapshotsRef.current = backupState.recentSnapshots;
          if (backupState.updatedAt) {
            setLastSavedAt(backupState.updatedAt);
          }

          if (normalizedLoadError) {
            try {
              await syncNormalizedBoards(client, user, backupState.boards);
              try {
                await saveBoardSnapshots(client, user, backupState.boards);
              } catch (snapshotError) {
                console.error("Board snapshot save failed after backup migration.", snapshotError);
              }
            } catch (error) {
              console.error("Backup state loaded, but normalized migration retry failed.", error);
            }
          }

          const migratedActiveBoardId =
            backupState.activeBoardId &&
            backupState.boards.some((board) => board.id === backupState.activeBoardId)
              ? backupState.activeBoardId
              : backupState.boards[0].id;
          const nextActiveBoard =
            backupState.boards.find((board) => board.id === migratedActiveBoardId) ??
            backupState.boards[0];

          skipNextHistoryRef.current = true;
          setBoards(backupState.boards);
          setActiveBoardId(migratedActiveBoardId);
          setColumns(nextActiveBoard.columns);
          skipNextHistoryRef.current = true;
          setCardsByColumn(nextActiveBoard.cardsByColumn);
          setSaveState("saved");
        } else {
          const { payload, snapshot } = buildPersistedColumnsPayload(localBoards, localActiveBoardId);
          let normalizedSaved = false;

          try {
            await syncNormalizedBoards(client, user, localBoards);
            normalizedSaved = true;
            try {
              await saveBoardSnapshots(client, user, localBoards);
            } catch (snapshotError) {
              console.error("Board snapshot save failed during bootstrap.", snapshotError);
            }
          } catch (error) {
            console.error("Normalized board bootstrap failed; saving backup snapshot only.", error);
          }

          const { error: backupUpsertError } = await client.from("board_states").upsert({
            owner_id: user.id,
            columns: payload,
            cards_by_column: latestCardsByColumnRef.current,
            updated_at: new Date().toISOString(),
          });

          if (!normalizedSaved && backupUpsertError) {
            throw backupUpsertError;
          }

          writeLocalBackupSnapshot(snapshot);
          setLastSavedAt(new Date().toISOString());
          setSaveState("saved");
        }

        setHasLoadedRemoteState(true);
      } catch (error) {
        console.error(error);
        setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "error");
        setSaveErrorMessage(error instanceof Error ? error.message : "Boards could not be loaded.");
        setHasLoadedRemoteState(true);
      }
    }

    loadBoardState();

    return () => {
      cancelled = true;
    };
  }, [
    authEnabled,
    buildPersistedColumnsPayload,
    currentUser,
    hasLoadedPersistedState,
    supabase,
    writeLocalBackupSnapshot,
  ]);

  useEffect(() => {
    if (!persistRequestId || !supabase || !currentUser || !hasLoadedRemoteState || isSigningOutRef.current) {
      return;
    }

    const persistGeneration = pendingPersistGenerationRef.current;
    const timeout = window.setTimeout(() => {
      if (persistGeneration !== pendingPersistGenerationRef.current) {
        return;
      }
      const nextPersistOptions = pendingPersistOptionsRef.current;
      pendingPersistOptionsRef.current = null;
      void persistBoardState(nextPersistOptions ?? undefined);
    }, pendingPersistDelayRef.current);

    return () => window.clearTimeout(timeout);
  }, [currentUser, hasLoadedRemoteState, persistBoardState, persistRequestId, supabase]);

  useEffect(() => {
    if (!supabase || !currentUser || !hasLoadedRemoteState || isSigningOutRef.current) {
      return;
    }

    const candidates = Object.entries(cardsByColumn).flatMap(([columnId, columnCards]) =>
      columnCards.flatMap((card) => {
        const tasks: Array<{
          columnId: string;
          entryId: string;
          field: "imageUrl" | "mobileTierListImageUrl";
          url: string;
        }> = [];

        if (isLocalizableRemoteArtworkUrl(card.imageUrl) && !card.imageStoragePath) {
          tasks.push({
            columnId,
            entryId: card.entryId,
            field: "imageUrl",
            url: card.imageUrl,
          });
        }

        if (
          isLocalizableRemoteArtworkUrl(card.mobileTierListImageUrl ?? "") &&
          card.mobileTierListImageUrl?.trim() !== card.imageUrl.trim()
        ) {
          tasks.push({
            columnId,
            entryId: card.entryId,
            field: "mobileTierListImageUrl",
            url: card.mobileTierListImageUrl ?? "",
          });
        }

        return tasks;
      }),
    );

    const signature = candidates
      .map((candidate) => `${candidate.entryId}:${candidate.field}:${candidate.url}`)
      .sort()
      .join("|");

    if (!signature || artworkLocalizationSignatureByBoardRef.current[activeBoardId] === signature) {
      return;
    }

    artworkLocalizationSignatureByBoardRef.current[activeBoardId] = signature;
    let cancelled = false;

    const localizeArtwork = async () => {
      let nextCardsByColumn: Record<string, CardEntry[]> | null = null;

      for (const candidate of candidates) {
        if (cancelled) {
          return;
        }

        try {
          const response = await fetch(getArtworkProxyUrl(candidate.url), {
            credentials: "same-origin",
          });

          if (!response.ok) {
            continue;
          }

          const artworkBlob = await response.blob();

          if (!artworkBlob.type.startsWith("image/")) {
            continue;
          }

          const uploaded = await uploadArtworkToStorage(
            supabase,
            currentUser.id,
            artworkBlob,
            getFilenameFromRemoteImageUrl(candidate.url),
          );

          const sourceState: Record<string, CardEntry[]> =
            nextCardsByColumn ?? latestCardsByColumnRef.current;
          const sourceCards = sourceState[candidate.columnId] ?? [];
          const sourceIndex = sourceCards.findIndex((card) => card.entryId === candidate.entryId);

          if (sourceIndex < 0) {
            continue;
          }

          const sourceCard = sourceCards[sourceIndex];
          const replacementUrl = uploaded.publicUrl;
          const updatedCard =
            candidate.field === "imageUrl"
              ? {
                  ...sourceCard,
                  imageUrl: replacementUrl,
                  imageStoragePath: uploaded.path,
                }
              : {
                  ...sourceCard,
                  mobileTierListImageUrl: replacementUrl,
                };

          if (
            sourceCard.imageUrl === updatedCard.imageUrl &&
            sourceCard.mobileTierListImageUrl === updatedCard.mobileTierListImageUrl &&
            sourceCard.imageStoragePath === updatedCard.imageStoragePath
          ) {
            continue;
          }

          const nextColumnCards = [...sourceCards];
          nextColumnCards[sourceIndex] = updatedCard;
          nextCardsByColumn = {
            ...sourceState,
            [candidate.columnId]: nextColumnCards,
          };
        } catch {
          continue;
        }
      }

      if (!cancelled && nextCardsByColumn) {
        latestCardsByColumnRef.current = nextCardsByColumn;
        setCardsByColumn(nextCardsByColumn);
        queuePersistBoardState({ cardsByColumn: nextCardsByColumn });
      }
    };

    void localizeArtwork();

    return () => {
      cancelled = true;
    };
  }, [activeBoardId, cardsByColumn, currentUser, hasLoadedRemoteState, queuePersistBoardState, supabase]);

  useEffect(() => {
    if (!isActionsMenuOpen) {
      setIsCustomizationMenuOpen(false);
      setIsMaintenanceMenuOpen(false);
      setIsTransferMenuOpen(false);
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;

      if (!target?.closest("[data-actions-menu-root='true']")) {
        setIsActionsMenuOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);

    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isActionsMenuOpen]);

  useEffect(() => {
    if (
      !isMobileActionsOpen ||
      (!isMobileSearchMenuOpen &&
        !isCustomizationMenuOpen &&
        !isMaintenanceMenuOpen &&
        !isTransferMenuOpen &&
        !isMobileQuickAddPanelOpen &&
        !isMobileQuickSharePanelOpen)
    ) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;

      if (!target?.closest("[data-mobile-actions-submenu-root='true']")) {
        closeMobileActionsMenu();
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);

    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [
    isCustomizationMenuOpen,
    isMaintenanceMenuOpen,
    isMobileActionsOpen,
    isMobileQuickAddPanelOpen,
    isMobileQuickSharePanelOpen,
    isMobileSearchMenuOpen,
    isTransferMenuOpen,
  ]);

  useEffect(() => {
    if (isMobileActionsOpen || isActionsMenuOpen) {
      return;
    }

    resetMobileActionPanels();
  }, [isActionsMenuOpen, isMobileActionsOpen]);

  useEffect(() => {
    if (!isBoardsMenuOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;

      if (!target?.closest("[data-board-switcher-root='true']")) {
        setIsBoardsMenuOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);

    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isBoardsMenuOpen]);

  useEffect(() => {
    if (isMobileQuickAddPanelOpen && !addCardTarget) {
      setIsMobileQuickAddPanelOpen(false);
    }
  }, [addCardTarget, isMobileQuickAddPanelOpen]);

  useEffect(() => {
    if (openColumnMenuId) {
      return;
    }

    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnColumnsMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
  }, [openColumnMenuId]);

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;

      if (!target?.closest("[data-column-menu-root='true']")) {
        setOpenColumnMenuId(null);
        setOpenColumnSortMenuId(null);
        setOpenColumnFilterMenuId(null);
        setOpenColumnMirrorMenuId(null);
        setOpenColumnColumnsMenuId(null);
        setOpenColumnMaintenanceMenuId(null);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);

    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  useEffect(() => {
    if (!isHeaderSeriesMenuOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;

      if (!target?.closest("[data-series-filter-root='true']")) {
        setIsHeaderSeriesMenuOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isHeaderSeriesMenuOpen]);

  async function handleOAuthLogin(provider: "google" | "apple") {
    if (drive.enabled && provider === "google") {
      signInWithGoogle();
      return;
    }

    if (!supabase) {
      return;
    }

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=/`,
        skipBrowserRedirect: true,
      },
    });

    if (error) {
      console.error(error);
      return;
    }

    if (data?.url) {
      window.location.replace(data.url);
    }
  }

  async function toggleThemePreference() {
    const nextIsDarkMode = !isDarkMode;
    setIsDarkMode(nextIsDarkMode);

    if (supabase && currentUser) {
      await supabase.auth.updateUser({
        data: {
          ...currentUser.user_metadata,
          theme_preference: nextIsDarkMode ? "dark" : "light",
        },
      });
    }
  }

  async function handleSignOut() {
    if (drive.signedIn) {
      await drive.sync();
      await drive.signOut();
      setIsActionsMenuOpen(false);
      setIsMobileActionsOpen(false);
      return;
    }

    isSigningOutRef.current = true;
    await persistBoardState();
    await supabase?.auth.signOut();
    setCurrentUser(null);
    await resetToSignedOutBoard();
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function findColumnIdForEntry(entryId: string) {
    return (
      columns.find((column) =>
        cardsByColumn[column.id]?.some((card) => card.entryId === entryId),
      )?.id ?? null
    );
  }

  function clearPendingBoardDrag() {
    const pending = pendingBoardDragRef.current;

    if (pending?.longPressTimeout) {
      window.clearTimeout(pending.longPressTimeout);
    }

    pendingBoardDragRef.current = null;
  }

  function syncCustomBoardOverlayPosition() {
    const overlayNode = customBoardDragOverlayRef.current;
    const pointerCoordinates = dragPointerCoordsRef.current;

    if (!overlayNode || !pointerCoordinates || !customBoardDrag) {
      return;
    }

    overlayNode.style.transform = `translate3d(${pointerCoordinates.x - customBoardDrag.pointerOffsetX}px, ${pointerCoordinates.y - customBoardDrag.pointerOffsetY}px, 0)`;
  }

  function updateCustomBoardDragPointer(pointerCoordinates: { x: number; y: number }) {
    dragPointerCoordsRef.current = pointerCoordinates;
    syncCustomBoardOverlayPosition();

    if (!isDragGapSuppressed) {
      scheduleBoardInsertRefresh();
    }
  }

  function scheduleBoardInsertRefresh() {
    if (boardInsertRefreshFrameRef.current) {
      return;
    }

    boardInsertRefreshFrameRef.current = window.requestAnimationFrame(() => {
      boardInsertRefreshFrameRef.current = null;
      refreshBoardInsertTargetFromPointer();
    });
  }

  function prepareBoardDropViewportRestore(
    activeId: string,
    target: { columnId: string; insertIndex: number } | null,
  ) {
    pendingBoardDropViewportRestoreRef.current = null;

    if (!target || typeof document === "undefined") {
      return;
    }

    const scrollContainer = document.querySelector<HTMLElement>(
      `[data-column-scroll-id="${target.columnId}"]`,
    );
    const insertGap = document.querySelector<HTMLElement>(
      `[data-insert-drop-id="${makeInsertDropId(target.columnId, target.insertIndex)}"]`,
    );

    if (!scrollContainer || !insertGap) {
      return;
    }

    const scrollRect = scrollContainer.getBoundingClientRect();
    const gapRect = insertGap.getBoundingClientRect();

    pendingBoardDropViewportRestoreRef.current = {
      columnId: target.columnId,
      entryId: activeId,
      gapTop: gapRect.top - scrollRect.top,
    };
  }

  function beginCustomBoardDrag(pending: NonNullable<typeof pendingBoardDragRef.current>) {
    pending.activated = true;
    dragPointerCoordsRef.current = {
      x: pending.latestX,
      y: pending.latestY,
    };
    setDragPointerKind(pending.pointerType === "mouse" ? "mouse" : "touch");
    setIsCardDragging(true);
    beginDesktopAddCardCooldown();
    setActiveDragEntryId(pending.entryId);
    setCustomBoardDrag({
      entryId: pending.entryId,
      sourceColumnId: pending.columnId,
      sourceIndex: pending.sourceIndex,
      pointerOffsetX: pending.latestX - pending.rect.left,
      pointerOffsetY: pending.latestY - pending.rect.top,
      width: pending.rect.width,
    });
    applyActiveBoardInsertTarget(
      {
        columnId: pending.columnId,
        insertIndex: pending.sourceIndex,
      },
      { syncVisualState: true },
    );
    window.requestAnimationFrame(() => {
      syncCustomBoardOverlayPosition();
    });
  }

  function commitBoardDrop(
    activeId: string,
    target: { columnId: string; insertIndex: number } | null,
  ) {
    if (filtering || !target) {
      return;
    }

    const sourceColumnId = findColumnIdForEntry(activeId);
    const overColumnId = target.columnId;

    if (!sourceColumnId || !overColumnId) {
      return;
    }

    const sourceCards = cardsByColumn[sourceColumnId] ?? [];
    const destinationCards = cardsByColumn[overColumnId] ?? [];
    const sourceColumn = columns.find((column) => column.id === sourceColumnId);
    const destinationColumn = columns.find((column) => column.id === overColumnId);
    const sourceIndex = sourceCards.findIndex((card) => card.entryId === activeId);

    if (sourceIndex < 0) {
      return;
    }

    const movedCard = sourceCards[sourceIndex];
    const destinationIndex = target.insertIndex;

    if (sourceColumnId === overColumnId) {
      if (sourceColumn && isColumnAutoSorted(sourceColumn)) {
        return;
      }

      if (destinationIndex === sourceIndex) {
        return;
      }

      pushBoardHistorySnapshot(null, `moving '${movedCard.title}'`);
      skipNextHistoryRef.current = true;
      const reorderedCards = [...sourceCards];
      const [removedCard] = reorderedCards.splice(sourceIndex, 1);
      reorderedCards.splice(destinationIndex, 0, removedCard);

      const nextState = {
        ...latestCardsByColumnRef.current,
        [sourceColumnId]: reorderedCards,
      };
      setCardsByColumn((current) => ({
        ...current,
        [sourceColumnId]: reorderedCards,
      }));
      latestCardsByColumnRef.current = nextState;
      queuePersistBoardState({
        cardsByColumn: nextState,
      });
      return;
    }

    if (destinationColumn?.mirrorsEntireBoard && !movedCard.mirroredFromEntryId) {
      return;
    }

    const nextSourceCards = sourceCards.filter((card) => card.entryId !== activeId);
    const nextDestinationCards = [...destinationCards];
    nextDestinationCards.splice(destinationIndex, 0, movedCard);
    const normalizedDestinationCards =
      destinationColumn ? applyColumnSortMode(destinationColumn, nextDestinationCards) : nextDestinationCards;

    pushBoardHistorySnapshot(null, `moving '${movedCard.title}'`);
    skipNextHistoryRef.current = true;
    const nextState = syncBoardMirrorColumns(
      columns,
      reconcileMirrorForMove(
        {
          ...cardsByColumn,
          [sourceColumnId]: nextSourceCards,
          [overColumnId]: normalizedDestinationCards,
        },
        movedCard,
        sourceColumnId,
        overColumnId,
      ),
    );

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function finishCustomBoardDrag(commitDrop: boolean) {
    const currentDrag = customBoardDrag;
    const currentTarget = lastBoardInsertTargetRef.current;

    clearPendingBoardDrag();
    if (boardInsertRefreshFrameRef.current) {
      window.cancelAnimationFrame(boardInsertRefreshFrameRef.current);
      boardInsertRefreshFrameRef.current = null;
    }
    setIsCardDragging(false);
    setIsDragGapSuppressed(false);
    endDesktopAddCardCooldownWithDelay();
    setDragPointerKind(null);
    dragPointerCoordsRef.current = null;
    lastBoardInsertTargetRef.current = null;
    setActiveBoardInsertTarget(null);
    setCustomBoardDrag(null);
    setActiveDragEntryId(null);
    suppressBoardCardClickUntilRef.current = window.performance.now() + 250;

    if (commitDrop && currentDrag) {
      prepareBoardDropViewportRestore(currentDrag.entryId, currentTarget);
      commitBoardDrop(currentDrag.entryId, currentTarget);
    }
  }

  function startPendingBoardDrag(
    entryId: string,
    columnId: string,
    sourceIndex: number,
    event: React.PointerEvent<HTMLElement>,
  ) {
    if (activeBoardLayout !== "board" || filtering || event.button === 2) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    clearPendingBoardDrag();
    dragPointerCoordsRef.current = {
      x: event.clientX,
      y: event.clientY,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore pointer-capture failures on browsers that reject touch capture here.
      }
    }

    const pointerType = (event.pointerType || "mouse") as "mouse" | "touch" | "pen";
    const pendingDrag = {
      entryId,
      columnId,
      sourceIndex,
      pointerId: event.pointerId,
      pointerType,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      rect,
      longPressTimeout: null as number | null,
      activated: false,
    };

    if (pointerType === "touch") {
      pendingDrag.longPressTimeout = window.setTimeout(() => {
        const latestPending = pendingBoardDragRef.current;
        if (
          latestPending &&
          latestPending.entryId === entryId &&
          latestPending.pointerId === event.pointerId &&
          !latestPending.activated
        ) {
          beginCustomBoardDrag(latestPending);
        }
      }, 160);
    }

    pendingBoardDragRef.current = pendingDrag;
  }

  function captureDragPointer(event: Event) {
    if (event instanceof MouseEvent) {
      dragPointerCoordsRef.current = {
        x: event.clientX,
        y: event.clientY,
      };
      setDragPointerKind("mouse");
      return;
    }

    if (event instanceof TouchEvent) {
      const touch = event.touches[0] ?? event.changedTouches[0];
      if (touch) {
        dragPointerCoordsRef.current = {
          x: touch.clientX,
          y: touch.clientY,
        };
      }
      setDragPointerKind("touch");
    }
  }

  function setPendingHistoryLabel(label: string) {
    pendingHistoryLabelRef.current = label;
  }

  function pushBoardHistorySnapshot(snapshot?: BoardSnapshot | null, label = "latest change") {
    const currentSnapshot =
      snapshot ??
      previousSnapshotRef.current ?? {
        columns: latestColumnsRef.current,
        cardsByColumn: latestCardsByColumnRef.current,
      };

    setHistory((current) => [
      ...current.slice(-19),
      {
        label,
        snapshot: currentSnapshot,
      },
    ]);
    previousSnapshotRef.current = currentSnapshot;
    pendingHistoryLabelRef.current = null;
  }

  function suppressDragGapsTemporarily() {
    if (dragGapSuppressTimeoutRef.current) {
      return;
    }

    setIsDragGapSuppressed(true);
    dragGapSuppressTimeoutRef.current = window.setTimeout(() => {
      setIsDragGapSuppressed(false);
      dragGapSuppressTimeoutRef.current = null;
    }, 2000);
  }

  function refreshBoardInsertTargetFromPointer() {
    const pointerCoordinates = dragPointerCoordsRef.current;

    if (!pointerCoordinates || activeBoardLayout !== "board" || isDragGapSuppressed) {
      return;
    }

    applyActiveBoardInsertTarget(resolveBoardInsertTarget(pointerCoordinates), {
      syncVisualState: true,
    });
  }

  function beginDesktopAddCardCooldown() {
    if (isMobileViewport) {
      return;
    }

    if (desktopAddCardCooldownTimeoutRef.current) {
      window.clearTimeout(desktopAddCardCooldownTimeoutRef.current);
      desktopAddCardCooldownTimeoutRef.current = null;
    }

    setIsDesktopAddCardCooldownActive(true);
  }

  function endDesktopAddCardCooldownWithDelay() {
    if (isMobileViewport) {
      setIsDesktopAddCardCooldownActive(false);
      return;
    }

    if (desktopAddCardCooldownTimeoutRef.current) {
      window.clearTimeout(desktopAddCardCooldownTimeoutRef.current);
    }

    desktopAddCardCooldownTimeoutRef.current = window.setTimeout(() => {
      setIsDesktopAddCardCooldownActive(false);
      desktopAddCardCooldownTimeoutRef.current = null;
    }, 1000);
  }

  function resolveBoardInsertTarget(pointerCoordinates: { x: number; y: number }) {
    if (typeof document === "undefined") {
      return null;
    }

    const pointerX = pointerCoordinates.x;
    const pointerY = pointerCoordinates.y;
    const elementsAtPoint = document.elementsFromPoint(
      pointerX,
      pointerY,
    );
    const columnElement = elementsAtPoint
      .map((element) => element.closest("[data-column-id]"))
      .find(Boolean) as HTMLElement | null;

    const columnId = columnElement?.dataset.columnId;

    if (!columnId) {
      const fallbackTarget = lastBoardInsertTargetRef.current;

      if (!fallbackTarget) {
        return null;
      }

      const fallbackScrollContainer = document.querySelector<HTMLElement>(
        `[data-column-scroll-id="${fallbackTarget.columnId}"]`,
      );

      if (!fallbackScrollContainer) {
        lastBoardInsertTargetRef.current = null;
        return null;
      }

      const fallbackRect = fallbackScrollContainer.getBoundingClientRect();
      if (
        pointerX >= fallbackRect.left &&
        pointerX <= fallbackRect.right &&
        pointerY >= fallbackRect.top - 64 &&
        pointerY <= fallbackRect.bottom + 220
      ) {
        return fallbackTarget;
      }

      return null;
    }

    const scrollContainer =
      ((elementsAtPoint
        .map((element) => element.closest("[data-column-scroll-id]"))
        .find(
          (element) =>
            element instanceof HTMLElement &&
            element.dataset.columnScrollId === columnId,
        ) as HTMLElement | null) ??
        document.querySelector<HTMLElement>(`[data-column-scroll-id="${columnId}"]`));

    if (!scrollContainer) {
      return null;
    }

    const scrollRect = scrollContainer.getBoundingClientRect();
    if (
      pointerX < scrollRect.left ||
      pointerX > scrollRect.right ||
      pointerY < scrollRect.top - 64 ||
      pointerY > scrollRect.bottom + 220
    ) {
      return null;
    }

    const activeColumnCards = (cardsByColumn[columnId] ?? []).filter(
      (card) => card.entryId !== activeDragEntryId,
    );
    const hoveredCardElement = elementsAtPoint
      .map((element) => element.closest("[data-card-entry-id]"))
      .find(
        (element) =>
          element instanceof HTMLElement &&
          element.dataset.cardEntryId !== activeDragEntryId,
      ) as HTMLElement | null;

    if (hoveredCardElement?.dataset.cardEntryId) {
      const hoveredIndex = activeColumnCards.findIndex(
        (card) => card.entryId === hoveredCardElement.dataset.cardEntryId,
      );

      if (hoveredIndex >= 0) {
        const rect = hoveredCardElement.getBoundingClientRect();
        const upperZoneBoundary = rect.top + rect.height / 2;

        return {
          columnId,
          insertIndex: pointerY < upperZoneBoundary ? hoveredIndex : hoveredIndex + 1,
        };
      }
    }

    const directInsertTarget = elementsAtPoint
      .map((element) => element.closest("[data-insert-drop-id]"))
      .find(Boolean) as HTMLElement | null;
    const directInsertId = directInsertTarget?.dataset.insertDropId;

    if (directInsertId) {
      const parsedDirectTarget = parseDropTargetId(directInsertId);

      if (parsedDirectTarget?.columnId === columnId) {
        return parsedDirectTarget;
      }
    }

    const cardElements = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>("[data-card-entry-id]"),
    ).filter((element) => {
      if (element.dataset.cardEntryId === activeDragEntryId) {
        return false;
      }

      return element.getBoundingClientRect().height > 8;
    });

    if (cardElements.length === 0) {
      return { columnId, insertIndex: 0 };
    }

    const firstRect = cardElements[0].getBoundingClientRect();
    if (pointerY <= firstRect.top) {
      return { columnId, insertIndex: 0 };
    }

    const lastRect = cardElements[cardElements.length - 1].getBoundingClientRect();
    if (pointerY >= lastRect.bottom) {
      return { columnId, insertIndex: cardElements.length };
    }

    let insertIndex = cardElements.length;

    for (const [index, element] of cardElements.entries()) {
      const rect = element.getBoundingClientRect();
      const upperZoneBoundary = rect.top + rect.height / 2;

      if (pointerY < upperZoneBoundary) {
        insertIndex = index;
        break;
      }

      if (pointerY <= rect.bottom) {
        insertIndex = index + 1;
        break;
      }

      if (pointerY < rect.top) {
        insertIndex = index;
        break;
      }
    }

    return { columnId, insertIndex };
  }

  function applyActiveBoardInsertTarget(
    target: { columnId: string; insertIndex: number } | null,
    options?: { syncVisualState?: boolean },
  ) {
    if (!target) {
      lastBoardInsertTargetRef.current = null;
      if (options?.syncVisualState) {
        setActiveBoardInsertTarget(null);
      }
      return;
    }

    lastBoardInsertTargetRef.current = target;
    if (options?.syncVisualState) {
      setActiveBoardInsertTarget((current) =>
        current?.columnId === target.columnId && current.insertIndex === target.insertIndex
          ? current
          : target,
      );
    }
  }

  function getBoardInsertCollision(
    pointerCoordinates: { x: number; y: number },
    droppableContainers: Array<{ id: string | number }>,
  ) {
    const insertTarget = resolveBoardInsertTarget(pointerCoordinates);

    if (!insertTarget) {
      applyActiveBoardInsertTarget(null);
      return null;
    }

    const targetId = makeInsertDropId(insertTarget.columnId, insertTarget.insertIndex);
    const droppableContainer = droppableContainers.find(
      (container) => String(container.id) === targetId,
    );

    if (!droppableContainer) {
      applyActiveBoardInsertTarget(insertTarget);
      return null;
    }

    applyActiveBoardInsertTarget(insertTarget);

    return [
      {
        id: droppableContainer.id,
        data: {
          droppableContainer,
          value: 1,
        },
      },
    ];
  }

  function resolveTierListInsertTarget(pointerCoordinates: { x: number; y: number }) {
    if (typeof document === "undefined") {
      return null;
    }

    const elementsAtPoint = document.elementsFromPoint(pointerCoordinates.x, pointerCoordinates.y);
    const rowLane = elementsAtPoint
      .map((element) => element.closest("[data-column-scroll-id]"))
      .find(Boolean) as HTMLElement | null;
    const rowId = rowLane?.dataset.columnScrollId;

    if (!rowId) {
      return null;
    }

    const directInsertTarget = elementsAtPoint
      .map((element) => element.closest("[data-insert-drop-id]"))
      .find(Boolean) as HTMLElement | null;
    const directInsertId = directInsertTarget?.dataset.insertDropId;

    if (directInsertId) {
      const parsedDirectTarget = parseDropTargetId(directInsertId);

      if (parsedDirectTarget?.columnId === rowId) {
        return parsedDirectTarget;
      }
    }

    const cardElements = Array.from(
      rowLane.querySelectorAll<HTMLElement>("[data-card-entry-id]"),
    ).filter((element) => element.getBoundingClientRect().width > 8);

    if (cardElements.length === 0) {
      return { columnId: rowId, insertIndex: 0 };
    }

    const hoveredCardElement = elementsAtPoint
      .map((element) => element.closest("[data-card-entry-id]"))
      .find(
        (element) =>
          element instanceof HTMLElement &&
          rowLane.contains(element),
      ) as HTMLElement | null;

    if (hoveredCardElement?.dataset.cardEntryId) {
      const hoveredIndex = cardElements.findIndex(
        (element) => element.dataset.cardEntryId === hoveredCardElement.dataset.cardEntryId,
      );

      if (hoveredIndex >= 0) {
        const rect = hoveredCardElement.getBoundingClientRect();
        return {
          columnId: rowId,
          insertIndex:
            pointerCoordinates.x < rect.left + rect.width / 2 ? hoveredIndex : hoveredIndex + 1,
        };
      }
    }

    const firstRect = cardElements[0].getBoundingClientRect();
    if (
      pointerCoordinates.y < firstRect.top ||
      (pointerCoordinates.y <= firstRect.bottom && pointerCoordinates.x < firstRect.left)
    ) {
      return { columnId: rowId, insertIndex: 0 };
    }

    const lastRect = cardElements[cardElements.length - 1].getBoundingClientRect();
    if (
      pointerCoordinates.y > lastRect.bottom ||
      (pointerCoordinates.y >= lastRect.top && pointerCoordinates.x > lastRect.right)
    ) {
      return { columnId: rowId, insertIndex: cardElements.length };
    }

    for (const [index, element] of cardElements.entries()) {
      const rect = element.getBoundingClientRect();
      if (pointerCoordinates.y < rect.top) {
        return { columnId: rowId, insertIndex: index };
      }

      if (pointerCoordinates.y <= rect.bottom) {
        return {
          columnId: rowId,
          insertIndex:
            pointerCoordinates.x < rect.left + rect.width / 2 ? index : index + 1,
        };
      }
    }

    return { columnId: rowId, insertIndex: cardElements.length };
  }

  function getTierListInsertCollision(
    pointerCoordinates: { x: number; y: number },
    droppableContainers: Array<{ id: string | number }>,
  ) {
    const insertTarget = resolveTierListInsertTarget(pointerCoordinates);

    if (!insertTarget) {
      return null;
    }

    const targetId = makeInsertDropId(insertTarget.columnId, insertTarget.insertIndex);
    const droppableContainer = droppableContainers.find(
      (container) => String(container.id) === targetId,
    );

    if (!droppableContainer) {
      return null;
    }

    return [
      {
        id: droppableContainer.id,
        data: {
          droppableContainer,
          value: 1,
        },
      },
    ];
  }

  function removeMirroredCard(
    nextState: Record<string, CardEntry[]>,
    sourceEntryId: string,
    targetColumnId?: string,
  ) {
    if (!targetColumnId) {
      return nextState;
    }

    return {
      ...nextState,
      [targetColumnId]: (nextState[targetColumnId] ?? []).filter(
        (card) => card.mirroredFromEntryId !== sourceEntryId,
      ),
    };
  }

  function addMirroredCard(
    nextState: Record<string, CardEntry[]>,
    sourceCard: CardEntry,
    targetColumnId?: string,
  ) {
    if (!targetColumnId) {
      return nextState;
    }

    const targetCards = nextState[targetColumnId] ?? [];
    const existingMirrorIndex = targetCards.findIndex(
      (card) =>
        card.mirroredFromEntryId === sourceCard.entryId ||
        card.itemId === sourceCard.itemId,
    );

    if (existingMirrorIndex >= 0) {
      const nextTargetCards = [...targetCards];
      nextTargetCards[existingMirrorIndex] = {
        ...sourceCard,
        entryId: nextTargetCards[existingMirrorIndex].entryId,
        mirroredFromEntryId: sourceCard.entryId,
      };

      return {
        ...nextState,
        [targetColumnId]: nextTargetCards,
      };
    }

    const mirroredCard: CardEntry = {
      ...sourceCard,
      entryId: makeId("mirror"),
      mirroredFromEntryId: sourceCard.entryId,
    };

    return {
      ...nextState,
      [targetColumnId]: [mirroredCard, ...targetCards],
    };
  }

  function reconcileMirrorForMove(
    nextState: Record<string, CardEntry[]>,
    movedCard: CardEntry,
    sourceColumnId: string,
    destinationColumnId: string,
  ) {
    const sourceColumn = columns.find((column) => column.id === sourceColumnId);
    const destinationColumn = columns.find(
      (column) => column.id === destinationColumnId,
    );
    const sourceMirrorTargetId = sourceColumn?.autoMirrorToColumnId;
    const destinationMirrorTargetId = destinationColumn?.autoMirrorToColumnId;

    let updatedState = nextState;

    if (sourceMirrorTargetId && sourceMirrorTargetId !== destinationMirrorTargetId) {
      updatedState = removeMirroredCard(
        updatedState,
        movedCard.entryId,
        sourceMirrorTargetId,
      );
    }

    if (destinationMirrorTargetId && destinationMirrorTargetId !== sourceMirrorTargetId) {
      updatedState = addMirroredCard(
        updatedState,
        movedCard,
        destinationMirrorTargetId,
      );
    }

    return updatedState;
  }

  function updateCardsForItem(itemId: string, updater: (card: CardEntry) => CardEntry) {
    const nextState: Record<string, CardEntry[]> = {};

    for (const [columnId, cards] of Object.entries(latestCardsByColumnRef.current)) {
      const updatedCards = cards.map((card) =>
        card.itemId === itemId ? updater(card) : card,
      );
      const column = latestColumnsRef.current.find((item) => item.id === columnId);
      nextState[columnId] = column ? applyColumnSortMode(column, updatedCards) : updatedCards;
    }

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function linkMatchingMirrorCards(columnId: string) {
    const mirrorColumn = columns.find((column) => column.id === columnId);

    if (!mirrorColumn?.mirrorsEntireBoard) {
      return;
    }
    const mirrorCards = cardsByColumn[columnId] ?? [];
    const usedSourceEntryIds = new Set<string>();
    const suggestions: PendingMirrorLinkSuggestion[] = mirrorCards.flatMap((card) => {
      if (card.mirroredFromEntryId) {
        return [];
      }

      const normalizedTitle = normalizeTitleForComparison(card.title);

      if (!normalizedTitle) {
        return [];
      }

      for (const column of columns) {
        if (column.id === columnId || column.mirrorsEntireBoard) {
          continue;
        }

        const sourceCard = (cardsByColumn[column.id] ?? []).find(
          (candidate) =>
            !candidate.mirroredFromEntryId &&
            normalizeTitleForComparison(candidate.title) === normalizedTitle,
        );

        if (sourceCard && sourceCard.itemId !== card.itemId) {
          usedSourceEntryIds.add(sourceCard.entryId);
          return [
            {
              id: `${card.entryId}:${sourceCard.entryId}`,
              kind: "link" as const,
              mirrorColumnId: columnId,
              mirrorEntryId: card.entryId,
              mirrorTitle: card.title,
              sourceEntryId: sourceCard.entryId,
              sourceItemId: sourceCard.itemId,
              sourceCardTitle: sourceCard.title,
              sourceSeries: sourceCard.series,
              sourceImageUrl: sourceCard.imageUrl,
              sourceImageStoragePath: sourceCard.imageStoragePath,
              sourceReleaseYear: sourceCard.releaseYear,
              sourceNotes: sourceCard.notes,
              sourceCustomFieldValues: sourceCard.customFieldValues,
              sourceColumnTitle: column.title,
              enabled: true,
              rank: Math.max(1, mirrorCards.findIndex((mirrorCard) => mirrorCard.entryId === card.entryId) + 1),
            },
          ];
        }
      }

      return [];
    });

    const existingNormalizedMirrorTitles = new Set(
      mirrorCards.map((card) => normalizeTitleForComparison(card.title)).filter(Boolean),
    );

    for (const column of columns) {
      if (column.id === columnId || column.mirrorsEntireBoard || column.excludeFromBoardMirrors) {
        continue;
      }

      for (const sourceCard of cardsByColumn[column.id] ?? []) {
        if (sourceCard.mirroredFromEntryId || usedSourceEntryIds.has(sourceCard.entryId)) {
          continue;
        }

        const normalizedTitle = normalizeTitleForComparison(sourceCard.title);

        if (!normalizedTitle || existingNormalizedMirrorTitles.has(normalizedTitle)) {
          continue;
        }

        suggestions.push({
          id: `create:${sourceCard.entryId}`,
          kind: "create",
          mirrorColumnId: columnId,
          mirrorTitle: sourceCard.title,
          sourceEntryId: sourceCard.entryId,
          sourceItemId: sourceCard.itemId,
          sourceCardTitle: sourceCard.title,
          sourceSeries: sourceCard.series,
          sourceImageUrl: sourceCard.imageUrl,
          sourceImageStoragePath: sourceCard.imageStoragePath,
          sourceReleaseYear: sourceCard.releaseYear,
          sourceNotes: sourceCard.notes,
          sourceCustomFieldValues: sourceCard.customFieldValues,
          sourceColumnTitle: column.title,
          enabled: false,
          rank: 1,
        });
      }
    }

    setPendingMirrorLinkSuggestions(suggestions);

    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnMirrorMenuId(null);
  }

  function togglePendingMirrorLinkSuggestion(suggestionId: string) {
    setPendingMirrorLinkSuggestions((current) =>
      current?.map((suggestion) =>
        suggestion.id === suggestionId
          ? {
              ...suggestion,
              enabled: !suggestion.enabled,
            }
          : suggestion,
      ) ?? current,
    );
  }

  function applyPendingMirrorLinkSuggestions() {
    if (!pendingMirrorLinkSuggestions) {
      return;
    }

    const enabledSuggestions = pendingMirrorLinkSuggestions.filter((suggestion) => suggestion.enabled);

    if (enabledSuggestions.length === 0) {
      setPendingMirrorLinkSuggestions(null);
      return;
    }

    let nextCardsSnapshot: Record<string, CardEntry[]> | null = null;
    let nextColumnsSnapshot: ColumnDefinition[] | null = null;

    setColumns((current) => {
      const enabledSourceIdsByMirrorColumn = enabledSuggestions.reduce<Record<string, string[]>>((acc, suggestion) => {
        acc[suggestion.mirrorColumnId] = [...(acc[suggestion.mirrorColumnId] ?? []), suggestion.sourceItemId];
        return acc;
      }, {});
      const nextColumns = current.map((column) => {
        const sourceItemIds = enabledSourceIdsByMirrorColumn[column.id];

        if (!sourceItemIds?.length) {
          return column;
        }

        return {
          ...column,
          excludedMirrorItemIds: (column.excludedMirrorItemIds ?? []).filter(
            (itemId) => !sourceItemIds.includes(itemId),
          ),
        };
      });
      latestColumnsRef.current = nextColumns;
      nextColumnsSnapshot = nextColumns;
      return nextColumns;
    });

    setCardsByColumn((current) => {
      const nextState = { ...current };

      for (const [mirrorColumnId, columnSuggestions] of Object.entries(
        enabledSuggestions.reduce<Record<string, typeof enabledSuggestions>>((acc, suggestion) => {
          acc[suggestion.mirrorColumnId] = [...(acc[suggestion.mirrorColumnId] ?? []), suggestion];
          return acc;
        }, {}),
      )) {
        let mirrorCards = [...(nextState[mirrorColumnId] ?? [])];

        for (const suggestion of columnSuggestions.filter((item) => item.kind === "link")) {
          mirrorCards = mirrorCards.map((mirrorCard) =>
            mirrorCard.entryId === suggestion.mirrorEntryId
              ? {
                  ...mirrorCard,
                  itemId: suggestion.sourceItemId,
                  title: suggestion.sourceCardTitle,
                  imageUrl: suggestion.sourceImageUrl,
                  imageStoragePath: suggestion.sourceImageStoragePath,
                  series: suggestion.sourceSeries,
                  releaseYear: suggestion.sourceReleaseYear,
                  notes: suggestion.sourceNotes,
                  customFieldValues: suggestion.sourceCustomFieldValues,
                  mirroredFromEntryId: suggestion.sourceEntryId,
                }
              : mirrorCard,
          );
        }

        for (const suggestion of columnSuggestions
          .filter((item) => item.kind === "create")
          .sort((a, b) => a.rank - b.rank)) {
          const insertionIndex = Math.max(0, Math.min(mirrorCards.length, suggestion.rank - 1));
          mirrorCards.splice(insertionIndex, 0, {
            entryId: makeId("mirror"),
            itemId: suggestion.sourceItemId,
            title: suggestion.sourceCardTitle,
            imageUrl: suggestion.sourceImageUrl,
            imageStoragePath: suggestion.sourceImageStoragePath,
            series: suggestion.sourceSeries,
            releaseYear: suggestion.sourceReleaseYear,
            notes: suggestion.sourceNotes,
            customFieldValues: suggestion.sourceCustomFieldValues,
            mirroredFromEntryId: suggestion.sourceEntryId,
          });
        }

        nextState[mirrorColumnId] = mirrorCards;
      }

      const syncedNextState = syncBoardMirrorColumns(columns, nextState);
      latestCardsByColumnRef.current = syncedNextState;
      nextCardsSnapshot = syncedNextState;
      return syncedNextState;
    });

    setPendingMirrorLinkSuggestions(null);
    if (nextCardsSnapshot) {
      queuePersistBoardState({
        columns: nextColumnsSnapshot ?? undefined,
        cardsByColumn: nextCardsSnapshot,
      });
    }
  }

  function unlinkMirroredCard(entryId: string) {
    const columnId = findColumnIdForEntry(entryId);
    const column = columnId ? columns.find((item) => item.id === columnId) : null;
    const card = columnId ? (cardsByColumn[columnId] ?? []).find((item) => item.entryId === entryId) : null;

    if (!columnId || !column || !card) {
      return;
    }

    const nextItemId = makeId("item");
    let nextCardsSnapshot: Record<string, CardEntry[]> | null = null;
    let nextColumnsSnapshot: ColumnDefinition[] | null = null;

    setCardsByColumn((current) => {
      const nextState = {
        ...current,
        [columnId]: (current[columnId] ?? []).map((currentCard) =>
          currentCard.entryId === entryId
            ? {
                ...currentCard,
                itemId: nextItemId,
                mirroredFromEntryId: undefined,
              }
            : currentCard,
        ),
      };
      latestCardsByColumnRef.current = nextState;
      nextCardsSnapshot = nextState;
      return nextState;
    });

    setColumns((current) => {
      const shouldExcludeOriginal = Boolean(card.mirroredFromEntryId);
      const nextColumns = current.map((currentColumn) =>
        currentColumn.id === columnId && shouldExcludeOriginal
          ? {
              ...currentColumn,
              excludedMirrorItemIds: Array.from(
                new Set([...(currentColumn.excludedMirrorItemIds ?? []), card.itemId]),
              ),
            }
          : currentColumn,
      );
      latestColumnsRef.current = nextColumns;
      nextColumnsSnapshot = nextColumns;
      return nextColumns;
    });

    setEditingCardItemId(nextItemId);
    setEditingCardDraft((current) => (current ? { ...current } : current));
    queuePersistBoardState({
      columns: nextColumnsSnapshot ?? undefined,
      cardsByColumn: nextCardsSnapshot ?? undefined,
    });
  }

  function syncBoardMirrorColumns(
    currentColumns: ColumnDefinition[],
    currentCardsByColumn: Record<string, CardEntry[]>,
  ) {
    let didChange = false;
    const nextState = { ...currentCardsByColumn };
    const boardMirrorColumns = currentColumns.filter((column) => column.mirrorsEntireBoard);

    for (const mirrorColumn of boardMirrorColumns) {
      const existingMirrorCards = currentCardsByColumn[mirrorColumn.id] ?? [];
      const sourceCardsInOrder: CardEntry[] = [];

      for (const column of currentColumns) {
        if (column.id === mirrorColumn.id || column.mirrorsEntireBoard || column.excludeFromBoardMirrors) {
          continue;
        }

        for (const sourceCard of currentCardsByColumn[column.id] ?? []) {
          if (sourceCard.mirroredFromEntryId) {
            continue;
          }

          sourceCardsInOrder.push(sourceCard);
        }
      }

      const sourceById = new Map(sourceCardsInOrder.map((card) => [card.entryId, card]));
      const excludedMirrorItemIds = new Set(mirrorColumn.excludedMirrorItemIds ?? []);
      const syncedCards: CardEntry[] = [];
      const newMirrorCards: CardEntry[] = [];

      for (const existingMirror of existingMirrorCards) {
        const sourceId = existingMirror.mirroredFromEntryId;
        const linkedSource = sourceId ? sourceById.get(sourceId) : null;
        const matchedSource = linkedSource;

        if (matchedSource) {
          if (excludedMirrorItemIds.has(matchedSource.itemId)) {
            if (!sourceId) {
              syncedCards.push({
                ...existingMirror,
                mirroredFromEntryId: undefined,
              });
            }
            sourceById.delete(matchedSource.entryId);
            continue;
          }

          syncedCards.push({
            ...matchedSource,
            entryId: existingMirror.entryId,
            mirroredFromEntryId: matchedSource.entryId,
          });
          sourceById.delete(matchedSource.entryId);
          continue;
        }

        if (!sourceId) {
          syncedCards.push(existingMirror);
        }
      }

      for (const sourceCard of sourceCardsInOrder) {
        const normalizedTitle = normalizeTitleForComparison(sourceCard.title);

        if (
          excludedMirrorItemIds.has(sourceCard.itemId) ||
          !sourceById.has(sourceCard.entryId) ||
          existingMirrorCards.some(
            (card) =>
              card.mirroredFromEntryId === sourceCard.entryId ||
              card.itemId === sourceCard.itemId ||
              normalizeTitleForComparison(card.title) === normalizedTitle,
          )
        ) {
          continue;
        }

        newMirrorCards.push({
          ...sourceCard,
          entryId: makeId("mirror"),
          mirroredFromEntryId: sourceCard.entryId,
        });
      }

      const nextMirrorCards = [...newMirrorCards, ...syncedCards];

      const currentSerialized = JSON.stringify(existingMirrorCards);
      const nextSerialized = JSON.stringify(nextMirrorCards);

      if (currentSerialized !== nextSerialized) {
        nextState[mirrorColumn.id] = nextMirrorCards;
        didChange = true;
      }
    }

    return didChange ? nextState : currentCardsByColumn;
  }

  function handleDragEnd(event: DragEndEvent) {
    setIsCardDragging(false);
    setIsDragGapSuppressed(false);
    endDesktopAddCardCooldownWithDelay();
    setDragPointerKind(null);
    dragPointerCoordsRef.current = null;
    lastBoardInsertTargetRef.current = null;
    setActiveBoardInsertTarget(null);
    setActiveTierListInsertTarget(null);
    setActiveDragEntryId(null);

    if ((filtering && activeBoardLayout !== "tier-list") || !event.over) {
      return;
    }

    const activeId = String(event.active.id);
    const overId = String(event.over.id);

    if (activeBoardLayout === "tier-list") {
      const parsedDropTarget = parseDropTargetId(overId);
      const sourceRowId = findTierListRowIdForEntry(activeId, normalizedTierListView);
      const overRowId = parsedDropTarget
        ? parsedDropTarget.columnId
        : normalizedTierListView.rows.some((row) => row.id === overId)
          ? overId
          : findTierListRowIdForEntry(overId, normalizedTierListView);

      if (!sourceRowId || !overRowId) {
        return;
      }

      const sourceEntryIds = normalizedTierListView.entryIdsByRow[sourceRowId] ?? [];
      const destinationEntryIds = normalizedTierListView.entryIdsByRow[overRowId] ?? [];
      const sourceIndex = sourceEntryIds.findIndex((entryId) => entryId === activeId);

      if (sourceIndex < 0) {
        return;
      }

      let destinationIndex = destinationEntryIds.length;

      if (parsedDropTarget) {
        if (filtering) {
          const destinationFullCards = destinationEntryIds
            .map((entryId) => tierListCardsByEntryId.get(entryId))
            .filter((card): card is CardEntry => Boolean(card));
          const destinationVisibleCards = filterCards(destinationFullCards, effectiveSearchTerm, seriesFilter);
          destinationIndex = getFullInsertIndexFromVisibleCards(
            destinationFullCards,
            destinationVisibleCards,
            parsedDropTarget.insertIndex,
          );
        } else {
          destinationIndex = parsedDropTarget.insertIndex;
        }
      } else if (normalizedTierListView.rows.some((row) => row.id === overId)) {
        destinationIndex = destinationEntryIds.length;
      } else {
        const overIndex = destinationEntryIds.findIndex((entryId) => entryId === overId);

        if (overIndex >= 0) {
          destinationIndex =
            sourceRowId === overRowId && sourceIndex < overIndex ? overIndex + 1 : overIndex;
        }
      }

      const nextEntryIdsByRow = Object.fromEntries(
        normalizedTierListView.rows.map((row) => [
          row.id,
          [...(normalizedTierListView.entryIdsByRow[row.id] ?? [])],
        ]),
      ) as Record<string, string[]>;

      if (sourceRowId === overRowId) {
        const adjustedDestinationIndex =
          sourceIndex < destinationIndex ? destinationIndex - 1 : destinationIndex;

        if (adjustedDestinationIndex === sourceIndex) {
          return;
        }

        const reorderedEntryIds = [...sourceEntryIds];
        const [removedEntryId] = reorderedEntryIds.splice(sourceIndex, 1);
        reorderedEntryIds.splice(adjustedDestinationIndex, 0, removedEntryId);
        nextEntryIdsByRow[sourceRowId] = reorderedEntryIds;
      } else {
        const nextSourceEntryIds = [...sourceEntryIds];
        const [movedEntryId] = nextSourceEntryIds.splice(sourceIndex, 1);
        const nextDestinationEntryIds = [...destinationEntryIds];
        nextDestinationEntryIds.splice(destinationIndex, 0, movedEntryId);
        nextEntryIdsByRow[sourceRowId] = nextSourceEntryIds;
        nextEntryIdsByRow[overRowId] = nextDestinationEntryIds;
      }

      updateActiveTierListView((current) => ({
        ...current,
        entryIdsByRow: nextEntryIdsByRow,
      }));
      return;
    }

    const parsedDropTarget = parseDropTargetId(overId) ?? lastBoardInsertTargetRef.current;
    const sourceColumnId = findColumnIdForEntry(activeId);
    const overColumnId = parsedDropTarget
      ? parsedDropTarget.columnId
      : columns.some((column) => column.id === overId)
        ? overId
        : findColumnIdForEntry(overId);

    if (!sourceColumnId || !overColumnId) {
      return;
    }

    const sourceCards = cardsByColumn[sourceColumnId] ?? [];
    const destinationCards = cardsByColumn[overColumnId] ?? [];
    const sourceColumn = columns.find((column) => column.id === sourceColumnId);
    const destinationColumn = columns.find((column) => column.id === overColumnId);
    const sourceIndex = sourceCards.findIndex((card) => card.entryId === activeId);

    if (sourceIndex < 0) {
      return;
    }

    const movedCard = sourceCards[sourceIndex];
    let destinationIndex = destinationCards.length;

    if (parsedDropTarget) {
      destinationIndex = parsedDropTarget.insertIndex;
    } else if (columns.some((column) => column.id === overId)) {
      destinationIndex = destinationCards.length;
    } else {
      const overIndex = destinationCards.findIndex((card) => card.entryId === overId);

      if (overIndex >= 0) {
        destinationIndex =
          sourceColumnId === overColumnId && sourceIndex < overIndex ? overIndex + 1 : overIndex;
      }
    }

    if (sourceColumnId === overColumnId) {
      if (sourceColumn && isColumnAutoSorted(sourceColumn)) {
        return;
      }

      const adjustedDestinationIndex = parsedDropTarget
        ? destinationIndex
        : sourceIndex < destinationIndex
          ? destinationIndex - 1
          : destinationIndex;

      if (adjustedDestinationIndex === sourceIndex) {
        return;
      }

      pushBoardHistorySnapshot(null, `moving '${movedCard.title}'`);
      skipNextHistoryRef.current = true;
      const reorderedCards = [...sourceCards];
      const [removedCard] = reorderedCards.splice(sourceIndex, 1);
      reorderedCards.splice(adjustedDestinationIndex, 0, removedCard);

      const nextState = {
        ...latestCardsByColumnRef.current,
        [sourceColumnId]: reorderedCards,
      };
      setCardsByColumn((current) => ({
        ...current,
        [sourceColumnId]: reorderedCards,
      }));
      latestCardsByColumnRef.current = nextState;
      queuePersistBoardState({
        cardsByColumn: nextState,
      });

      return;
    }

    const nextSourceCards = sourceCards.filter((card) => card.entryId !== activeId);
    const nextDestinationCards = [...destinationCards];

    if (destinationColumn?.mirrorsEntireBoard && !movedCard.mirroredFromEntryId) {
      return;
    }

    pushBoardHistorySnapshot(null, `moving '${movedCard.title}'`);
    skipNextHistoryRef.current = true;
    nextDestinationCards.splice(destinationIndex, 0, movedCard);
    const normalizedDestinationCards =
      destinationColumn ? applyColumnSortMode(destinationColumn, nextDestinationCards) : nextDestinationCards;

    const nextState = syncBoardMirrorColumns(
      columns,
      reconcileMirrorForMove(
      {
        ...cardsByColumn,
        [sourceColumnId]: nextSourceCards,
        [overColumnId]: normalizedDestinationCards,
      },
      movedCard,
      sourceColumnId,
      overColumnId,
      ),
    );

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function handleDraftSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!addCardTarget || isUploadingArtwork) {
      return;
    }

    const formData = new FormData(event.currentTarget);
    const title = String(formData.get("title") ?? draft.title).trim() || `Untitled ${boardVocabulary.singular}`;
    const series = String(formData.get("series") ?? draft.series).trim();
    const imageUrl = draft.imageUrl.trim();
    const mobileBoardImageUrl = String(formData.get("mobileBoardImageUrl") ?? draft.mobileBoardImageUrl).trim();
    const mobileTierListImageUrl = draft.mobileTierListImageUrl.trim();
    const notes = String(formData.get("notes") ?? draft.notes).trim();
    const releaseYear = String(formData.get("releaseYear") ?? draft.releaseYear).trim();
    const columnId = String(formData.get("columnId") ?? draft.columnId).trim();
    const newColumnTitle = String(formData.get("newColumnTitle") ?? draft.newColumnTitle).trim();
    const isTierListAdd = activeBoardLayout === "tier-list" && Boolean(addCardTarget.tierRowId);
    const selectedColumnId =
      isTierListAdd
        ? addCardTarget.columnId
        : columnId === NEW_COLUMN_OPTION
          ? ""
          : columnId || addCardTarget.columnId;
    const duplicate = selectedColumnId
      ? findDuplicateCard(title, selectedColumnId)
      : null;

    if (duplicate) {
      setDraftDuplicateAction({
        match: duplicate,
        title,
        imageUrl,
        mobileBoardImageUrl,
        mobileTierListImageUrl,
        series,
        releaseYear,
        notes,
        customFields: { ...draft.customFields },
      });
      return;
    }

    finalizeAddCard(
      title,
      series,
      imageUrl,
      mobileBoardImageUrl,
      mobileTierListImageUrl,
      notes,
      releaseYear,
      { ...draft.customFields },
      columnId,
      newColumnTitle,
    );
  }

  function finalizeAddCard(
    title: string,
    series: string,
    imageUrl: string,
    mobileBoardImageUrl: string,
    mobileTierListImageUrl: string,
    notes: string,
    releaseYear: string,
    customFieldValues: Record<string, string>,
    selectedColumnIdOverride?: string,
    newColumnTitleOverride?: string,
  ) {
    if (!addCardTarget) {
      return;
    }

    setPendingHistoryLabel(`added ${boardVocabulary.singular.toLowerCase()}`);

    let nextColumns = columns;
    const selectedColumnId = selectedColumnIdOverride ?? draft.columnId;
    const newColumnTitle = newColumnTitleOverride ?? draft.newColumnTitle;
    const shouldCloseMobileQuickAdd = isMobileQuickAddPanelOpen;
    const isTierListAdd = activeBoardLayout === "tier-list" && Boolean(addCardTarget.tierRowId);
    const selectedTierRowId =
      isTierListAdd
        ? selectedColumnId || addCardTarget.tierRowId || tierListPoolRowId
        : addCardTarget.tierRowId;
    let destinationColumnId = isTierListAdd
      ? addCardTarget.columnId
      : selectedColumnId || addCardTarget.columnId;
    let destinationInsertIndex = addCardTarget.insertIndex;
    let nextCardsByColumn = cardsByColumn;

    if (!isTierListAdd && selectedColumnId === NEW_COLUMN_OPTION) {
      const newColumn = createColumnDefinition(columns.length + 1, newColumnTitle);
      nextColumns = [...columns, newColumn];
      destinationColumnId = newColumn.id;
      destinationInsertIndex = 0;
      nextCardsByColumn = {
        ...cardsByColumn,
        [newColumn.id]: [],
      };
      latestColumnsRef.current = nextColumns;
      setColumns(nextColumns);
    } else if (!isTierListAdd && destinationColumnId !== addCardTarget.columnId) {
      destinationInsertIndex = shouldCloseMobileQuickAdd ? 0 : (nextCardsByColumn[destinationColumnId] ?? []).length;
    }

    const itemId = makeId("item");
    const newCard: CardEntry = {
      entryId: makeId("entry"),
      addedAt: new Date().toISOString(),
      itemId,
      title,
      upNext: draft.upNext || undefined,
      imageUrl,
      imageStoragePath: draft.imageStoragePath,
      mobileBoardImageUrl: mobileBoardImageUrl || undefined,
      mobileTierListImageUrl: mobileTierListImageUrl || undefined,
      series,
      releaseYear: releaseYear || undefined,
      notes: notes || undefined,
      customFieldValues: Object.fromEntries(
        Object.entries(customFieldValues).filter(([, value]) => value.trim().length > 0),
      ),
    };

    const column = nextColumns.find((item) => item.id === destinationColumnId);
    const destinationCards = nextCardsByColumn[destinationColumnId] ?? [];
    const nextDestinationCards = [...destinationCards];

    if (column && isColumnAutoSorted(column)) {
      nextDestinationCards.push(newCard);
    } else {
      nextDestinationCards.splice(destinationInsertIndex, 0, newCard);
    }

    let nextState = {
      ...nextCardsByColumn,
      [destinationColumnId]: column ? applyColumnSortMode(column, nextDestinationCards) : nextDestinationCards,
    };

    if (column?.autoMirrorToColumnId) {
      nextState = addMirroredCard(nextState, newCard, column.autoMirrorToColumnId);
    }

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    setDraft(initialDraft);
    setAddCardTarget(null);
    setDraftDuplicateAction(null);
    if (selectedTierRowId) {
      updateActiveTierListView((current) => {
        const nextEntryIdsByRow = { ...current.entryIdsByRow };
        const targetRowId = selectedTierRowId;
        const targetInsertIndex = Math.max(
          0,
          Math.min(
            nextEntryIdsByRow[targetRowId]?.length ?? 0,
            shouldCloseMobileQuickAdd
              ? 0
              : addCardTarget.tierInsertIndex ?? nextEntryIdsByRow[targetRowId]?.length ?? 0,
          ),
        );

        for (const row of current.rows) {
          nextEntryIdsByRow[row.id] = (nextEntryIdsByRow[row.id] ?? []).filter(
            (entryId) => entryId !== newCard.entryId,
          );
        }

        const targetRowEntryIds = [...(nextEntryIdsByRow[targetRowId] ?? [])];
        targetRowEntryIds.splice(targetInsertIndex, 0, newCard.entryId);
        nextEntryIdsByRow[targetRowId] = targetRowEntryIds;

        return {
          ...current,
          entryIdsByRow: nextEntryIdsByRow,
        };
      }, activeBoardLayout);
    }
    void persistBoardState({
      columns: nextColumns,
      cardsByColumn: nextState,
    });
    queuePersistBoardState({
      columns: nextColumns,
      cardsByColumn: nextState,
    });

    if (shouldCloseMobileQuickAdd) {
      resetMobileActionPanels();
      setIsMobileActionsOpen(false);
    }
  }

  function openAddGameModal(columnId: string, insertIndex: number) {
    setArtworkPasteError(null);
    const isTierListTarget =
      activeBoardLayout === "tier-list" &&
      normalizedTierListView.rows.some((row) => row.id === columnId);
    const fallbackColumnId = defaultAddCardColumnId;
    const targetColumnId = isTierListTarget ? fallbackColumnId : columnId;

    if (targetColumnId) {
      setMobileFocusedColumnId(targetColumnId);
    }
    setDraft({
      ...initialDraft,
      columnId: isTierListTarget ? columnId : targetColumnId,
    });
    setAddCardTarget(
      isTierListTarget
        ? {
            columnId: targetColumnId,
            insertIndex: (cardsByColumn[targetColumnId] ?? []).length,
            tierRowId: columnId,
            tierInsertIndex: insertIndex,
          }
        : { columnId, insertIndex },
    );
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setDraftDuplicateAction(null);
  }

  function closeAddGameModal() {
    setArtworkPasteError(null);
    setIsMobileQuickAddPanelOpen(false);
    setMobileQuickAddArtworkMenuField(null);
    setAddCardTarget(null);
    setDraft(initialDraft);
    setDraftDuplicateAction(null);
    setArtworkPicker(null);
    setIsAddFieldSettingsOpen(false);
  }

  function resetMobileActionPanels() {
    setIsMobileSearchMenuOpen(false);
    setIsCustomizationMenuOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsTransferMenuOpen(false);
    setIsMobileQuickAddPanelOpen(false);
    setIsMobileQuickSharePanelOpen(false);
    setMobileQuickAddArtworkMenuField(null);
  }

  function closeMobileActionsMenu() {
    mobileActionsCloseLockUntilRef.current = Date.now() + 250;
    if (mobileActionsHeightUnlockTimeoutRef.current) {
      window.clearTimeout(mobileActionsHeightUnlockTimeoutRef.current);
    }
    mobileActionsHeightUnlockTimeoutRef.current = window.setTimeout(() => {
      isMobileActionsOpenRef.current = false;
      mobileActionsHeightUnlockTimeoutRef.current = null;
    }, 280);
    if (isMobileQuickAddPanelOpen) {
      setAddCardTarget(null);
      setDraft(initialDraft);
      setDraftDuplicateAction(null);
      setArtworkPicker(null);
      setIsAddFieldSettingsOpen(false);
    }
    resetMobileActionPanels();
    setIsMobileActionsOpen(false);
  }

  function commitMobileSearchInteraction(mode: "search" | "series") {
    setMobileFilterTrayMode(mode);
    setIsHeaderSeriesMenuOpen(false);
    if (mode === "search") {
      setDebouncedSearchTerm(searchTerm.trim());
    }
    closeMobileActionsMenu();
  }

  function getFocusedAddDestinationId() {
    if (typeof window === "undefined") {
      return getFocusedColumnIdFromLane(boardLaneRef.current);
    }

    const lane = boardLaneRef.current;
    const laneRect = lane?.getBoundingClientRect();
    const probeX = Math.round(window.innerWidth / 2);
    const probeYs = [
      Math.round(window.innerHeight * 0.45),
      Math.round(window.innerHeight * 0.55),
      Math.round(window.innerHeight * 0.35),
      laneRect ? Math.round(laneRect.top + laneRect.height / 2) : null,
    ].filter((value): value is number => value !== null);

    for (const probeY of probeYs) {
      const elements = document.elementsFromPoint(probeX, probeY);

      for (const element of elements) {
        const cardElement = element.closest<HTMLElement>("[data-card-entry-id]");
        const cardColumnId = cardElement?.dataset.cardEntryId
          ? findColumnIdForEntry(cardElement.dataset.cardEntryId)
          : null;

        if (cardColumnId) {
          return cardColumnId;
        }

        const scrollElement = element.closest<HTMLElement>("[data-column-scroll-id]");
        if (scrollElement?.dataset.columnScrollId) {
          return scrollElement.dataset.columnScrollId;
        }

        const columnElement = element.closest<HTMLElement>("[data-column-id]");
        if (columnElement?.dataset.columnId) {
          return columnElement.dataset.columnId;
        }
      }
    }

    return getFocusedColumnIdFromLane(lane);
  }

  function openMobileQuickAddPanel() {
    setArtworkPasteError(null);
    const focusedColumnId =
      getFocusedAddDestinationId() ||
      mobileFocusedColumnId ||
      defaultAddCardColumnId ||
      "";
    const isTierListQuickAdd =
      activeBoardLayout === "tier-list" &&
      normalizedTierListView.rows.some((row) => row.id === focusedColumnId);
    const targetTierRowId = isTierListQuickAdd ? focusedColumnId : null;
    const focusedBoardColumn = columns.find((column) => column.id === focusedColumnId && !column.mirrorsEntireBoard);
    const fallbackColumnId = focusedBoardColumn?.id || defaultAddCardColumnId;
    const selectedColumnId = isTierListQuickAdd
      ? targetTierRowId ?? tierListPoolRowId
      : fallbackColumnId || NEW_COLUMN_OPTION;
    const insertIndex = 0;

    setDraft({
      ...initialDraft,
      columnId: selectedColumnId,
    });
    setAddCardTarget(
      targetTierRowId
        ? {
            columnId: fallbackColumnId,
            insertIndex,
            tierRowId: targetTierRowId,
            tierInsertIndex: 0,
          }
        : {
            columnId: fallbackColumnId,
            insertIndex,
          },
    );
    setDraftDuplicateAction(null);
    setIsMobileSearchMenuOpen(false);
    setIsCustomizationMenuOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsTransferMenuOpen(false);
    setIsMobileQuickSharePanelOpen(false);
    setIsMobileQuickAddPanelOpen(true);
  }

  function handleDeleteCard(columnId: string, entryId: string) {
    const column = columns.find((item) => item.id === columnId);
    const card = cardsByColumn[columnId]?.find((item) => item.entryId === entryId);

    if (!card) {
      return;
    }

    if (column?.mirrorsEntireBoard && card.mirroredFromEntryId) {
      setPendingMirrorDelete({
        columnId,
        entryId,
        itemId: card.itemId,
        title: card.title,
        columnTitle: column.title,
      });
      return;
    }

    if (card.mirroredFromEntryId || column?.mirrorsEntireBoard) {
      setPendingHistoryLabel("deleted linked card");
      let nextStateSnapshot: Record<string, CardEntry[]> | null = null;

      setCardsByColumn((current) => {
        const nextState: Record<string, CardEntry[]> = {};

        for (const [currentColumnId, cards] of Object.entries(current)) {
          nextState[currentColumnId] = cards.filter((item) => item.itemId !== card.itemId);
        }

        latestCardsByColumnRef.current = nextState;
        nextStateSnapshot = nextState;
        return nextState;
      });
      setColumns((current) =>
        current.map((item) => ({
          ...item,
          excludedMirrorItemIds: (item.excludedMirrorItemIds ?? []).filter(
            (excludedItemId) => excludedItemId !== card.itemId,
          ),
        })),
      );
      setEditingCardId((current) => (current === entryId ? null : current));
      queuePersistBoardState(nextStateSnapshot ? { cardsByColumn: nextStateSnapshot } : undefined);
      return;
    }

    let nextState = {
      ...cardsByColumn,
      [columnId]: (cardsByColumn[columnId] ?? []).filter(
        (item) => item.entryId !== entryId,
      ),
    };

    setPendingHistoryLabel("deleted card");

    if (column?.autoMirrorToColumnId) {
      nextState = removeMirroredCard(nextState, entryId, column.autoMirrorToColumnId);
    }

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    setEditingCardId((current) => (current === entryId ? null : current));
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function requestDeleteCard(columnId: string, entryId: string) {
    const column = columns.find((item) => item.id === columnId);
    const card = (cardsByColumn[columnId] ?? []).find((item) => item.entryId === entryId);

    if (!card) {
      return;
    }

    if (column?.mirrorsEntireBoard && card.mirroredFromEntryId) {
      setPendingMirrorDelete({
        columnId,
        entryId,
        itemId: card.itemId,
        title: card.title,
        columnTitle: column.title,
      });
      return;
    }

    setPendingCardDelete({
      columnId,
      entryId,
      title: card.title,
    });
  }

  function openMoveCardModal(card: CardEntry) {
    if (activeBoardLayout === "tier-list") {
      const sourceRowId = findTierListRowIdForEntry(card.entryId, normalizedTierListView);

      if (!sourceRowId) {
        return;
      }

      setMoveCardState({
        entryId: card.entryId,
        itemId: card.itemId,
        title: card.title,
        sourceColumnId: sourceRowId,
        targetColumnId: sourceRowId,
        targetRank: "",
      });
      return;
    }

    const sourceColumnId = findColumnIdForEntry(card.entryId);

    if (!sourceColumnId) {
      return;
    }

    const sourceCards = cardsByColumn[sourceColumnId] ?? [];
    const sourceIndex = sourceCards.findIndex((item) => item.entryId === card.entryId);
    setMoveCardState({
      entryId: card.entryId,
      itemId: card.itemId,
      title: card.title,
      sourceColumnId,
      targetColumnId: sourceColumnId,
      targetRank: sourceIndex >= 0 ? String(sourceIndex + 1) : "1",
    });
  }

  function getMoveCardPreview(state: MoveCardState | null) {
    if (!state || activeBoardLayout === "tier-list") {
      return null;
    }

    const targetCardsBase =
      state.targetColumnId === state.sourceColumnId
        ? (cardsByColumn[state.sourceColumnId] ?? []).filter((card) => card.entryId !== state.entryId)
        : [...(cardsByColumn[state.targetColumnId] ?? [])];
    const finalCount = targetCardsBase.length + 1;
    const requestedRank = Number.parseInt(state.targetRank, 10);
    const insertIndex = Number.isFinite(requestedRank)
      ? Math.max(0, Math.min(targetCardsBase.length, requestedRank - 1))
      : targetCardsBase.length;

    return {
      finalCount,
      insertIndex,
      beforeCard: targetCardsBase[insertIndex - 1] ?? null,
      afterCard: targetCardsBase[insertIndex] ?? null,
    };
  }

function copyCardToDraft(card: CardEntry) {
    const sourceColumnId = findColumnIdForEntry(card.entryId) ?? columns.find((column) => !column.mirrorsEntireBoard)?.id ?? "";
    setDraft({
      upNext: Boolean(card.upNext),
      title: card.title,
      imageUrl: card.imageUrl,
      imageStoragePath: card.imageStoragePath,
      mobileBoardImageUrl: card.mobileBoardImageUrl ?? "",
      mobileTierListImageUrl: card.mobileTierListImageUrl ?? "",
      series: card.series,
      releaseYear: card.releaseYear ?? "",
      notes: card.notes ?? "",
      customFields: { ...(card.customFieldValues ?? {}) },
      columnId: sourceColumnId || NEW_COLUMN_OPTION,
      newColumnTitle: "",
    });
    setAddCardTarget({
      columnId: sourceColumnId,
      insertIndex: (cardsByColumn[sourceColumnId] ?? []).length,
    });
    cancelEditingCard();
  }

  function confirmMoveCard() {
    if (!moveCardState) {
      return;
    }

    if (activeBoardLayout === "tier-list") {
      const targetRowId = moveCardState.targetColumnId;

      if (!normalizedTierListView.rows.some((row) => row.id === targetRowId)) {
        setMoveCardState(null);
        return;
      }

      updateActiveTierListView((current) => {
        const normalized = normalizeTierListViewState(
          current,
          latestColumnsRef.current,
          latestCardsByColumnRef.current,
          latestBoardsRef.current.find((board) => board.id === activeBoardId)?.settings?.tierListExcludedColumnIds ?? [],
        );
        const nextEntryIdsByRow = Object.fromEntries(
          normalized.rows.map((row) => [
            row.id,
            (normalized.entryIdsByRow[row.id] ?? []).filter(
              (entryId) => entryId !== moveCardState.entryId,
            ),
          ]),
        ) as Record<string, string[]>;

        nextEntryIdsByRow[targetRowId] = [
          ...(nextEntryIdsByRow[targetRowId] ?? []),
          moveCardState.entryId,
        ];

        return {
          ...normalized,
          entryIdsByRow: nextEntryIdsByRow,
        };
      }, "tier-list");
      setMoveCardState(null);
      cancelEditingCard();
      return;
    }

    setPendingHistoryLabel(
      `moving '${(cardsByColumn[moveCardState.sourceColumnId] ?? []).find((card) => card.entryId === moveCardState.entryId)?.title ?? "card"}'`,
    );

    const sourceCards = cardsByColumn[moveCardState.sourceColumnId] ?? [];
    const sourceIndex = sourceCards.findIndex((card) => card.entryId === moveCardState.entryId);

    if (sourceIndex < 0) {
      setMoveCardState(null);
      return;
    }

    const movedCard = sourceCards[sourceIndex];
    const nextSourceCards = sourceCards.filter((card) => card.entryId !== moveCardState.entryId);
    const targetColumn = columns.find((column) => column.id === moveCardState.targetColumnId);
    const targetCardsBase =
      moveCardState.targetColumnId === moveCardState.sourceColumnId
        ? nextSourceCards
        : [...(cardsByColumn[moveCardState.targetColumnId] ?? [])];
    const requestedRank = Number.parseInt(moveCardState.targetRank, 10);
    const insertIndex = Number.isFinite(requestedRank)
      ? Math.max(0, Math.min(targetCardsBase.length, requestedRank - 1))
      : targetCardsBase.length;
    const nextTargetCards = [...targetCardsBase];

    if (targetColumn && isColumnAutoSorted(targetColumn)) {
      nextTargetCards.push(movedCard);
    } else {
      nextTargetCards.splice(insertIndex, 0, movedCard);
    }

    const nextState = syncBoardMirrorColumns(
      columns,
      reconcileMirrorForMove(
      {
        ...cardsByColumn,
        [moveCardState.sourceColumnId]: moveCardState.targetColumnId === moveCardState.sourceColumnId ? [] : nextSourceCards,
        [moveCardState.targetColumnId]: targetColumn ? applyColumnSortMode(targetColumn, nextTargetCards) : nextTargetCards,
      },
      movedCard,
      moveCardState.sourceColumnId,
      moveCardState.targetColumnId,
      ),
    );

    if (moveCardState.targetColumnId === moveCardState.sourceColumnId) {
      nextState[moveCardState.sourceColumnId] = targetColumn
        ? applyColumnSortMode(targetColumn, nextTargetCards)
        : nextTargetCards;
    }

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    setMoveCardState(null);
    cancelEditingCard();
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function resetTierListToPool() {
    if (activeBoardLayout !== "tier-list") {
      return;
    }

    const entryIds = normalizedTierListView.rows.flatMap(
      (row) => normalizedTierListView.entryIdsByRow[row.id] ?? [],
    );

    if (entryIds.length === 0) {
      return;
    }

    setIsResetTierListConfirmOpen(true);
    setIsMaintenanceMenuOpen(false);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function confirmResetTierListToPool() {
    if (activeBoardLayout !== "tier-list") {
      setIsResetTierListConfirmOpen(false);
      return;
    }

    const poolRowId = getTierListPoolRowId(normalizedTierListView.rows);

    updateActiveTierListView((current) => {
      const normalized = normalizeTierListViewState(
        current,
        latestColumnsRef.current,
        latestCardsByColumnRef.current,
        latestBoardsRef.current.find((board) => board.id === activeBoardId)?.settings?.tierListExcludedColumnIds ?? [],
      );
      const seenEntryIds = new Set<string>();
      const pooledEntryIds: string[] = [];

      for (const row of normalized.rows) {
        for (const entryId of normalized.entryIdsByRow[row.id] ?? []) {
          if (seenEntryIds.has(entryId)) {
            continue;
          }

          seenEntryIds.add(entryId);
          pooledEntryIds.push(entryId);
        }
      }

      return {
        ...normalized,
        entryIdsByRow: Object.fromEntries(
          normalized.rows.map((row) => [
            row.id,
            row.id === poolRowId ? pooledEntryIds : [],
          ]),
        ),
      };
    }, "tier-list");

    setIsResetTierListConfirmOpen(false);
  }

  function syncKanbanCardsToTierListPool() {
    if (activeBoardLayout !== "tier-list") {
      return;
    }

    updateActiveBoardSettings({
      tierListExcludedColumnIds: [],
      tierListAutoSeedExcludedColumnIds: [],
      tierListView: normalizeTierListViewState(
        activeBoardSettings.tierListView,
        latestColumnsRef.current,
        latestCardsByColumnRef.current,
        [],
      ),
    });

    setIsMaintenanceMenuOpen(false);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function requestMoveAllCards(columnId: string) {
    const sourceColumn = columns.find((column) => column.id === columnId);

    if (!sourceColumn) {
      return;
    }

    const eligibleTargets = columns.filter((column) => column.id !== columnId);

    if (eligibleTargets.length === 0) {
      return;
    }

    setMoveAllCardsState({
      sourceColumnId: columnId,
      sourceColumnTitle: sourceColumn.title,
      targetColumnId: eligibleTargets[0].id,
      cardCount: (cardsByColumn[columnId] ?? []).length,
    });
    setOpenColumnMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
  }

  function confirmMoveAllCards() {
    if (!moveAllCardsState) {
      return;
    }

    const sourceCards = cardsByColumn[moveAllCardsState.sourceColumnId] ?? [];

    if (sourceCards.length === 0) {
      setMoveAllCardsState(null);
      return;
    }

    const targetColumn = columns.find((column) => column.id === moveAllCardsState.targetColumnId);
    const targetCards = [...(cardsByColumn[moveAllCardsState.targetColumnId] ?? [])];
    const combinedCards = [...targetCards, ...sourceCards];
    const nextTargetCards = targetColumn ? applyColumnSortMode(targetColumn, combinedCards) : combinedCards;
    const nextState = {
      ...latestCardsByColumnRef.current,
      [moveAllCardsState.sourceColumnId]: [],
      [moveAllCardsState.targetColumnId]: nextTargetCards,
    };

    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    setMoveAllCardsState(null);
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function deleteAllLinkedCopies(itemId: string, entryId: string) {
    let nextStateSnapshot: Record<string, CardEntry[]> | null = null;

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [currentColumnId, cards] of Object.entries(current)) {
        nextState[currentColumnId] = cards.filter((item) => item.itemId !== itemId);
      }

      latestCardsByColumnRef.current = nextState;
      nextStateSnapshot = nextState;
      return nextState;
    });
    setColumns((current) =>
      current.map((item) => ({
        ...item,
        excludedMirrorItemIds: (item.excludedMirrorItemIds ?? []).filter(
          (excludedItemId) => excludedItemId !== itemId,
        ),
      })),
    );
    setEditingCardId((current) => (current === entryId ? null : current));
    setPendingMirrorDelete(null);
    queuePersistBoardState(nextStateSnapshot ? { cardsByColumn: nextStateSnapshot } : undefined);
  }

  function deleteOnlyMirrorCopy(columnId: string, entryId: string, itemId: string) {
    setColumns((current) =>
      current.map((item) =>
        item.id === columnId
          ? {
              ...item,
              excludedMirrorItemIds: Array.from(
                new Set([...(item.excludedMirrorItemIds ?? []), itemId]),
              ),
            }
          : item,
      ),
    );
    const nextState = {
      ...latestCardsByColumnRef.current,
      [columnId]: (latestCardsByColumnRef.current[columnId] ?? []).filter((item) => item.entryId !== entryId),
    };
    latestCardsByColumnRef.current = nextState;
    setCardsByColumn(nextState);
    setEditingCardId((current) => (current === entryId ? null : current));
    setPendingMirrorDelete(null);
    queuePersistBoardState({ cardsByColumn: nextState });
  }

  function handleAutofillDraftImageForField(
    artworkField: ArtworkFieldKind,
    mode: ArtworkSearchMode = "image",
  ) {
    void openArtworkLookup(draft.title, mode, artworkField, draft.series);
  }

  function openArtworkUploadPicker(target: "draft" | "edit", field: ArtworkFieldKind = "landscape") {
    artworkUploadFieldRef.current = { target, field };
    if (target === "draft") {
      addArtworkInputRef.current?.click();
      return;
    }

    editArtworkInputRef.current?.click();
  }

  function applyDraftArtwork(
    target: "draft" | "edit",
    field: ArtworkFieldKind,
    value: string,
    storagePath?: string,
  ) {
    const artwork = field === "landscape"
      ? { imageUrl: value, imageStoragePath: storagePath }
      : { mobileTierListImageUrl: value };

    if (target === "draft") {
      setDraftDuplicateAction(null);
      setDraft((current) => ({ ...current, ...artwork }));
    } else {
      setEditingDuplicateAction(null);
      setEditingCardDraft((current) => current ? { ...current, ...artwork } : current);
    }
  }

  async function applyPastedArtworkImage(
    target: "draft" | "edit",
    field: ArtworkFieldKind,
    file: File,
    showError = true,
  ) {
    setArtworkPasteError(null);
    try {
      const optimized = await optimizeImageFile(file);
      applyDraftArtwork(target, field, await blobToDataUrl(optimized.file));
      return true;
    } catch (error) {
      if (showError) {
        setArtworkPasteError({
          target,
          message: error instanceof Error ? error.message : "Clipboard artwork could not be processed.",
        });
      } else {
        console.debug("Clipboard image processing failed", error);
      }
      return false;
    }
  }

  function handleArtworkPasteEvent(
    target: "draft" | "edit",
    event: React.ClipboardEvent | ClipboardEvent,
    artworkField?: ArtworkFieldKind,
  ) {
    const data = event.clipboardData;
    if (!data) return false;
    const { files, items } = data;
    const file = Array.from(files).find((file) => file.type.startsWith("image/"))
      ?? Array.from(items)
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .find((file) => file !== null);
    const text = artworkField ? data.getData("text/plain").trim() : "";
    if (!file && !text) return false;

    event.preventDefault();
    event.stopPropagation();
    const field = artworkField ?? (event.target instanceof HTMLInputElement && event.target.name === "mobileTierListImageUrl"
      ? "portrait"
      : "landscape");
    if (file) {
      void applyPastedArtworkImage(target, field, file);
    } else {
      applyDraftArtwork(target, field, text);
    }
    return true;
  }

  async function pasteArtworkFromClipboard(
    target: "draft" | "edit",
    field: ArtworkFieldKind,
    input: HTMLInputElement | null,
  ) {
    const previousInputMode = input?.inputMode ?? "";

    if (input) {
      input.inputMode = "none";
      input.focus({ preventScroll: true });
      input.select();
    }

    setArtworkPasteError(null);
    try {
      const clipboard = navigator.clipboard;
      let items: ClipboardItems | undefined;
      try {
        items = await clipboard?.read?.();
      } catch (error) {
        console.debug("Clipboard item read failed", error);
      }

      if (items) {
        for (const flavor of ["image/", "text/uri-list", "text/plain"]) {
          for (const item of items) {
            const types = item.types.filter((type) => flavor === "image/" ? type.startsWith(flavor) : type === flavor);
            for (const type of types) {
              try {
                const blob = await item.getType(type);
                if (flavor === "image/") {
                  const file = new File([blob], "clipboard-image", { type });
                  if (await applyPastedArtworkImage(target, field, file, false)) return;
                  continue;
                }

                const text = (await blob.text()).trim();
                const value = flavor === "text/uri-list"
                  ? text.split(/\r\n|[\r\n]/).map((line) => line.trim()).find((line) => line && !line.startsWith("#"))
                  : text;
                if (value) {
                  applyDraftArtwork(target, field, value);
                  return;
                }
              } catch (error) {
                console.debug("Clipboard flavor read failed", type, error);
              }
            }
          }
        }
      } else {
        try {
          const text = (await clipboard?.readText?.())?.trim();
          if (text) {
            applyDraftArtwork(target, field, text);
            return;
          }
        } catch (error) {
          console.debug("Clipboard text read failed", error);
        }
      }

      let pasted = false;
      if (input) {
        const handleNativePaste = (event: ClipboardEvent) => {
          if (event.target === input) pasted = handleArtworkPasteEvent(target, event, field);
        };
        document.addEventListener("paste", handleNativePaste, true);
        try {
          document.execCommand?.("paste");
        } catch {
          // Native paste can be blocked by the browser.
        } finally {
          document.removeEventListener("paste", handleNativePaste, true);
        }
      }
      if (!pasted) setArtworkPasteError({ target, message: "Couldn't paste from the clipboard." });
    } finally {
      if (input) {
        window.setTimeout(() => {
          input.blur();
          input.inputMode = previousInputMode;
        }, 0);
      }
    }
  }

  async function handleArtworkFileSelection(
    target: "draft" | "edit",
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    const artworkField =
      artworkUploadFieldRef.current?.target === target
        ? artworkUploadFieldRef.current.field
        : "landscape";

    setIsUploadingArtwork(true);
    setArtworkPasteError(null);
    let uploadSucceeded = false;

    try {
      const optimized = await optimizeImageFile(file);
      let nextImageUrl = "";
      let nextStoragePath: string | undefined;

      if (!drive.signedIn && supabase && currentUser) {
        const uploaded = await uploadArtworkToStorage(
          supabase,
          currentUser.id,
          optimized.file,
          optimized.filename,
        );
        nextImageUrl = uploaded.publicUrl;
        nextStoragePath = uploaded.path;
      } else {
        nextImageUrl = await blobToDataUrl(optimized.file.slice(0, optimized.file.size, optimized.contentType));
      }

      applyDraftArtwork(target, artworkField, nextImageUrl, nextStoragePath);
      uploadSucceeded = true;
    } catch (error) {
      console.error(error);
      setArtworkPasteError({
        target,
        message: error instanceof Error ? error.message : "Artwork could not be uploaded.",
      });
    } finally {
      artworkUploadFieldRef.current = null;
      setIsUploadingArtwork(false);
      if (uploadSucceeded) {
        if (target === "draft") {
          setIsAddFieldSettingsOpen(false);
        } else {
          setIsEditFieldSettingsOpen(false);
        }
        setArtworkPicker(null);
      }
    }
  }

  function startEditingCard(card: CardEntry) {
    setArtworkPasteError(null);
    setEditingCardId(card.entryId);
    setEditingCardItemId(card.itemId);
    setEditingCardDraft(createCardDraft(card));
    setEditingDuplicateAction(null);
  }

  function cancelEditingCard() {
    setArtworkPasteError(null);
    setEditingCardId(null);
    setEditingCardItemId(null);
    setEditingCardDraft(null);
    setEditingDuplicateAction(null);
    setIsEditFieldSettingsOpen(false);
  }

  function handleEditingCardSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isUploadingArtwork) {
      setSaveState("error");
      setSaveErrorMessage("Wait for the artwork upload to finish before saving.");
      return;
    }

    if (!editingCardDraft || !editingCardItemId) {
      return;
    }

    const formData = new FormData(event.currentTarget);
    const title = String(formData.get("title") ?? editingCardDraft.title).trim() || `Untitled ${boardVocabulary.singular}`;
    const imageUrl = editingCardDraft.imageUrl.trim();
    const mobileBoardImageUrl = String(formData.get("mobileBoardImageUrl") ?? editingCardDraft.mobileBoardImageUrl).trim();
    const mobileTierListImageUrl = editingCardDraft.mobileTierListImageUrl.trim();
    const imageStoragePath = editingCardDraft.imageStoragePath;
    const series = String(formData.get("series") ?? editingCardDraft.series).trim();
    const releaseYear = String(formData.get("releaseYear") ?? editingCardDraft.releaseYear).trim();
    const notes = String(formData.get("notes") ?? editingCardDraft.notes).trim();
    const editingColumnId = editingCardId ? findColumnIdForEntry(editingCardId) : null;
    const duplicate = editingColumnId
      ? findDuplicateCard(title, editingColumnId, editingCardItemId)
      : null;

    if (duplicate) {
      setEditingDuplicateAction({
        match: duplicate,
        title,
        imageUrl,
        mobileBoardImageUrl,
        mobileTierListImageUrl,
        series,
        releaseYear,
        notes,
        customFields: { ...editingCardDraft.customFields },
      });
      return;
    }

    updateCardsForItem(editingCardItemId, (card) => ({
      ...card,
      upNext: editingCardDraft.upNext || undefined,
      title,
      imageUrl,
      imageStoragePath,
      mobileBoardImageUrl: mobileBoardImageUrl || undefined,
      mobileTierListImageUrl: mobileTierListImageUrl || undefined,
      series,
      releaseYear: releaseYear || undefined,
      notes: notes || undefined,
      customFieldValues: Object.fromEntries(
        Object.entries(editingCardDraft.customFields).filter(([, value]) => value.trim().length > 0),
      ),
    }));

    cancelEditingCard();
  }

  function getMirroredSiblingColumnTitle(entryId: string | null) {
    const siblingCard = getCardLinkedSiblings(cardsByColumn, entryId)[0];
    if (!siblingCard) {
      return null;
    }
    const siblingColumnId = findColumnIdForEntry(siblingCard.entryId);
    return columns.find((column) => column.id === siblingColumnId)?.title ?? null;
  }

  function requestUnlinkMirroredCard(entryId: string | null) {
    if (!entryId) {
      return;
    }

    const siblingCard = getCardLinkedSiblings(cardsByColumn, entryId)[0];
    const currentCard = Object.values(cardsByColumn)
      .flat()
      .find((card) => card.entryId === entryId);

    if (siblingCard && currentCard) {
      setPendingMirrorUnlink({
        entryId,
        title: currentCard.title,
        siblingColumnTitle: getMirroredSiblingColumnTitle(entryId),
      });
    }
  }

  function autofillEditingCardImageForField(
    artworkField: ArtworkFieldKind,
    mode: ArtworkSearchMode = "image",
  ) {
    if (!editingCardDraft) {
      return;
    }

    void openArtworkLookup(editingCardDraft.title, mode, artworkField, editingCardDraft.series);
  }

  function selectArtworkOption(imageUrl: string) {
    if (!artworkPicker) {
      return;
    }

    if (artworkPicker.target === "draft") {
      setDraft((current) => ({
        ...current,
        imageUrl,
      }));
    } else {
      setEditingCardDraft((current) =>
        current
          ? {
              ...current,
              imageUrl,
            }
          : current,
      );
    }

    setArtworkPicker(null);
  }

  function startEditingColumn(column: Pick<ColumnDefinition, "id" | "title"> | TierListRowDefinition) {
    setFreshColumnEditId(null);
    setEditingColumnId(column.id);
    setEditingColumnDraft({
      title: column.title,
    });
    setOpenColumnMenuId(null);
  }

  function cancelEditingColumn() {
    setFreshColumnEditId(null);
    setEditingColumnId(null);
    setEditingColumnDraft(null);
  }

  function saveEditingColumn(columnId: string) {
    if (!editingColumnDraft) {
      return;
    }

    if (activeBoardLayout === "tier-list" && normalizedTierListView.rows.some((row) => row.id === columnId)) {
      updateActiveTierListView((current) => ({
        ...current,
        rows: current.rows.map((row) =>
          row.id === columnId
            ? {
                ...row,
                title: editingColumnDraft.title.trim() || row.title,
              }
            : row,
        ),
      }));
      setFreshColumnEditId(null);
      cancelEditingColumn();
      return;
    }

    setColumns((current) =>
      current.map((column) =>
        column.id === columnId
          ? {
              ...column,
              title: editingColumnDraft.title.trim() || column.title,
            }
          : column,
      ),
    );

    setFreshColumnEditId(null);
    cancelEditingColumn();
    queuePersistBoardState();
  }

  function toggleBoardMirrorColumn(columnId: string) {
    updateColumnsAndPersist((current) =>
      current.map((column) =>
        column.id === columnId
          ? {
              ...column,
              mirrorsEntireBoard: !column.mirrorsEntireBoard,
            }
          : column,
      ),
    );
  }

  function toggleExcludeColumnFromBoardMirrors(columnId: string) {
    updateColumnsAndPersist((current) =>
      current.map((column) =>
        column.id === columnId
          ? {
              ...column,
              excludeFromBoardMirrors: !column.excludeFromBoardMirrors,
            }
          : column,
      ),
    );
  }

  function toggleColumnDontRank(columnId: string) {
    updateColumnsAndPersist((current) =>
      current.map((column) =>
        column.id === columnId
          ? {
              ...column,
              dontRank: !column.dontRank,
              sortMode: column.dontRank ? "manual" : getColumnSortMode(column),
            }
          : column,
      ),
    );
  }

  function toggleColumnSortMode(columnId: string, mode: Exclude<ColumnSortMode, "manual">) {
    const column = columns.find((item) => item.id === columnId);

    if (!column) {
      return;
    }

    const nextSortMode: ColumnSortMode = getColumnSortMode(column) === mode ? "manual" : mode;
    const nextColumns = columns.map((item) =>
      item.id === columnId
        ? {
            ...item,
            sortMode: nextSortMode,
            dontRank: nextSortMode === "manual" ? true : true,
          }
        : item,
    );
    const targetColumn = nextColumns.find((item) => item.id === columnId) ?? column;
    const nextCards = {
      ...cardsByColumn,
      [columnId]: applyColumnSortMode(targetColumn, cardsByColumn[columnId] ?? []),
    };

    latestColumnsRef.current = nextColumns;
    latestCardsByColumnRef.current = nextCards;
    setColumns(nextColumns);
    setCardsByColumn(nextCards);
    queuePersistBoardState({
      columns: nextColumns,
      cardsByColumn: nextCards,
    });
  }

  function moveColumnToTarget(sourceColumnId: string, targetColumnId: string) {
    if (sourceColumnId === targetColumnId) {
      return;
    }

    updateColumnsAndPersist((current) => {
      const sourceIndex = current.findIndex((column) => column.id === sourceColumnId);
      const targetIndex = current.findIndex((column) => column.id === targetColumnId);

      if (sourceIndex < 0 || targetIndex < 0) {
        return current;
      }

      const nextColumns = [...current];
      const [movedColumn] = nextColumns.splice(sourceIndex, 1);
      nextColumns.splice(targetIndex, 0, movedColumn);
      return nextColumns;
    });
  }

  function moveColumnByDirection(columnId: string, direction: "left" | "right") {
    const columnIndex = columns.findIndex((column) => column.id === columnId);

    if (columnIndex < 0) {
      return;
    }

    const targetIndex = direction === "left" ? columnIndex - 1 : columnIndex + 1;
    const targetColumn = columns[targetIndex];

    if (!targetColumn) {
      return;
    }

    moveColumnToTarget(columnId, targetColumn.id);
    setOpenColumnMenuId(null);
  }

  function finalizeAddColumn(
    newColumn: ColumnDefinition,
    insertIndex: number,
    includeInSharedView: boolean,
  ) {
    const normalizedInsertIndex = Math.max(0, Math.min(insertIndex, columns.length));
    const nextColumns = [...columns];
    nextColumns.splice(normalizedInsertIndex, 0, newColumn);
    const nextCardsByColumn = {
      ...cardsByColumn,
      [newColumn.id]: [],
    };
    const nextBoards = latestBoardsRef.current.map((board) => {
      if (board.id !== activeBoardId) {
        return board;
      }

      const currentShare = normalizePublicShareSettings(board.settings?.publicShare);
      const nextShareColumnIds =
        includeInSharedView && !currentShare.columnIds.includes(newColumn.id)
          ? [...currentShare.columnIds, newColumn.id]
          : currentShare.columnIds;

      return {
        ...board,
        columns: nextColumns,
        cardsByColumn: nextCardsByColumn,
        settings: {
          ...board.settings,
          publicShare: {
            ...currentShare,
            columnIds: nextShareColumnIds,
          },
        },
        updatedAt: new Date().toISOString(),
      };
    });

    latestBoardsRef.current = nextBoards;
    latestColumnsRef.current = nextColumns;
    latestCardsByColumnRef.current = nextCardsByColumn;
    setBoards(nextBoards);
    setColumns(nextColumns);
    setCardsByColumn(nextCardsByColumn);
    if (includeInSharedView) {
      setShareDraft((current) => (
        current.view === "board" && !current.columnIds.includes(newColumn.id)
          ? { ...current, columnIds: [...current.columnIds, newColumn.id] }
          : current
      ));
    }
    setFreshColumnEditId(newColumn.id);
    setEditingColumnId(newColumn.id);
    setEditingColumnDraft({
      title: newColumn.title,
    });
    queuePersistBoardState({
      boards: nextBoards,
      columns: nextColumns,
      cardsByColumn: nextCardsByColumn,
    });
  }

  function addColumnAt(insertIndex: number) {
    const nextIndex = columns.length + 1;
    const newColumn = createColumnDefinition(nextIndex);
    const shouldOfferShareInclusion =
      activeBoard.isPublic &&
      activeBoard.publicSlug &&
      normalizePublicShareSettings(activeBoardSettings.publicShare).view === "board";

    if (shouldOfferShareInclusion) {
      setPendingSharedColumnInclude({
        column: newColumn,
        insertIndex,
      });
      return;
    }

    finalizeAddColumn(newColumn, insertIndex, false);
  }

  function deleteColumn(columnId: string) {
    const column = columns.find((item) => item.id === columnId);

    if (!column) {
      return;
    }
    setPendingColumnDelete({ id: column.id, title: column.title });
  }

  function confirmDeleteColumn() {
    if (!pendingColumnDelete) {
      return;
    }

    const columnId = pendingColumnDelete.id;

    if (activeBoardLayout === "tier-list" && normalizedTierListView.rows.some((row) => row.id === columnId)) {
      updateActiveTierListView((current) => {
        if (current.rows.length <= 1) {
          return current;
        }

        const nextRows = current.rows.filter((row) => row.id !== columnId);
        const nextPoolRowId = getTierListPoolRowId(nextRows);
        const nextEntryIdsByRow = Object.fromEntries(
          nextRows.map((row) => [row.id, [...(current.entryIdsByRow[row.id] ?? [])]]),
        ) as Record<string, string[]>;
        const deletedRowEntryIds = current.entryIdsByRow[columnId] ?? [];
        nextEntryIdsByRow[nextPoolRowId] = [
          ...(nextEntryIdsByRow[nextPoolRowId] ?? []),
          ...deletedRowEntryIds,
        ];

        return {
          rows: nextRows,
          entryIdsByRow: nextEntryIdsByRow,
        };
      });
      setPendingColumnDelete(null);
      return;
    }

    const deletedEntryIds = new Set(
      (cardsByColumn[columnId] ?? []).map((card) => card.entryId),
    );

    setColumns((current) =>
      current
        .filter((item) => item.id !== columnId)
        .map((item) =>
          item.autoMirrorToColumnId === columnId
            ? { ...item, autoMirrorToColumnId: undefined }
            : item,
        ),
    );

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [currentColumnId, cards] of Object.entries(current)) {
        if (currentColumnId === columnId) {
          continue;
        }

        nextState[currentColumnId] = cards.filter(
          (card) => !deletedEntryIds.has(card.mirroredFromEntryId ?? ""),
        );
      }

      return nextState;
    });

    if (editingColumnId === columnId) {
      cancelEditingColumn();
    }

    setPendingColumnDelete(null);
    setOpenColumnMenuId(null);
    queuePersistBoardState();
  }

  function resolveDraftDuplicate(choice: "discard" | "update" | "duplicate") {
    if (!draftDuplicateAction) {
      return;
    }

    if (choice === "discard") {
      closeAddGameModal();
      return;
    }

    if (choice === "update") {
      updateCardsForItem(draftDuplicateAction.match.card.itemId, (card) => ({
        ...card,
        title: draftDuplicateAction.title,
        imageUrl: draftDuplicateAction.imageUrl || card.imageUrl,
        mobileBoardImageUrl: draftDuplicateAction.mobileBoardImageUrl || card.mobileBoardImageUrl,
        mobileTierListImageUrl: draftDuplicateAction.mobileTierListImageUrl || card.mobileTierListImageUrl,
        series: draftDuplicateAction.series || card.series,
        releaseYear: draftDuplicateAction.releaseYear || card.releaseYear,
        notes: draftDuplicateAction.notes || card.notes,
        customFieldValues: {
          ...(card.customFieldValues ?? {}),
          ...(draftDuplicateAction.customFields ?? {}),
        },
      }));
      closeAddGameModal();
      return;
    }

    finalizeAddCard(
      draftDuplicateAction.title,
      draftDuplicateAction.series,
      draftDuplicateAction.imageUrl,
      draftDuplicateAction.mobileBoardImageUrl ?? "",
      draftDuplicateAction.mobileTierListImageUrl ?? "",
      draftDuplicateAction.notes ?? "",
      draftDuplicateAction.releaseYear ?? "",
      draftDuplicateAction.customFields ?? {},
    );
  }

  function resolveEditingDuplicate(choice: "discard" | "update" | "duplicate") {
    if (!editingDuplicateAction || !editingCardDraft || !editingCardItemId) {
      return;
    }

    if (choice === "discard") {
      cancelEditingCard();
      return;
    }

    if (choice === "update") {
      updateCardsForItem(editingDuplicateAction.match.card.itemId, (card) => ({
        ...card,
        title: editingDuplicateAction.title,
        imageUrl: editingDuplicateAction.imageUrl || card.imageUrl,
        mobileBoardImageUrl: editingDuplicateAction.mobileBoardImageUrl || card.mobileBoardImageUrl,
        mobileTierListImageUrl: editingDuplicateAction.mobileTierListImageUrl || card.mobileTierListImageUrl,
        series: editingDuplicateAction.series || card.series,
        releaseYear: editingDuplicateAction.releaseYear || card.releaseYear,
        notes: editingDuplicateAction.notes || card.notes,
        customFieldValues: {
          ...(card.customFieldValues ?? {}),
          ...(editingDuplicateAction.customFields ?? {}),
        },
      }));
      cancelEditingCard();
      return;
    }

    updateCardsForItem(editingCardItemId, (card) => ({
      ...card,
      title: editingDuplicateAction.title,
      imageUrl: editingDuplicateAction.imageUrl,
      mobileBoardImageUrl: editingDuplicateAction.mobileBoardImageUrl || undefined,
      mobileTierListImageUrl: editingDuplicateAction.mobileTierListImageUrl || undefined,
      series: editingDuplicateAction.series,
      releaseYear: editingDuplicateAction.releaseYear || undefined,
      notes: editingDuplicateAction.notes || undefined,
      customFieldValues: Object.fromEntries(
        Object.entries(editingDuplicateAction.customFields ?? {}).filter(([, value]) => value.trim().length > 0),
      ),
    }));
    cancelEditingCard();
  }

  function sortColumnCards(
    columnId: string,
    mode: Exclude<ColumnSortMode, "manual">,
  ) {
    toggleColumnSortMode(columnId, mode);
  }

  function toggleColumnUpNextFilter(columnId: string) {
    setColumnUpNextFilters((current) => ({
      ...current,
      [columnId]: !current[columnId],
    }));
  }

  function setColumnSearchTerm(columnId: string, value: string) {
    setColumnSearchTerms((current) => ({
      ...current,
      [columnId]: value,
    }));
  }

  // Undo gets a confirmation: the header button sits where a thumb
  // lands, and a mis-tap used to silently rewind the board. The
  // dialog names the exact change about to be undone.
  function requestUndo() {
    const previous = history[history.length - 1];
    if (previous) {
      setPendingUndoLabel(previous.label);
    }
  }

  function confirmUndo() {
    setPendingUndoLabel(null);
    handleUndo();
  }

  function setColumnTierFilter(columnId: string, tierFilter: TierFilter) {
    setColumnTierFilters((current) => ({
      ...current,
      [columnId]: tierFilter,
    }));
    setOpenColumnFilterMenuId(null);
    setOpenColumnMenuId(null);
    setOpenColumnMirrorMenuId(null);
  }

  // Every Up Next-flagged card on the board, in board order (columns
  // left to right, cards top to bottom), deduped by item so a card and
  // its mirror only appear once. Any column's Up Next filter pulls
  // this whole pool into itself as a flat list.
  const upNextEntries = useMemo<UpNextEntry[]>(() => {
    const seenItemIds = new Set<string>();
    const entries: UpNextEntry[] = [];

    for (const column of columns) {
      const columnCards = cardsByColumn[column.id] ?? [];
      columnCards.forEach((card, index) => {
        if (!card.upNext || seenItemIds.has(card.itemId)) {
          return;
        }
        seenItemIds.add(card.itemId);
        entries.push({
          card,
          homeColumnTitle: column.title,
          homeRank: isRankedColumn(column) ? index + 1 : null,
        });
      });
    }

    return entries;
  }, [cardsByColumn, columns]);

  function buildPairwiseQuizState(columnId: string, focusEntryId: string | null = null): PairwiseQuizState | null {
    const column = columns.find((item) => item.id === columnId);
    const cards = cardsByColumn[columnId] ?? [];
    if (!column || cards.length < 2) return null;

    const saved = activeBoardSettings.quizRatingsByColumn?.[columnId];
    const hasRatedCards = cards.some(({ entryId }) => (saved?.ratings[entryId]?.matches ?? 0) > 0);
    const ratings = Object.fromEntries(cards.map(({ entryId }) => {
      const stats = saved?.ratings[entryId] ?? DEFAULT_QUIZ_RATING;
      return [entryId, hasRatedCards && stats.matches === 0 ? { ...stats, provisional: true } : stats];
    }));
    const lastPair = saved?.lastPair ?? null;

    return {
      engine: "elo",
      columnId,
      columnTitle: column.title,
      mode: focusEntryId ? "card" : "column",
      focusEntryId,
      ratings,
      lastPair,
      pair: chooseQuizPair(ratings, lastPair, focusEntryId),
      history: [],
    };
  }

  function buildCardPlacementQuizState(card: CardEntry) {
    const columnId = findColumnIdForEntry(card.entryId);
    return columnId ? buildPairwiseQuizState(columnId, card.entryId) : null;
  }

  function isCurrentQuizProgress(progress: PairwiseQuizProgress | null, columnId: string) {
    const cards = latestCardsByColumnRef.current[columnId] ?? [];
    return progress?.engine === "elo" &&
      progress.columnId === columnId &&
      Object.keys(progress.ratings).length === cards.length &&
      cards.every(({ entryId }) => Object.hasOwn(progress.ratings, entryId));
  }

  function readStoredPairwiseQuizProgress(columnId: string) {
    try {
      const rawValue = window.localStorage.getItem(
        getPairwiseQuizProgressStorageKey(currentUser?.id ?? null),
      );

      if (!rawValue) {
        return null;
      }

      const parsed = JSON.parse(rawValue) as Record<string, PairwiseQuizProgress>;
      return parsed[`${activeBoardId}:${columnId}`] ?? null;
    } catch {
      return null;
    }
  }

  function writeStoredPairwiseQuizProgress(
    columnId: string,
    nextProgress: PairwiseQuizProgress | null,
  ) {
    try {
      const storageKey = getPairwiseQuizProgressStorageKey(currentUser?.id ?? null);
      const rawValue = window.localStorage.getItem(storageKey);
      const parsed = rawValue ? JSON.parse(rawValue) as Record<string, PairwiseQuizProgress> : {};
      const progressKey = `${activeBoardId}:${columnId}`;

      if (nextProgress) {
        parsed[progressKey] = nextProgress;
      } else {
        delete parsed[progressKey];
      }

      if (Object.keys(parsed).length === 0) {
        window.localStorage.removeItem(storageKey);
        return;
      }

      window.localStorage.setItem(storageKey, JSON.stringify(parsed));
    } catch {
      // Ignore local progress persistence failures.
    }
  }

  async function loadSavedPairwiseQuizProgress(columnId: string) {
    if (supabase && currentUser) {
      try {
        const remoteProgress = await loadPairwiseQuizProgress(
          supabase,
          currentUser.id,
          activeBoardId,
          columnId,
        );

        if (isCurrentQuizProgress(remoteProgress, columnId)) {
          return remoteProgress;
        }
      } catch (error) {
        console.error("Could not load saved pairwise quiz progress.", error);
      }
    }

    const localProgress = readStoredPairwiseQuizProgress(columnId);
    return isCurrentQuizProgress(localProgress, columnId) ? localProgress : null;
  }

  async function persistPairwiseQuizProgress(columnId: string, nextProgress: PairwiseQuizProgress | null) {
    writeStoredPairwiseQuizProgress(columnId, nextProgress);

    if (supabase && currentUser) {
      if (nextProgress) {
        await savePairwiseQuizProgressRemote(supabase, currentUser.id, activeBoardId, columnId, nextProgress);
      } else {
        await deletePairwiseQuizProgress(supabase, currentUser.id, activeBoardId, columnId);
      }
    }
  }

  function startPairwiseQuizFromScratch(columnId: string, nextState = buildPairwiseQuizState(columnId)) {
    if (!nextState) return;

    void persistPairwiseQuizProgress(columnId, null);
    showPairwiseQuiz(nextState);
    setPendingPairwiseQuizResume(null);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
  }

  async function openPairwiseQuiz(columnId: string) {
    const column = columns.find((item) => item.id === columnId);
    const cards = cardsByColumn[columnId] ?? [];

    if (!column || cards.length < 2) {
      return;
    }

    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);

    const savedProgress = await loadSavedPairwiseQuizProgress(columnId);
    const nextState = buildPairwiseQuizState(columnId);
    if (savedProgress && isQuizSettled(savedProgress.ratings, null)) {
      setPendingPairwiseQuizResume(null);
      showPairwiseQuiz({ ...savedProgress, mode: "column", focusEntryId: null });
      return;
    }
    if (nextState && isQuizSettled(nextState.ratings, null)) {
      setPendingPairwiseQuizResume(null);
      showPairwiseQuiz(nextState);
      return;
    }

    if (savedProgress) {
      setPendingPairwiseQuizResume({
        columnId,
        columnTitle: column.title,
        startMode: "column",
        focusEntryId: savedProgress.focusEntryId ?? null,
        progress: savedProgress,
      });
      setPairwiseQuizReview(null);
      setPairwiseQuizState(null);
      return;
    }

    startPairwiseQuizFromScratch(columnId, nextState);
  }

  function continueSavedPairwiseQuiz() {
    if (!pendingPairwiseQuizResume) {
      return;
    }

    showPairwiseQuiz(pendingPairwiseQuizResume.progress);
    setPendingPairwiseQuizResume(null);
  }

  async function savePairwiseQuizForLater() {
    if (!pairwiseQuizState) {
      return;
    }

    try {
      setIsSavingPairwiseQuiz(true);
      await persistPairwiseQuizProgress(pairwiseQuizState.columnId, pairwiseQuizState);
      setPairwiseQuizSavedNotice("Quiz progress saved.");
      setPairwiseQuizReview(null);
      setPairwiseQuizState(null);
      window.setTimeout(() => {
        setPairwiseQuizSavedNotice((current) => (current === "Quiz progress saved." ? null : current));
      }, 2200);
    } catch (error) {
      console.error("Could not save pairwise quiz progress.", error);
      setPairwiseQuizSavedNotice("Quiz progress could not be saved.");
      window.setTimeout(() => {
        setPairwiseQuizSavedNotice((current) => (current === "Quiz progress could not be saved." ? null : current));
      }, 2600);
    } finally {
      setIsSavingPairwiseQuiz(false);
    }
  }

  function resolvePairwiseChoice(score: 0 | 0.5 | 1) {
    if (!pairwiseQuizState || pairwiseQuizReview) return;

    const nextState = playQuizDuel(pairwiseQuizState, score, keepQuizDueling);
    setPairwiseQuizState(nextState);
    if (!keepQuizDueling && isQuizSettled(nextState.ratings, nextState.focusEntryId)) {
      reviewPairwiseQuiz(nextState);
    }
  }

  function undoPairwiseChoice() {
    setPairwiseQuizState((current) => current ? undoQuizDuel(current) : current);
  }

  function showPairwiseQuiz(state: PairwiseQuizState | null) {
    setKeepQuizDueling(false);
    setPairwiseQuizState(state);
    if (state && isQuizSettled(state.ratings, state.focusEntryId)) {
      reviewPairwiseQuiz(state);
    } else {
      setPairwiseQuizReview(null);
    }
  }

  function keepDueling() {
    if (!pairwiseQuizState) return;

    if (!keepQuizDueling && isQuizSettled(pairwiseQuizState.ratings, pairwiseQuizState.focusEntryId)) {
      const { ratings, lastPair, focusEntryId, history } = pairwiseQuizState;
      setPairwiseQuizState({
        ...pairwiseQuizState,
        pair: chooseQuizPair(ratings, lastPair, focusEntryId, getRecentQuizPairs(history)),
      });
    }
    setKeepQuizDueling(true);
    setPairwiseQuizReview(null);
  }

  function dismissPairwiseQuizReview() {
    if (pairwiseQuizState && !keepQuizDueling && isQuizSettled(pairwiseQuizState.ratings, pairwiseQuizState.focusEntryId)) {
      setPairwiseQuizState(null);
    }
    setPairwiseQuizReview(null);
  }

  function reviewPairwiseQuiz(state: PairwiseQuizState) {
    const { columnId, ratings } = state;
    const cards = latestCardsByColumnRef.current[columnId] ?? [];
    setPairwiseQuizReview({
      rankedCards: [...cards].sort((a, b) =>
        (ratings[b.entryId] ?? DEFAULT_QUIZ_RATING).rating -
        (ratings[a.entryId] ?? DEFAULT_QUIZ_RATING).rating),
    });
  }

  function movePairwiseReviewCard(index: number, direction: -1 | 1) {
    setPairwiseQuizReview((current) => {
      if (!current) {
        return current;
      }

      const targetIndex = index + direction;

      if (targetIndex < 0 || targetIndex >= current.rankedCards.length) {
        return current;
      }

      const nextRankedCards = [...current.rankedCards];
      const [movedCard] = nextRankedCards.splice(index, 1);
      nextRankedCards.splice(targetIndex, 0, movedCard);

      return {
        ...current,
        rankedCards: nextRankedCards,
      };
    });
  }

  function savePairwiseQuizReview() {
    if (!pairwiseQuizReview || !pairwiseQuizState) return;

    const { columnId, ratings, lastPair } = pairwiseQuizState;
    const currentCards = latestCardsByColumnRef.current[columnId];
    if (!currentCards) return;

    const cardsById = new Map(currentCards.map((card) => [card.entryId, card]));
    const rankedCards = pairwiseQuizReview.rankedCards.flatMap(({ entryId }) => {
      const card = cardsById.get(entryId);
      cardsById.delete(entryId);
      return card ? [card] : [];
    });
    const nextCards = [...rankedCards, ...cardsById.values()];
    const nextCardsByColumn = { ...latestCardsByColumnRef.current, [columnId]: nextCards };
    const nextBoards = latestBoardsRef.current.map((board) =>
      board.id === activeBoardId
        ? {
            ...board,
            updatedAt: new Date().toISOString(),
            settings: {
              ...board.settings,
              quizRatingsByColumn: {
                ...board.settings.quizRatingsByColumn,
                [columnId]: {
                  ratings: Object.fromEntries(nextCards.map(({ entryId }) =>
                    [entryId, ratings[entryId] ?? DEFAULT_QUIZ_RATING])),
                  lastPair,
                },
              },
            },
          }
        : board,
    );

    latestBoardsRef.current = nextBoards;
    latestCardsByColumnRef.current = nextCardsByColumn;
    setBoards(nextBoards);
    setCardsByColumn(nextCardsByColumn);
    void persistPairwiseQuizProgress(columnId, null);
    setPairwiseQuizReview(null);
    setPairwiseQuizState(null);
    queuePersistBoardState({ boards: nextBoards, activeBoardId, cardsByColumn: nextCardsByColumn });
  }

  async function startPairwiseCardPlacementQuiz(card: CardEntry) {
    const nextState = buildCardPlacementQuizState(card);

    if (!nextState) {
      return;
    }

    cancelEditingCard();
    setPairwiseQuizReview(null);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);

    const savedProgress = await loadSavedPairwiseQuizProgress(nextState.columnId);

    if (savedProgress?.mode === "card" && savedProgress.focusEntryId === card.entryId) {
      if (isQuizSettled(savedProgress.ratings, card.entryId)) {
        setPendingPairwiseQuizResume(null);
        showPairwiseQuiz(savedProgress);
        return;
      }
      if (isQuizSettled(nextState.ratings, card.entryId)) {
        setPendingPairwiseQuizResume(null);
        showPairwiseQuiz(nextState);
        return;
      }
      setPendingPairwiseQuizResume({
        columnId: nextState.columnId,
        columnTitle: nextState.columnTitle,
        startMode: "card",
        focusEntryId: card.entryId,
        focusCardTitle: card.title,
        progress: savedProgress,
      });
      setPairwiseQuizState(null);
      return;
    }

    void persistPairwiseQuizProgress(nextState.columnId, null);
    setPendingPairwiseQuizResume(null);
    showPairwiseQuiz(nextState);
  }

  function exportActiveBoardAsJson() {
    const trelloLikeExport = {
      name: activeBoardTitle,
      lists: columns.map((column, index) => ({
        id: column.id,
        name: column.title,
        pos: (index + 1) * 65536,
        closed: false,
      })),
      cards: columns.flatMap((column, columnIndex) =>
        (cardsByColumn[column.id] ?? []).map((card, cardIndex) => ({
          id: card.entryId,
          idList: column.id,
          name: card.title,
          desc: card.notes ?? "",
          pos: (cardIndex + 1) * 65536,
          closed: false,
          attachments: card.imageUrl
            ? [
                {
                  id: `${card.entryId}-image`,
                  url: card.imageUrl,
                  mimeType: "image/jpeg",
                  previews: [{ url: card.imageUrl }],
                },
              ]
            : [],
          rankboardMeta: {
            itemId: card.itemId,
            series: card.series,
            releaseYear: card.releaseYear ?? "",
            customFieldValues: card.customFieldValues ?? {},
            mirroredFromEntryId: card.mirroredFromEntryId ?? "",
            columnIndex,
          },
        })),
      ),
      rankboardBoardMeta: {
        fieldDefinitions: activeBoardFieldDefinitions,
      },
    };

    const blob = new Blob([JSON.stringify(trelloLikeExport, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slugify(activeBoardTitle) || "rankboard-board"}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function buildShareDraftFromCurrentView() {
    const existingShare = normalizePublicShareSettings(activeBoardSettings.publicShare);
    const nextShareView = activeBoardLayout;
    const nextShareOptions =
      nextShareView === "tier-list"
        ? normalizedTierListView.rows
        : columns;
    return {
      view: nextShareView,
      columnIds:
        existingShare.view === nextShareView && existingShare.columnIds.length > 0
          ? existingShare.columnIds.filter((columnId) => nextShareOptions.some((item) => item.id === columnId))
          : nextShareOptions.map((item) => item.id),
    } satisfies ShareDraft;
  }

  function getShareUrlForSlug(slug: string) {
    return typeof window !== "undefined" ? `${window.location.origin}/share/${slug}` : slug;
  }

  function openShareModal() {
    setShareDraft(buildShareDraftFromCurrentView());
    setCopiedShareUrl(activeBoard.isPublic && activeBoard.publicSlug ? getShareUrlForSlug(activeBoard.publicSlug) : null);
    setIsShareModalOpen(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function openMobileQuickSharePanel() {
    setShareDraft(buildShareDraftFromCurrentView());
    setCopiedShareUrl(activeBoard.isPublic && activeBoard.publicSlug ? getShareUrlForSlug(activeBoard.publicSlug) : null);
    setIsMobileSearchMenuOpen(false);
    setIsCustomizationMenuOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsTransferMenuOpen(false);
    setIsMobileQuickAddPanelOpen(false);
    setIsMobileQuickSharePanelOpen(true);
  }

  async function copyShareUrlToClipboard(shareUrl: string) {
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      // Ignore clipboard failures; the link is still published and visible in the modal.
    }
    setCopiedShareUrl(shareUrl);
  }

  async function shareActiveBoard() {
    const nextSlug = activeBoard.publicSlug ?? `${slugify(activeBoardTitle) || "board"}-${crypto.randomUUID().slice(0, 8)}`;
    const nextPublishedAt = new Date().toISOString();
    const normalizedShareDraft = {
      view: shareDraft.view,
      columnIds: shareDraft.columnIds.filter((columnId) => shareOptions.some((item) => item.id === columnId)),
    };
    const nextBoards = latestBoardsRef.current.map((board) =>
      board.id === activeBoardId
        ? {
            ...board,
            isPublic: true,
            publicSlug: nextSlug,
            lastPublishedAt: nextPublishedAt,
            updatedAt: nextPublishedAt,
            settings: {
              ...board.settings,
              publicShare: normalizedShareDraft,
            },
          }
        : board,
    );
    const shareUrl = getShareUrlForSlug(nextSlug);

    latestBoardsRef.current = nextBoards;
    setBoards(nextBoards);
    queuePersistBoardState({ boards: nextBoards, activeBoardId });
    setCopiedShareUrl(null);
    await copyShareUrlToClipboard(shareUrl);
    setSaveState("saved");
  }

  function handleUndo() {
    const previous = history[history.length - 1];

    if (!previous) {
      return;
    }

    skipNextHistoryRef.current = true;
    setColumns(previous.snapshot.columns);
    skipNextHistoryRef.current = true;
    setCardsByColumn(previous.snapshot.cardsByColumn);
    setHistory((current) => current.slice(0, -1));
    showMobileUndoNotice(`Undid ${previous.label}`);
    queuePersistBoardState();
  }

  function showMobileUndoNotice(notice: string | null) {
    if (mobileUndoNoticeTimeoutRef.current !== null) {
      window.clearTimeout(mobileUndoNoticeTimeoutRef.current);
    }
    setMobileUndoNotice(notice);
    mobileUndoNoticeTimeoutRef.current = notice === null
      ? null
      : window.setTimeout(() => showMobileUndoNotice(null), 4000);
  }

  async function openBoardHistory() {
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsBoardHistoryOpen(true);
    setBoardChangeHistoryError(null);

    if (!drive.signedIn && (!supabase || !currentUser)) {
      setBoardChangeHistory([]);
      setBoardChangeHistoryError(drive.enabled
        ? "Sign in with Google to view Drive board history."
        : "Board history requires Google Drive sync.");
      return;
    }

    setIsBoardChangeHistoryLoading(true);
    try {
      if (drive.signedIn) {
        const entries = await driveRequest<BoardChangeRecord[]>("history?boardId=" + encodeURIComponent(activeBoardId));
        setBoardChangeHistory(entries.map((entry) => ({
          ...entry,
          before: normalizeSavedBoard(entry.before),
          after: normalizeSavedBoard(entry.after),
        })));
      } else if (supabase && currentUser) {
        setBoardChangeHistory(await loadBoardChangeHistory(supabase, currentUser.id, activeBoardId));
      }
    } catch (error) {
      setBoardChangeHistoryError(error instanceof Error ? error.message : "Board history could not be loaded.");
    } finally {
      setIsBoardChangeHistoryLoading(false);
    }
  }

  function syncBoardNow() {
    if (drive.signedIn) void drive.syncFull();
    else requestImmediateServerSync();
  }

  function commitBoardHistoryState(nextBoard: SavedBoard, notice: string) {
    const nextBoards = latestBoardsRef.current.map((board) =>
      board.id === activeBoardId ? nextBoard : board,
    );

    pushBoardHistorySnapshot(
      { columns: latestColumnsRef.current, cardsByColumn: latestCardsByColumnRef.current },
      notice,
    );
    latestBoardsRef.current = nextBoards;
    setBoards(nextBoards);
    skipNextHistoryRef.current = true;
    setColumns(nextBoard.columns);
    skipNextHistoryRef.current = true;
    setCardsByColumn(nextBoard.cardsByColumn);
    setIsBoardHistoryOpen(false);
    setPendingBoardHistoryAction(null);
    showMobileUndoNotice(notice);
    queuePersistBoardState({
      boards: nextBoards,
      activeBoardId,
      columns: nextBoard.columns,
      cardsByColumn: nextBoard.cardsByColumn,
    });
  }

  async function confirmBoardHistoryAction() {
    if (!pendingBoardHistoryAction) {
      return;
    }

    const currentBoard: SavedBoard = {
      ...activeBoard,
      columns: latestColumnsRef.current,
      cardsByColumn: latestCardsByColumnRef.current,
    };

    if (pendingBoardHistoryAction.mode === "restore") {
      commitBoardHistoryState(
        {
          ...pendingBoardHistoryAction.change.before,
          id: activeBoardId,
          createdAt: activeBoard.createdAt,
          updatedAt: new Date().toISOString(),
        },
        "Restored earlier board version",
      );
      return;
    }

    let comparableBoard = currentBoard;
    if (drive.signedIn) {
      try {
        comparableBoard = await drive.prepareSnapshot(currentBoard, { uploadArtwork: false });
      } catch (error) {
        setPendingBoardHistoryAction(null);
        setBoardChangeHistoryError(error instanceof Error ? error.message : "Board changes could not be compared.");
        return;
      }
      if (activeBoardId !== latestActiveBoardIdRef.current) return;
    }
    const result = undoBoardChange(comparableBoard, pendingBoardHistoryAction.change);
    // Preserve local artwork that matches the Drive reference for unchanged cards.
    if (comparableBoard !== currentBoard) {
      preserveLocalDriveArtwork(currentBoard, comparableBoard, result.board);
    }
    commitBoardHistoryState(
      result.board,
      result.conflicts > 0
        ? `Undid change; kept ${result.conflicts} newer conflicting edit${result.conflicts === 1 ? "" : "s"}`
        : "Undid saved change",
    );
  }

  function switchBoard(boardId: string) {
    const nextBoard = boards.find((board) => board.id === boardId);

    if (!nextBoard) {
      return;
    }

    skipNextHistoryRef.current = true;
    setActiveBoardId(nextBoard.id);
    setColumns(nextBoard.columns);
    setCardsByColumn(nextBoard.cardsByColumn);
    setHistory([]);
    setIsBoardsMenuOpen(false);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    queuePersistBoardState();
  }

  function updateActiveBoardSettings(nextSettings: Partial<BoardSettings>) {
    let nextBoardsSnapshot = latestBoardsRef.current;

    setBoards((current) => {
      const nextBoards = current.map((board) =>
        board.id === activeBoardId
          ? {
              ...board,
              settings: {
                ...DEFAULT_BOARD_SETTINGS,
                ...board.settings,
                ...nextSettings,
              },
              updatedAt: new Date().toISOString(),
            }
          : board,
      );

      latestBoardsRef.current = nextBoards;
      nextBoardsSnapshot = nextBoards;
      return nextBoards;
    });

    queuePersistBoardState({
      boards: nextBoardsSnapshot,
      activeBoardId,
      cardsByColumn: latestCardsByColumnRef.current,
    });
  }

  function updateActiveTierListView(
    updater: (current: TierListViewState) => TierListViewState,
    nextBoardLayout: BoardLayout = activeBoardLayout,
  ) {
    let nextBoardsSnapshot = latestBoardsRef.current;

    setBoards((current) => {
      const nextBoards = current.map((board) => {
        if (board.id !== activeBoardId) {
          return board;
        }

        const currentSettings = {
          ...DEFAULT_BOARD_SETTINGS,
          ...board.settings,
        };
        const nextTierListView = updater(
          normalizeTierListViewState(
            currentSettings.tierListView,
            latestColumnsRef.current,
            latestCardsByColumnRef.current,
            currentSettings.tierListExcludedColumnIds ?? [],
          ),
        );

        return {
          ...board,
          settings: {
            ...currentSettings,
            boardLayout: nextBoardLayout,
            tierListView: nextTierListView,
          },
          updatedAt: new Date().toISOString(),
        };
      });

      latestBoardsRef.current = nextBoards;
      nextBoardsSnapshot = nextBoards;
      return nextBoards;
    });

    queuePersistBoardState({
      boards: nextBoardsSnapshot,
      activeBoardId,
      cardsByColumn: latestCardsByColumnRef.current,
    });
  }

  function promptForCardLabel() {
    const nextLabel = window.prompt(
      "What should cards on this board be called?",
      activeBoardSettings.cardLabel?.trim() || boardVocabulary.singular,
    );

    if (nextLabel === null) {
      return;
    }

    updateActiveBoardSettings({ cardLabel: nextLabel.trim() });
  }

  function updateBoardIconSettings(patch: Partial<BoardSettings>) {
    updateActiveBoardSettings(patch);
  }

  function handleBoardIconUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      updateBoardIconSettings({
        boardIconUrl: result,
      });
    };
    reader.readAsDataURL(file);
    event.target.value = "";
  }

  function updateActiveBoardFieldDefinitions(
    updater: (current: BoardFieldDefinition[]) => BoardFieldDefinition[],
  ) {
    setBoards((current) =>
      current.map((board) =>
        board.id === activeBoardId
          ? {
              ...board,
              settings: {
                ...DEFAULT_BOARD_SETTINGS,
                ...board.settings,
                fieldDefinitions: updater(
                  normalizeFieldDefinitions(board.settings?.fieldDefinitions, board.title, board.settings),
                ),
              },
              updatedAt: new Date().toISOString(),
            }
          : board,
      ),
    );
    queuePersistBoardState();
  }

  function toggleActiveBoardFieldVisibility(fieldId: string) {
    updateActiveBoardFieldDefinitions((current) =>
      current.map((field) =>
        field.id === fieldId
          ? {
              ...field,
              visible: !field.visible,
            }
          : field,
      ),
    );
  }

  function updateActiveBoardField(fieldId: string, patch: Partial<BoardFieldDefinition>) {
    updateActiveBoardFieldDefinitions((current) =>
      current.map((field) =>
        field.id === fieldId
          ? {
              ...field,
              ...patch,
            }
          : field,
      ),
    );
  }

  function removeActiveBoardField(fieldId: string) {
    updateActiveBoardFieldDefinitions((current) => current.filter((field) => field.id !== fieldId));
  }

  function addActiveBoardField(type: CardFieldType) {
    updateActiveBoardFieldDefinitions((current) => [
      ...current,
      {
        id: makeFieldId(),
        label:
          type === "short_text"
            ? "New Field"
            : type === "long_text"
              ? "New Notes"
              : type === "date"
                ? "New Date"
                : "New Dropdown",
        type,
        visible: true,
        showLabelOnCardFront: true,
        options: type === "select" ? ["Option 1", "Option 2"] : undefined,
        dateFormat: type === "date" ? DEFAULT_DATE_FIELD_FORMAT : undefined,
      },
    ]);
  }

  function toggleCollapseCardsSetting() {
    if (activeBoardSettings.collapseCards) {
      updateActiveBoardSettings({
        collapseCards: false,
      });
      return;
    }

    updateActiveBoardSettings({
      collapseCards: true,
    });
  }

  function renderTierListCustomizationControls(compact = false) {
    if (activeBoardLayout !== "tier-list") {
      return null;
    }

    const buttonBaseClass = compact
      ? "rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition"
      : "rounded-xl px-3 py-2 text-xs font-semibold transition";
    const activeButtonClass = isDarkMode ? "bg-white text-slate-950" : "bg-slate-950 text-white";
    const inactiveButtonClass = isDarkMode
      ? "bg-white/10 text-slate-200 hover:bg-white/15"
      : "bg-slate-100 text-slate-700 hover:bg-slate-200";

    return (
      <>
        {!isMobileViewport ? (
          <div className={clsx("grid gap-2 rounded-2xl px-3 py-2", isDarkMode ? "bg-white/5" : "bg-white/70")}>
            <span className={clsx("text-xs font-semibold", isDarkMode ? "text-slate-300" : "text-slate-600")}>
              Card Shape
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {([
                ["portrait", RectangleVertical, "Portrait cards"],
                ["square", Square, "Square cards"],
                ["landscape", RectangleHorizontal, "Landscape cards"],
              ] as const).map(([value, Icon, label]) => (
                <button
                  key={value}
                  aria-label={label}
                  title={label}
                  className={clsx(
                    buttonBaseClass,
                    "inline-flex items-center justify-center",
                    tierListCardAspectRatio === value ? activeButtonClass : inactiveButtonClass,
                  )}
                  onClick={() => updateActiveBoardSettings({ tierListCardAspectRatio: value })}
                  type="button"
                >
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className={clsx("grid gap-2 rounded-2xl px-3 py-2", isDarkMode ? "bg-white/5" : "bg-white/70")}>
          <span className={clsx("text-xs font-semibold", isDarkMode ? "text-slate-300" : "text-slate-600")}>
            Row Overflow
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            {([
              ["wrap", Rows3, "Wrap rows"],
              ["scroll", ArrowLeftRight, "Scroll rows"],
            ] as const).map(([value, Icon, label]) => (
              <button
                key={value}
                aria-label={label}
                title={label}
                className={clsx(
                  buttonBaseClass,
                  "inline-flex items-center justify-center",
                  tierListRowOverflow === value ? activeButtonClass : inactiveButtonClass,
                )}
                onClick={() => updateActiveBoardSettings({ tierListRowOverflow: value })}
                type="button"
              >
                <Icon className="h-4 w-4" />
              </button>
            ))}
          </div>
        </div>
      </>
    );
  }

  function getTierListSeedColumns(
    excludedColumnIds: string[] = [],
    autoSeedExcludedColumnIds: string[] = [],
  ) {
    const excludedColumnIdSet = new Set(excludedColumnIds);
    const autoSeedExcludedColumnIdSet = new Set(autoSeedExcludedColumnIds);

    return latestColumnsRef.current
      .filter((column) => !column.mirrorsEntireBoard && isRankedColumn(column))
      .map((column) => ({
        id: column.id,
        title: column.title,
        cardCount: (latestCardsByColumnRef.current[column.id] ?? []).filter(
          (card) => !card.mirroredFromEntryId,
        ).length,
        mode: excludedColumnIdSet.has(column.id)
          ? "exclude"
          : autoSeedExcludedColumnIdSet.has(column.id)
            ? "pool"
            : "seed",
      } satisfies TierListSeedPromptState["columns"][number]))
      .filter((column) => column.cardCount > 0);
  }

  function applyTierListViewLayout(options?: {
    excludedColumnIds?: string[];
    autoSeedExcludedColumnIds?: string[];
    seriesFilter?: string;
    tierFilter?: ShareTierFilter;
    skipAutoSeed?: boolean;
  }) {
    const nextBoards = latestBoardsRef.current.map((board) => {
      if (board.id !== activeBoardId) {
        return board;
      }

      const currentSettings = {
        ...DEFAULT_BOARD_SETTINGS,
        ...board.settings,
      };
      const excludedColumnIds = options?.excludedColumnIds ?? currentSettings.tierListExcludedColumnIds ?? [];
      const autoSeedExcludedColumnIds =
        options?.autoSeedExcludedColumnIds ?? currentSettings.tierListAutoSeedExcludedColumnIds ?? [];
      const shouldApplySeedFilter = Boolean(options?.seriesFilter?.trim()) || (options?.tierFilter ?? "all") !== "all";
      const allowedSeedEntryIds = shouldApplySeedFilter
        ? getTierListRankFilteredEntryIds(
            latestColumnsRef.current,
            latestCardsByColumnRef.current,
            excludedColumnIds,
            {
              seriesFilter: options?.seriesFilter,
              tierFilter: options?.tierFilter,
            },
          )
        : undefined;
      const seedFilteredTierListView = normalizeTierListViewState(
        currentSettings.tierListView,
        latestColumnsRef.current,
        latestCardsByColumnRef.current,
        excludedColumnIds,
        allowedSeedEntryIds,
      );
      const nextTierListView =
        !options?.skipAutoSeed && shouldSeedTierListFromKanban(seedFilteredTierListView)
          ? seedTierListFromKanbanRankings(
              seedFilteredTierListView,
              latestColumnsRef.current,
              latestCardsByColumnRef.current,
              autoSeedExcludedColumnIds,
              {
                seriesFilter: options?.seriesFilter,
                tierFilter: options?.tierFilter,
              },
            )
          : seedFilteredTierListView;

      return {
        ...board,
        settings: {
          ...currentSettings,
          boardLayout: "tier-list" as const,
          tierListExcludedColumnIds: excludedColumnIds,
          tierListAutoSeedExcludedColumnIds: autoSeedExcludedColumnIds,
          tierListView: nextTierListView,
          collapseCards: false,
          showTierHighlights: false,
          restoreCollapseCardsOnBoard: activeBoardSettings.collapseCards,
          restoreTierHighlightsOnBoard: activeBoardSettings.showTierHighlights,
        },
        updatedAt: new Date().toISOString(),
      };
    });

    latestBoardsRef.current = nextBoards;
    setBoards(nextBoards);
    setTierListSeedPromptState(null);

    queuePersistBoardState({
      boards: nextBoards,
      activeBoardId,
      cardsByColumn: latestCardsByColumnRef.current,
    });
  }

  function confirmTierListSeedPrompt() {
    if (!tierListSeedPromptState) {
      return;
    }

    applyTierListViewLayout({
      excludedColumnIds: tierListSeedPromptState.columns
        .filter((column) => column.mode === "exclude")
        .map((column) => column.id),
      autoSeedExcludedColumnIds: tierListSeedPromptState.columns
        .filter((column) => column.mode === "pool")
        .map((column) => column.id),
      seriesFilter: tierListSeedPromptState.seriesFilter,
      tierFilter: tierListSeedPromptState.tierFilter,
    });
  }

  function toggleBoardViewLayout() {
    if (activeBoardLayout === "tier-list") {
      const nextBoards = latestBoardsRef.current.map((board) =>
        board.id === activeBoardId
          ? {
              ...board,
              settings: {
                ...DEFAULT_BOARD_SETTINGS,
                ...board.settings,
                boardLayout: "board" as const,
                collapseCards: activeBoardSettings.restoreCollapseCardsOnBoard ?? activeBoardSettings.collapseCards,
                showTierHighlights:
                  activeBoardSettings.restoreTierHighlightsOnBoard ?? activeBoardSettings.showTierHighlights,
              },
              updatedAt: new Date().toISOString(),
            }
          : board,
      );

      latestBoardsRef.current = nextBoards;
      setBoards(nextBoards);

      queuePersistBoardState({
        boards: nextBoards,
        activeBoardId,
        cardsByColumn: latestCardsByColumnRef.current,
      });
      return;
    }

    const normalizedNextTierListView = normalizeTierListViewState(
      activeBoardSettings.tierListView,
      latestColumnsRef.current,
      latestCardsByColumnRef.current,
      tierListExcludedColumnIds,
    );
    const seedColumns = getTierListSeedColumns(
      tierListExcludedColumnIds,
      tierListAutoSeedExcludedColumnIds,
    );

    if (shouldSeedTierListFromKanban(normalizedNextTierListView) && seedColumns.length > 0) {
      setTierListSeedPromptState({ columns: seedColumns, seriesFilter, tierFilter: "all" });
      setIsActionsMenuOpen(false);
      setIsMobileActionsOpen(false);
      return;
    }

    applyTierListViewLayout();
  }

  function startEditingBoardTitle() {
    setBoardTitleDraft(activeBoardTitle);
    setIsEditingBoardTitle(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }

  function cancelEditingBoardTitle() {
    setIsEditingBoardTitle(false);
    setBoardTitleDraft("");
  }

  function saveBoardTitle() {
    const nextTitle = boardTitleDraft.trim();
    let nextBoardsSnapshot = latestBoardsRef.current;

    setBoards((current) => {
      const nextBoards = current.map((board) =>
        board.id === activeBoardId
          ? {
              ...board,
              title: nextTitle || board.title,
              settings: {
                ...board.settings,
                includeSeriesField: getDefaultBoardSettings(nextTitle || board.title).includeSeriesField,
                fieldDefinitions: normalizeFieldDefinitions(
                  board.settings.fieldDefinitions,
                  nextTitle || board.title,
                  board.settings,
                ).map((field) =>
                  field.builtInKey === "series"
                    ? {
                        ...field,
                        label:
                          getDefaultFieldDefinitions(nextTitle || board.title).find(
                            (defaultField) => defaultField.builtInKey === "series",
                          )?.label ?? field.label,
                      }
                    : field,
                ),
              },
              updatedAt: new Date().toISOString(),
            }
          : board,
      );

      latestBoardsRef.current = nextBoards;
      nextBoardsSnapshot = nextBoards;
      return nextBoards;
    });

    cancelEditingBoardTitle();
    void persistBoardState({
      boards: nextBoardsSnapshot,
      activeBoardId,
      cardsByColumn: latestCardsByColumnRef.current,
    });
  }

  const openCreateBoardModal = useCallback(() => {
    const suggestedTitle = "";
    setNewBoardTitle(suggestedTitle);
    setNewBoardSettings(getDefaultBoardSettings("New Board", "board"));
    setIsCreateBoardModalOpen(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
  }, []);

  const dismissWelcomeToNewBoard = useCallback(() => {
    hasDismissedWelcomeRef.current = true;
    setIsWelcomeModalOpen(false);
    setIsCreateBoardModalOpen(false);
    setNewBoardTitle("");
    setNewBoardSettings(getDefaultBoardSettings("New Board", "board"));

    const activeBoard = boards.find((board) => board.id === activeBoardId) ?? null;
    if (!activeBoard || isEphemeralStarterBoard(activeBoard)) {
      void resetToSignedOutBoard();
    }
  }, [activeBoardId, boards, resetToSignedOutBoard]);

  function createBoardFromModal() {
    const title = newBoardTitle.trim() || `Board ${boards.length + 1}`;
    const boardLayout: BoardLayout = "board";
    const nextBoard: SavedBoard = {
      ...createEmptyBoard(title, boardLayout),
      settings: {
        ...getDefaultBoardSettings(title, boardLayout),
        ...newBoardSettings,
        boardLayout,
        fieldDefinitions: normalizeFieldDefinitions(newBoardSettings.fieldDefinitions, title, newBoardSettings),
      },
    };
    const nextBoards = [...boards, nextBoard];

    skipNextHistoryRef.current = true;
    latestBoardsRef.current = nextBoards;
    latestActiveBoardIdRef.current = nextBoard.id;
    latestColumnsRef.current = nextBoard.columns;
    latestCardsByColumnRef.current = nextBoard.cardsByColumn;
    setBoards(nextBoards);
    setActiveBoardId(nextBoard.id);
    setColumns(nextBoard.columns);
    setCardsByColumn(nextBoard.cardsByColumn);
    setHistory([]);
    setNewBoardTitle("");
    setNewBoardSettings(getDefaultBoardSettings("New Board", "board"));
    setIsCreateBoardModalOpen(false);
    setIsBoardsMenuOpen(false);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsMaintenanceMenuOpen(false);
    queuePersistBoardState({
      boards: nextBoards,
      activeBoardId: nextBoard.id,
      columns: nextBoard.columns,
      cardsByColumn: nextBoard.cardsByColumn,
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function openTierListConversionModal() {
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsMaintenanceMenuOpen(false);

    if (activeBoardLayout === "tier-list") {
      setTierListConversionState({
        mode: "to-board",
        sourceBoardId: activeBoardId,
        selectedColumnIds: [],
      });
      return;
    }

    const selectableColumnIds = columns
      .filter((column) => !column.mirrorsEntireBoard)
      .map((column) => column.id);

    setTierListConversionState({
      mode: "to-tier-list",
      sourceBoardId: activeBoardId,
      selectedColumnIds: selectableColumnIds,
    });
  }

  function createBoardCopyFromConversion(nextBoard: SavedBoard) {
    const nextBoards = [...boards, nextBoard];

    skipNextHistoryRef.current = true;
    previousSnapshotRef.current = {
      columns: nextBoard.columns,
      cardsByColumn: nextBoard.cardsByColumn,
    };
    latestBoardsRef.current = nextBoards;
    latestActiveBoardIdRef.current = nextBoard.id;
    latestColumnsRef.current = nextBoard.columns;
    latestCardsByColumnRef.current = nextBoard.cardsByColumn;
    setBoards(nextBoards);
    setActiveBoardId(nextBoard.id);
    setColumns(nextBoard.columns);
    setCardsByColumn(nextBoard.cardsByColumn);
    setHistory([]);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
    setTierRowOptionsState(null);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsMaintenanceMenuOpen(false);
    setTierListConversionState(null);
    queuePersistBoardState({
      boards: nextBoards,
      activeBoardId: nextBoard.id,
      columns: nextBoard.columns,
      cardsByColumn: nextBoard.cardsByColumn,
    });
  }

  function convertActiveBoardToTierList() {
    if (!tierListConversionState || tierListConversionState.mode !== "to-tier-list") {
      return;
    }

    const tierSnapshot = createTierListBoardSnapshot();
    const unsortedColumnId = tierSnapshot.columns[tierSnapshot.columns.length - 1]?.id;

    if (!unsortedColumnId) {
      return;
    }

    const seenItemIds = new Set<string>();
    const flattenedCards: CardEntry[] = [];
    const selectedColumnIds = new Set(tierListConversionState.selectedColumnIds);

    for (const column of columns) {
      if (column.mirrorsEntireBoard || !selectedColumnIds.has(column.id)) {
        continue;
      }

      for (const card of cardsByColumn[column.id] ?? []) {
        if (seenItemIds.has(card.itemId)) {
          continue;
        }
        seenItemIds.add(card.itemId);
        flattenedCards.push({
          ...card,
          mirroredFromEntryId: undefined,
        });
      }
    }

    const nextCardsByColumn = {
      ...tierSnapshot.cardsByColumn,
      [unsortedColumnId]: flattenedCards,
    };

    const nextBoardTitle = `${activeBoardTitle} Tier List`;
    const nextBoard: SavedBoard = {
      ...createEmptyBoard(nextBoardTitle, "tier-list"),
      title: nextBoardTitle,
      settings: {
        ...getDefaultBoardSettings(nextBoardTitle, "tier-list"),
        ...activeBoardSettings,
        boardLayout: "tier-list",
        collapseCards: false,
        showTierHighlights: false,
        publicShare: normalizePublicShareSettings(undefined),
        fieldDefinitions: normalizeFieldDefinitions(activeBoardFieldDefinitions, nextBoardTitle, {
          ...activeBoardSettings,
          boardLayout: "tier-list",
        }),
      },
      columns: tierSnapshot.columns,
      cardsByColumn: nextCardsByColumn,
    };

    createBoardCopyFromConversion(nextBoard);
  }

  function convertActiveBoardToKanbanBoard() {
    if (!tierListConversionState || tierListConversionState.mode !== "to-board") {
      return;
    }

    const { rankedCards, unsortedCards } = getTierListRankedCards(columns, cardsByColumn);
    const rankedColumn = createColumnDefinition(1, "Ranked");
    const backlogColumn = createColumnDefinition(2, "Backlog");
    const nextBoardTitle = `${activeBoardTitle} Board`;
    const nextColumns = [rankedColumn, backlogColumn];
    const nextCardsByColumn = {
      [rankedColumn.id]: rankedCards.map((card) => ({
        ...card,
        mirroredFromEntryId: undefined,
      })),
      [backlogColumn.id]: unsortedCards.map((card) => ({
        ...card,
        mirroredFromEntryId: undefined,
      })),
    };

    const nextBoard: SavedBoard = {
      ...createEmptyBoard(nextBoardTitle, "board"),
      title: nextBoardTitle,
      settings: {
        ...getDefaultBoardSettings(nextBoardTitle, "board"),
        ...activeBoardSettings,
        boardLayout: "board",
        publicShare: normalizePublicShareSettings(undefined),
        fieldDefinitions: normalizeFieldDefinitions(activeBoardFieldDefinitions, nextBoardTitle, {
          ...activeBoardSettings,
          boardLayout: "board",
        }),
      },
      columns: nextColumns,
      cardsByColumn: nextCardsByColumn,
    };

    createBoardCopyFromConversion(nextBoard);
  }

  function requestDeleteBoard(boardId = activeBoardId) {
    const board = boards.find((item) => item.id === boardId);

    if (!board || boards.length <= 1) {
      return;
    }

    setPendingBoardDelete(board);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsBoardsMenuOpen(false);
  }

  function confirmDeleteBoard() {
    if (!pendingBoardDelete) {
      return;
    }

    const remainingBoards = boards.filter((board) => board.id !== pendingBoardDelete.id);
    const nextActiveBoard =
      remainingBoards.find((board) => board.id === activeBoardId) ??
      remainingBoards[0] ??
      null;

    if (!nextActiveBoard) {
      setPendingBoardDelete(null);
      return;
    }

    skipNextHistoryRef.current = true;
    latestBoardsRef.current = remainingBoards;
    latestActiveBoardIdRef.current = nextActiveBoard.id;
    latestColumnsRef.current = nextActiveBoard.columns;
    latestCardsByColumnRef.current = nextActiveBoard.cardsByColumn;
    setBoards(remainingBoards);
    setActiveBoardId(nextActiveBoard.id);
    setColumns(nextActiveBoard.columns);
    setCardsByColumn(nextActiveBoard.cardsByColumn);
    setHistory([]);
    setPendingBoardDelete(null);
    void persistBoardState({
      boards: remainingBoards,
      activeBoardId: nextActiveBoard.id,
      columns: nextActiveBoard.columns,
      cardsByColumn: nextActiveBoard.cardsByColumn,
    });
  }

  function createColumnDefinition(nextIndex: number, title?: string): ColumnDefinition {
    return {
      id: makeId("column"),
      title: title?.trim() || `New Column ${nextIndex}`,
      description: "",
      type: "ranked",
      accent: COLUMN_ACCENTS[(nextIndex - 1) % COLUMN_ACCENTS.length] ?? COLUMN_ACCENTS[0],
    };
  }

  function addTierListRowAt(insertIndex: number) {
    updateActiveTierListView((current) => {
      const nextIndex = current.rows.length + 1;
      const nextRow: TierListRowDefinition = {
        id: makeId("tier-row"),
        title: `New Row ${nextIndex}`,
        accent: COLUMN_ACCENTS[(nextIndex - 1) % COLUMN_ACCENTS.length] ?? COLUMN_ACCENTS[0],
      };
      const nextRows = [...current.rows];
      nextRows.splice(insertIndex, 0, nextRow);

      return {
        rows: nextRows,
        entryIdsByRow: {
          ...current.entryIdsByRow,
          [nextRow.id]: [],
        },
      };
    });
    setTierRowOptionsState(null);
  }

  function openTierRowOptions(columnId: string, anchorRect: DOMRect) {
    setTierRowOptionsState({ rowId: columnId, anchorRect });
  }

  function openTierRowAddChooser(rowId: string, insertIndex: number) {
    const row = normalizedTierListView.rows.find((item) => item.id === rowId);

    if (!row) {
      return;
    }

    setTierRowAddState({
      rowId,
      rowTitle: row.title,
      insertIndex,
    });
  }

  function insertCardFromPoolIntoTierRow(entryId: string) {
    if (!tierRowInsertState) {
      return;
    }

    updateActiveTierListView((current) => {
      const poolRowId = getTierListPoolRowId(current.rows);
      const sourceRowId = findTierListRowIdForEntry(entryId, current);

      if (!sourceRowId || sourceRowId !== poolRowId) {
        return current;
      }

      const nextEntryIdsByRow = Object.fromEntries(
        current.rows.map((row) => [row.id, [...(current.entryIdsByRow[row.id] ?? [])]]),
      ) as Record<string, string[]>;

      nextEntryIdsByRow[sourceRowId] = nextEntryIdsByRow[sourceRowId].filter(
        (currentEntryId) => currentEntryId !== entryId,
      );

      const targetEntryIds = [...(nextEntryIdsByRow[tierRowInsertState.rowId] ?? [])];
      const nextInsertIndex = Math.max(
        0,
        Math.min(targetEntryIds.length, tierRowInsertState.insertIndex),
      );
      targetEntryIds.splice(nextInsertIndex, 0, entryId);
      nextEntryIdsByRow[tierRowInsertState.rowId] = targetEntryIds;

      return {
        ...current,
        entryIdsByRow: nextEntryIdsByRow,
      };
    });

    setTierRowInsertState(null);
  }

  function requestDeleteTierRow(columnId: string) {
    const row = normalizedTierListView.rows.find((item) => item.id === columnId);
    if (!row) {
      return;
    }

    setPendingColumnDelete({ id: row.id, title: row.title });
    setTierRowOptionsState(null);
  }

  function openDuplicateCleanupModal(scopeColumnId?: string) {
    const suggestions: DuplicateCleanupSuggestion[] = [];
    const scopedColumns = scopeColumnId ? columns.filter((column) => column.id === scopeColumnId) : columns;
    const grouped = new Map<string, Array<{ columnId: string; columnTitle: string; card: CardEntry }>>();

    for (const column of scopedColumns) {
      for (const card of cardsByColumn[column.id] ?? []) {
        if (card.mirroredFromEntryId) {
          continue;
        }

        const normalizedTitle = normalizeTitleForComparison(card.title);

        if (!normalizedTitle) {
          continue;
        }

        const current = grouped.get(normalizedTitle) ?? [];
        current.push({
          columnId: column.id,
          columnTitle: column.title,
          card,
        });
        grouped.set(normalizedTitle, current);
      }
    }

    for (const [normalizedTitle, matchingCards] of grouped.entries()) {
      if (matchingCards.length < 2) {
        continue;
      }

      const sorted = [...matchingCards].sort((left, right) => getCardContentScore(right.card) - getCardContentScore(left.card));
      const keepEntry = sorted[0];

      for (const removeEntry of sorted.slice(1)) {
        suggestions.push({
          id: `${removeEntry.columnId}-${removeEntry.card.entryId}`,
          columnId: removeEntry.columnId,
          columnTitle: removeEntry.columnTitle,
          keepColumnTitle: keepEntry.columnTitle,
          normalizedTitle,
          keepCard: keepEntry.card,
          removeCard: removeEntry.card,
        });
      }
    }

    setDuplicateCleanupSuggestions(suggestions);
    setIsDuplicateCleanupModalOpen(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
  }

  function removeDuplicateCleanupSuggestion(suggestionId: string) {
    setDuplicateCleanupSuggestions((current) => current.filter((suggestion) => suggestion.id !== suggestionId));
  }

  function applyDuplicateCleanupSuggestions() {
    const removalsByColumn = new Map<string, Set<string>>();

    for (const suggestion of duplicateCleanupSuggestions) {
      const current = removalsByColumn.get(suggestion.columnId) ?? new Set<string>();
      current.add(suggestion.removeCard.entryId);
      removalsByColumn.set(suggestion.columnId, current);
    }

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [columnId, cards] of Object.entries(current)) {
        const removals = removalsByColumn.get(columnId);
        nextState[columnId] = removals
          ? cards.filter((card) => !removals.has(card.entryId))
          : cards;
      }

      return nextState;
    });

    setIsDuplicateCleanupModalOpen(false);
    setDuplicateCleanupSuggestions([]);
    queuePersistBoardState();
  }

  function openTitleTidyModal(scopeColumnId?: string) {
    const suggestions: TitleTidySuggestion[] = [];
    const scopedColumns = getSeriesScrapeScopedColumns(columns, scopeColumnId);

    for (const column of scopedColumns) {
      for (const card of cardsByColumn[column.id] ?? []) {
        const proposedTitle = getSuggestedTitleCleanup(card.title);

        if (!proposedTitle) {
          continue;
        }

        suggestions.push({
          id: `${column.id}-${card.entryId}`,
          columnId: column.id,
          columnTitle: column.title,
          entryId: card.entryId,
          itemId: card.itemId,
          originalTitle: card.title,
          proposedTitle,
        });
      }
    }

    setTitleTidySuggestions(suggestions);
    setIsTitleTidyModalOpen(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);
  }

  function updateTitleTidySuggestion(suggestionId: string, proposedTitle: string) {
    setTitleTidySuggestions((current) =>
      current.map((suggestion) =>
        suggestion.id === suggestionId
          ? {
              ...suggestion,
              proposedTitle,
            }
          : suggestion,
      ),
    );
  }

  function removeTitleTidySuggestion(suggestionId: string) {
    setTitleTidySuggestions((current) => current.filter((suggestion) => suggestion.id !== suggestionId));
  }

  function applyTitleTidySuggestions() {
    const titleUpdates = new Map(
      titleTidySuggestions
        .map((suggestion) => [suggestion.itemId, suggestion.proposedTitle.trim()] as const)
        .filter(([, title]) => title.length > 0),
    );

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [columnId, cards] of Object.entries(current)) {
        nextState[columnId] = cards.map((card) => {
          const updatedTitle = titleUpdates.get(card.itemId);
          return updatedTitle ? { ...card, title: updatedTitle } : card;
        });
      }

      return nextState;
    });

    setIsTitleTidyModalOpen(false);
    setTitleTidySuggestions([]);
    queuePersistBoardState();
  }

  async function buildSeriesScrapeSuggestions(scopeColumnId?: string) {
    const existingSeries = Array.from(
      new Set(
        Object.values(cardsByColumn)
          .flat()
          .map((card) => card.series.trim())
        .filter(Boolean),
      ),
    );
    const scopedColumns = scopeColumnId
      ? columns.filter((column) => column.id === scopeColumnId)
      : columns;
    const cardsToInspect = scopedColumns.flatMap((column) =>
      (cardsByColumn[column.id] ?? [])
        .filter((card) => scopeColumnId || !card.mirroredFromEntryId)
        .map((card) => ({
          columnId: column.id,
          columnTitle: column.title,
          card,
        })),
    );

    const suggestions = await Promise.all(
      cardsToInspect.map(async ({ columnId, columnTitle, card }) => {
        const currentSeries = card.series.trim();
        if (currentSeries.length > 0) {
          return null;
        }

        const suggestedSeries =
          getSuggestedSeriesFromTitle(card.title, existingSeries) ||
          "";

        const shouldSuggestSeries =
          Boolean(suggestedSeries) && suggestedSeries.trim() !== currentSeries;

        if (!shouldSuggestSeries) {
          return null;
        }

        return {
          id: `${columnId}-${card.entryId}`,
          columnId,
          columnTitle,
          entryId: card.entryId,
          itemId: card.itemId,
          title: card.title,
          imageUrl: card.imageUrl,
          proposedSeries: shouldSuggestSeries ? suggestedSeries : currentSeries,
        } satisfies SeriesScrapeSuggestion;
      }),
    );

    return suggestions.filter((suggestion): suggestion is SeriesScrapeSuggestion => Boolean(suggestion));
  }

  function buildSeriesScrapeFallbackSuggestions(scopeColumnId?: string) {
    const existingSeries = Array.from(
      new Set(
        Object.values(cardsByColumn)
          .flat()
          .map((card) => card.series.trim())
          .filter(Boolean),
      ),
    );
    const scopedColumns = getSeriesScrapeScopedColumns(columns, scopeColumnId);

    return scopedColumns.flatMap((column) =>
      (cardsByColumn[column.id] ?? []).flatMap((card) => {
        if (!scopeColumnId && card.mirroredFromEntryId) {
          return [];
        }

        const currentSeries = card.series.trim();
        if (currentSeries.length > 0) {
          return null;
        }

        const heuristicSeries = getSuggestedSeriesFromTitle(card.title, existingSeries) ?? "";

        return [{
          id: `${column.id}-${card.entryId}`,
          columnId: column.id,
          columnTitle: column.title,
          entryId: card.entryId,
          itemId: card.itemId,
          title: card.title,
          imageUrl: card.imageUrl,
          proposedSeries: heuristicSeries || currentSeries,
        }];
      }).filter((suggestion): suggestion is SeriesScrapeSuggestion => Boolean(suggestion)),
    );
  }

  function openSeriesScrapeModal(scopeColumnId?: string) {
    setOpenColumnMenuId(null);
    setSeriesScrapeScopeColumnId(scopeColumnId);
    setSeriesScrapeSuggestions([]);
    setIsSeriesScrapeModalOpen(true);
    setIsSeriesScrapeLoading(true);
    setIsActionsMenuOpen(false);
    setIsMobileActionsOpen(false);
    setOpenColumnMenuId(null);
    setOpenColumnSortMenuId(null);
    setOpenColumnFilterMenuId(null);
    setOpenColumnMirrorMenuId(null);
    setOpenColumnMaintenanceMenuId(null);

    void buildSeriesScrapeSuggestions(scopeColumnId)
      .then((suggestions) => {
        setSeriesScrapeSuggestions(suggestions);
      })
      .finally(() => {
        setIsSeriesScrapeLoading(false);
      });
  }

  function updateSeriesScrapeSuggestion(suggestionId: string, proposedSeries: string) {
    setSeriesScrapeSuggestions((current) =>
      current.map((suggestion) =>
        suggestion.id === suggestionId
          ? {
              ...suggestion,
              proposedSeries,
            }
          : suggestion,
      ),
    );
  }

  function removeSeriesScrapeSuggestion(suggestionId: string) {
    setSeriesScrapeSuggestions((current) => current.filter((suggestion) => suggestion.id !== suggestionId));
  }

  function applySeriesScrapeSuggestions() {
    const suggestionUpdates = new Map(
      seriesScrapeSuggestions.map((suggestion) => [
        suggestion.itemId,
        {
          series: suggestion.proposedSeries.trim(),
        },
      ]),
    );

    let nextStateSnapshot: Record<string, CardEntry[]> | null = null;

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [columnId, cards] of Object.entries(current)) {
        nextState[columnId] = cards.map((card) => {
          const updatedValues = suggestionUpdates.get(card.itemId);

          if (!updatedValues) {
            return card;
          }

          return {
            ...card,
            series: updatedValues.series || card.series,
          };
        });
      }

      latestCardsByColumnRef.current = nextState;
      nextStateSnapshot = nextState;
      return nextState;
    });

    setIsSeriesScrapeModalOpen(false);
    setSeriesScrapeSuggestions([]);
    setSeriesScrapeScopeColumnId(undefined);

    if (nextStateSnapshot) {
      void persistBoardState({ cardsByColumn: nextStateSnapshot });
      queuePersistBoardState({ cardsByColumn: nextStateSnapshot });
    } else {
      queuePersistBoardState();
    }
  }

  async function buildThumbnailScrapeSuggestions(scopeColumnId?: string) {
    const scopedColumns = getSeriesScrapeScopedColumns(columns, scopeColumnId);
    const cardsToInspect = scopedColumns.flatMap((column) =>
      (cardsByColumn[column.id] ?? [])
        .filter((card) => (scopeColumnId || !card.mirroredFromEntryId) && card.imageUrl.trim().length === 0)
        .map((card) => ({ columnId: column.id, columnTitle: column.title, card })),
    );

    const suggestions = await Promise.all(
      cardsToInspect.map(async ({ columnId, columnTitle, card }) => {
        // Title only as the query: appending the series shifted the
        // exact-title web search onto the wrong entry's art. The series
        // rides along as context for the sources that tolerate it.
        const params = new URLSearchParams({ q: card.title.trim() });
        const series = card.series.trim();
        if (series) {
          params.set("series", series);
        }
        let candidates: ThumbnailScrapeSuggestion["candidates"] = [];

        try {
          const response = await fetch(`/api/thumbnail?${params.toString()}`);
          if (response.ok) {
            const data = (await response.json()) as { candidates?: ThumbnailScrapeSuggestion["candidates"] };
            candidates = data.candidates ?? [];
          }
        } catch {
          candidates = [];
        }

        if (candidates.length === 0) {
          return null;
        }

        return {
          id: `${columnId}-${card.entryId}`,
          columnId,
          columnTitle,
          entryId: card.entryId,
          itemId: card.itemId,
          title: card.title,
          proposedImageUrl: candidates[0].url,
          candidates,
        } satisfies ThumbnailScrapeSuggestion;
      }),
    );

    return suggestions.filter((suggestion): suggestion is ThumbnailScrapeSuggestion => Boolean(suggestion));
  }

  function buildThumbnailScrapeFallbackSuggestions(scopeColumnId?: string) {
    const scopedColumns = getSeriesScrapeScopedColumns(columns, scopeColumnId);

    return scopedColumns.flatMap((column) =>
      (cardsByColumn[column.id] ?? []).flatMap((card) => {
        if ((!scopeColumnId && card.mirroredFromEntryId) || card.imageUrl.trim().length > 0) {
          return [];
        }

        return [{
          id: `${column.id}-${card.entryId}`,
          columnId: column.id,
          columnTitle: column.title,
          entryId: card.entryId,
          itemId: card.itemId,
          title: card.title,
          proposedImageUrl: "",
          candidates: [],
        }];
      }),
    );
  }

  function openThumbnailScrapeModal(scopeColumnId?: string) {
    setOpenColumnMenuId(null);
    setThumbnailScrapeScopeColumnId(scopeColumnId);
    setThumbnailScrapeSuggestions([]);
    setIsThumbnailScrapeModalOpen(true);
    setIsThumbnailScrapeLoading(true);

    void buildThumbnailScrapeSuggestions(scopeColumnId)
      .then((suggestions) => {
        setThumbnailScrapeSuggestions(suggestions);
      })
      .finally(() => {
        setIsThumbnailScrapeLoading(false);
      });
  }

  function updateThumbnailScrapeSuggestion(suggestionId: string, proposedImageUrl: string) {
    setThumbnailScrapeSuggestions((current) =>
      current.map((suggestion) =>
        suggestion.id === suggestionId ? { ...suggestion, proposedImageUrl } : suggestion,
      ),
    );
  }

  function removeThumbnailScrapeSuggestion(suggestionId: string) {
    setThumbnailScrapeSuggestions((current) => current.filter((suggestion) => suggestion.id !== suggestionId));
  }

  function applyThumbnailScrapeSuggestions() {
    const suggestionUpdates = new Map(
      thumbnailScrapeSuggestions
        .filter((suggestion) => suggestion.proposedImageUrl.trim().length > 0)
        .map((suggestion) => [suggestion.itemId, suggestion.proposedImageUrl.trim()]),
    );

    let nextStateSnapshot: Record<string, CardEntry[]> | null = null;

    setCardsByColumn((current) => {
      const nextState: Record<string, CardEntry[]> = {};

      for (const [columnId, cards] of Object.entries(current)) {
        nextState[columnId] = cards.map((card) => {
          const nextImageUrl = suggestionUpdates.get(card.itemId);

          if (!nextImageUrl) {
            return card;
          }

          return {
            ...card,
            imageUrl: nextImageUrl,
            imageStoragePath: undefined,
            mobileBoardImageUrl: undefined,
            mobileTierListImageUrl: undefined,
          };
        });
      }

      latestCardsByColumnRef.current = nextState;
      nextStateSnapshot = nextState;
      return nextState;
    });

    setIsThumbnailScrapeModalOpen(false);
    setThumbnailScrapeSuggestions([]);
    setThumbnailScrapeScopeColumnId(undefined);

    if (nextStateSnapshot) {
      void persistBoardState({ cardsByColumn: nextStateSnapshot });
      queuePersistBoardState({ cardsByColumn: nextStateSnapshot });
    } else {
      queuePersistBoardState();
    }
  }

  async function handleImportTrelloBoard(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    try {
      const fileText = await file.text();
      const importedBoard = parseTrelloBoardExport(fileText);
      let importedCardsByColumn = importedBoard.cardsByColumn;

      if (supabase && currentUser) {
        importedCardsByColumn = await Promise.all(
          Object.entries(importedBoard.cardsByColumn).map(async ([columnId, columnCards]) => {
            const localizedCards = await Promise.all(
              columnCards.map(async (card) => {
                const remoteImageUrl = card.imageUrl.trim();

                if (!remoteImageUrl || card.imageStoragePath || !isLocalizableRemoteArtworkUrl(remoteImageUrl)) {
                  return card;
                }

                try {
                  const response = await fetch(getArtworkProxyUrl(remoteImageUrl), {
                    credentials: "same-origin",
                  });

                  if (!response.ok) {
                    return card;
                  }

                  const artworkBlob = await response.blob();

                  if (!artworkBlob.type.startsWith("image/")) {
                    return card;
                  }

                  const uploaded = await uploadArtworkToStorage(
                    supabase,
                    currentUser.id,
                    artworkBlob,
                    getFilenameFromRemoteImageUrl(remoteImageUrl),
                  );

                  return {
                    ...card,
                    imageUrl: uploaded.publicUrl,
                    imageStoragePath: uploaded.path,
                  };
                } catch {
                  return card;
                }
              }),
            );

            return [columnId, localizedCards] as const;
          }),
        ).then((entries) => Object.fromEntries(entries));
      }

      const nextBoards = latestBoardsRef.current.map((board) =>
        board.id === activeBoardId
          ? {
              ...board,
              columns: importedBoard.columns,
              cardsByColumn: importedCardsByColumn,
              updatedAt: new Date().toISOString(),
            }
          : board,
      );
      const nextActiveBoard =
        nextBoards.find((board) => board.id === activeBoardId) ?? nextBoards[0];

      latestBoardsRef.current = nextBoards;
      latestColumnsRef.current = importedBoard.columns;
      latestCardsByColumnRef.current = importedCardsByColumn;
      setColumns(importedBoard.columns);
      setCardsByColumn(importedCardsByColumn);
      setBoards(nextBoards);
      if (nextActiveBoard) {
        latestActiveBoardIdRef.current = nextActiveBoard.id;
        setActiveBoardId(nextActiveBoard.id);
      }
      setSearchTerm("");
      setSeriesFilter("");
      setOpenColumnMenuId(null);
      cancelEditingCard();
      cancelEditingColumn();
      setIsImportModalOpen(false);
      void persistBoardState({
        boards: nextBoards,
        activeBoardId: nextActiveBoard?.id ?? activeBoardId,
        columns: importedBoard.columns,
        cardsByColumn: importedCardsByColumn,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The Trello export could not be imported.";
      window.alert(message);
    } finally {
      event.target.value = "";
    }
  }

  const content = (
    <div
      className={clsx(
        "h-dvh overflow-hidden pt-[env(safe-area-inset-top)] transition-colors sm:h-auto sm:min-h-dvh sm:overflow-visible",
        isDarkMode ? "bg-transparent text-slate-100" : "bg-transparent text-slate-950",
      )}
    >
      <div
        className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[300] flex justify-center px-3"
        role="status"
      >
        {mobileUndoNotice ? (
          <button
            className={clsx(
              "pointer-events-auto max-w-[min(92vw,34rem)] wrap-anywhere rounded-full px-4 py-2 text-center text-sm font-semibold",
              isDarkMode ? "bg-slate-800 text-slate-100" : "bg-slate-950 text-white",
            )}
            onClick={() => showMobileUndoNotice(null)}
            type="button"
          >
            {mobileUndoNotice}
          </button>
        ) : null}
      </div>
      {pendingUndoLabel ? (
        <div className="fixed inset-0 z-[400] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div
            className={clsx(
              "w-[min(92vw,22rem)] rounded-[26px] border p-5 shadow-[0_24px_60px_rgba(19,27,68,0.3)]",
              isDarkMode ? "border-white/10 bg-slate-900 text-slate-100" : "border-slate-200 bg-white text-slate-900",
            )}
            role="alertdialog"
            aria-label="Confirm undo"
          >
            <h2 className="text-base font-bold">Undo this change?</h2>
            <p className={clsx("mt-2 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
              This will undo: <span className="font-semibold">{pendingUndoLabel}</span>.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                className={clsx(
                  "inline-flex flex-1 items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                  isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200" : "bg-slate-950 text-white hover:bg-slate-800",
                )}
                onClick={confirmUndo}
                type="button"
              >
                <RotateCcw className="h-4 w-4" />
                Undo
              </button>
              <button
                className={clsx(
                  "inline-flex flex-1 items-center justify-center rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                  isDarkMode ? "border-white/10 text-slate-200 hover:border-white/40" : "border-slate-200 text-slate-700 hover:border-slate-950",
                )}
                onClick={() => setPendingUndoLabel(null)}
                type="button"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <main
        className={clsx(
          "mx-auto flex h-dvh min-h-0 w-full max-w-[1700px] flex-col gap-3 overflow-hidden px-0 pb-[calc(env(safe-area-inset-bottom)+0.1rem)] pt-4 sm:min-h-dvh sm:gap-6 sm:overflow-visible sm:px-6 sm:pb-[calc(env(safe-area-inset-bottom)+0.25rem)] sm:pt-6 lg:px-8",
          activeBoardLayout === "board" && "max-sm:h-full max-lg:px-1",
        )}
      >
        <datalist id="series-suggestions">
          {allSeries.map((series) => (
            <option key={series} value={series} />
          ))}
        </datalist>

        <section
          className={clsx(
            "grid min-h-0 w-full min-w-0 gap-3 sm:gap-4",
            activeBoardLayout === "board" && "max-sm:flex-1 max-sm:grid-rows-[auto_minmax(0,1fr)]",
          )}
        >
          <div className="hidden">
            <div className="flex flex-col items-center gap-4">
              <div className="grid w-full max-w-5xl grid-cols-2 gap-3 sm:grid-cols-[1fr_260px_auto_auto] sm:gap-4">
                <div className="relative">
                  <input
                    className={clsx(
                      "w-full rounded-2xl border py-3 pl-4 pr-11 outline-none transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950/60 text-white placeholder:text-slate-500 focus:border-white/40"
                        : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                    )}
                    placeholder="Search title or series"
                    value={searchTerm}
                    onChange={(event) => setSearchTerm(event.target.value)}
                  />
                  {searchTerm ? (
                    <button
                      aria-label="Clear search"
                      className={clsx(
                        "absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full transition",
                        isDarkMode
                          ? "text-slate-400 hover:bg-white/10 hover:text-white"
                          : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
                      )}
                      onClick={() => setSearchTerm("")}
                      type="button"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>

                <SeriesFilterButton
                  allSeries={allSeries}
                  className="min-w-0"
                  currentSeriesFilter={seriesFilter}
                  isDarkMode={isDarkMode}
                  isOpen={isHeaderSeriesMenuOpen}
                  onSelect={(series) => {
                    setSeriesFilter(series);
                    setIsHeaderSeriesMenuOpen(false);
                  }}
                  onToggle={() => setIsHeaderSeriesMenuOpen((current) => !current)}
                />
                <button
                  className={clsx(
                    "inline-flex items-center justify-center gap-2 rounded-2xl border px-3 py-3 text-sm font-semibold transition sm:px-4",
                    isDarkMode
                      ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40 disabled:border-white/10 disabled:text-slate-500"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950 disabled:border-slate-200 disabled:text-slate-400",
                  )}
                  disabled={history.length === 0}
                  onClick={requestUndo}
                  type="button"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Undo</span>
                </button>
                <div className="relative" data-actions-menu-root="true">
                  <button
                    aria-label="Settings"
                    className={clsx(
                      "inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-2xl border px-4 transition sm:w-auto",
                      isDarkMode
                        ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                    )}
                    onClick={() => {
                      setIsBoardsMenuOpen(false);
                      setIsActionsMenuOpen((current) => !current);
                    }}
                    type="button"
                  >
                    <Settings2 className="h-4 w-4" />
                    <span>Settings</span>
                  </button>
                  {isActionsMenuOpen ? (
                    <ViewportMenuPanel
                      data-actions-menu-root="true"
                      className={clsx(
                        "z-[260] min-w-[220px] rounded-3xl border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.2)] backdrop-blur",
                        isDarkMode
                          ? "border-white/10 bg-slate-950/95 text-slate-100"
                          : "border-slate-200 bg-white/95 text-slate-700",
                      )}
                    >
                      <button
                        className={clsx(
                          "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                          isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                        )}
                        onClick={openShareModal}
                        type="button"
                      >
                        <Share2 className="h-4 w-4" />
                        Share
                      </button>
                          <div className="rounded-2xl">
                            <MenuSectionButton
                              icon={<Sparkles className="h-4 w-4" />}
                              label="Customization"
                              isDarkMode={isDarkMode}
                              isOpen={isCustomizationMenuOpen}
                              onClick={() => {
                                setIsCustomizationMenuOpen((current) => !current);
                                setIsMaintenanceMenuOpen(false);
                                setIsTransferMenuOpen(false);
                              }}
                            />
                        {isCustomizationMenuOpen ? (
                          <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                activeBoardLayout === "tier-list"
                                  ? "cursor-not-allowed opacity-45"
                                  : isDarkMode
                                    ? "hover:bg-white/10"
                                    : "hover:bg-white",
                              )}
                              disabled={activeBoardLayout === "tier-list"}
                              onClick={toggleCollapseCardsSetting}
                              type="button"
                            >
                              <span>Compact View</span>
                              <span className="text-xs opacity-70">{activeBoardSettings.collapseCards ? "On" : "Off"}</span>
                            </button>
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                activeBoardLayout === "tier-list"
                                  ? "cursor-not-allowed opacity-45"
                                  : isDarkMode
                                    ? "hover:bg-white/10"
                                    : "hover:bg-white",
                              )}
                              disabled={activeBoardLayout === "tier-list"}
                              onClick={() => updateActiveBoardSettings({ showTierHighlights: !activeBoardSettings.showTierHighlights })}
                              type="button"
                            >
                              <span>Tier Highlights</span>
                              <span className="text-xs opacity-70">{activeBoardSettings.showTierHighlights ? "On" : "Off"}</span>
                            </button>
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                              )}
                              onClick={toggleBoardViewLayout}
                              type="button"
                            >
                              <span>Tier List View</span>
                              <span className="text-xs opacity-70">{activeBoardLayout === "tier-list" ? "Tier List" : "Kanban"}</span>
                            </button>
                            {renderTierListCustomizationControls()}
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                              )}
                              onClick={promptForCardLabel}
                              type="button"
                            >
                              <span>Card Label</span>
                              <span className="text-xs opacity-70">{activeBoardSettings.cardLabel?.trim() || boardVocabulary.singular}</span>
                            </button>
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                              )}
                              onClick={() => setIsBoardIconModalOpen(true)}
                              type="button"
                            >
                              <span>Board Icon</span>
                              {renderBoardIcon(boardIconKeysById.get(activeBoardId) ?? "game", activeBoard.settings?.boardIconUrl, "h-4 w-4")}
                            </button>
                            <button
                              className={clsx(
                                "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                              )}
                              onClick={() => {
                                setIsBoardFieldSettingsModalOpen(true);
                                setIsActionsMenuOpen(false);
                                setIsMobileActionsOpen(false);
                              }}
                              type="button"
                            >
                              <span>Fields</span>
                              <Settings2 className="h-4 w-4 opacity-70" />
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <div className="rounded-2xl">
                        <MenuSectionButton
                          icon={<Wrench className="h-4 w-4" />}
                          label="Maintenance"
                          isDarkMode={isDarkMode}
                          isOpen={isMaintenanceMenuOpen}
                          onClick={() => {
                            setIsMaintenanceMenuOpen((current) => !current);
                            setIsBoardsMenuOpen(false);
                            setIsCustomizationMenuOpen(false);
                            setIsTransferMenuOpen(false);
                          }}
                        />
                        {isMaintenanceMenuOpen ? (
                          <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                            <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openDuplicateCleanupModal()} type="button">
                              <Trash2 className="h-4 w-4" />
                              Delete Duplicates
                            </button>
                            <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openTitleTidyModal()} type="button">
                              <Sparkles className="h-4 w-4" />
                              Tidy Titles
                            </button>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openSeriesScrapeModal(); }} type="button">
                                  <WandSparkles className="h-4 w-4" />
                                  Series Scraper
                                </button>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openThumbnailScrapeModal(); }} type="button">
                                  <ImagePlus className="h-4 w-4" />
                                  Thumbnail Scraper
                                </button>
                                {activeBoardLayout === "tier-list" ? (
                                  <>
                                    <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={syncKanbanCardsToTierListPool} type="button">
                                      <ArrowLeftRight className="h-4 w-4" />
                                      Sync Kanban to Tier List
                                    </button>
                                    <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={resetTierListToPool} type="button">
                                      <RotateCcw className="h-4 w-4" />
                                      Reset Tier List
                                    </button>
                                  </>
                                ) : null}
                                <button
                                  className={clsx(
                                    "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                    isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                                    boards.length <= 1 && "cursor-not-allowed opacity-50",
                              )}
                              disabled={boards.length <= 1}
                              onClick={() => requestDeleteBoard()}
                              type="button"
                            >
                              <Trash2 className="h-4 w-4" />
                              Delete Board
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <div className="rounded-2xl">
                        <MenuSectionButton
                          icon={<Upload className="h-4 w-4" />}
                          label="Import/Export"
                          isDarkMode={isDarkMode}
                          isOpen={isTransferMenuOpen}
                          onClick={() => {
                            setIsTransferMenuOpen((current) => !current);
                            setIsBoardsMenuOpen(false);
                            setIsCustomizationMenuOpen(false);
                            setIsMaintenanceMenuOpen(false);
                          }}
                        />
                        {isTransferMenuOpen ? (
                          <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                              onClick={() => {
                                setIsImportModalOpen(true);
                                setIsActionsMenuOpen(false);
                              }}
                              type="button"
                            >
                              <Upload className="h-4 w-4" />
                              Import
                            </button>
                                <button
                                  className={clsx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                  onClick={exportActiveBoardAsJson}
                                  type="button"
                                >
                                  <Save className="h-4 w-4" />
                                  Export
                                </button>
                              </div>
                            ) : null}
                      </div>
                      <button
                        className={clsx(
                          "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                          isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                        )}
                        onClick={() => {
                          void toggleThemePreference();
                          setIsActionsMenuOpen(false);
                        }}
                        type="button"
                      >
                        {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                        {isDarkMode ? "Lumos" : "Nox"}
                      </button>
                      <button
                        className={clsx("flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                        onClick={() => void openBoardHistory()}
                        type="button"
                      >
                        <BookOpen className="h-4 w-4" />
                        Board history
                      </button>
                      {drive.signedIn ? (
                        <button
                          className={clsx(
                            "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                            isDarkMode
                              ? "hover:bg-white/10"
                              : "hover:bg-slate-100",
                          )}
                          onClick={handleSignOut}
                          type="button"
                        >
                          <LogOut className="h-4 w-4" />
                          Disconnect Google Drive
                        </button>
                      ) : drive.enabled ? (
                        <button
                          className={clsx(
                            "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                            isDarkMode
                              ? "hover:bg-white/10"
                              : "hover:bg-slate-100",
                          )}
                          disabled={isAuthLoading}
                          onClick={() => {
                            void handleOAuthLogin("google");
                            setIsActionsMenuOpen(false);
                          }}
                          type="button"
                        >
                          <LogOut className="h-4 w-4" />
                          Sign in with Google
                        </button>
                      ) : null}
                    </ViewportMenuPanel>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div>
            {!hasOpenModal ? (
              <>
                <style jsx global>{`
                  @keyframes mobile-action-button-travel {
                    0% {
                      opacity: 0.88;
                      transform: translateY(calc(var(--mobile-action-travel-offset, 0px) * -1)) scale(0.98);
                    }
                    100% {
                      opacity: 1;
                      transform: translateY(0) scale(1);
                    }
                  }

                  @keyframes mobile-action-panel-rise {
                    0% {
                      opacity: 0;
                      scale: 0.98;
                      translate: -50% 18px;
                      transform-origin: center bottom;
                    }
                    100% {
                      opacity: 1;
                      scale: 1;
                      translate: -50% 0;
                      transform-origin: center bottom;
                    }
                  }

                  @keyframes mobile-action-item-rise {
                    0% {
                      opacity: 0;
                      transform: translateY(18px) scale(0.98);
                    }
                    100% {
                      opacity: 1;
                      transform: translateY(0) scale(1);
                    }
                  }

                  @keyframes mobile-action-backdrop-fade {
                    0% {
                      opacity: 0;
                      backdrop-filter: blur(0);
                    }
                    100% {
                      opacity: 1;
                      backdrop-filter: blur(12px);
                    }
                  }
                `}</style>
                <button
                  aria-label={isMobileActionsOpen ? "Close actions" : "Open actions"}
                  className={clsx(
                    "fixed bottom-[calc(env(safe-area-inset-bottom)+1.6rem)] right-[1.45rem] z-[95] inline-flex h-14 w-14 items-center justify-center rounded-full transition lg:hidden",
                    isDarkMode
                      ? "bg-slate-800 text-white shadow-[0_12px_24px_rgba(2,6,23,0.35)] hover:bg-slate-700"
                      : "bg-white text-slate-950 shadow-[0_10px_20px_rgba(15,23,42,0.12)] hover:bg-slate-100",
                    isMobileActionsOpen && "rotate-45",
                  )}
                  onClick={() => {
                    setIsBoardsMenuOpen(false);
                    if (Date.now() < mobileActionsCloseLockUntilRef.current) {
                      return;
                    }
                    if (isMobileActionsOpen) {
                      closeMobileActionsMenu();
                      return;
                    }
                    if (mobileActionsHeightUnlockTimeoutRef.current) {
                      window.clearTimeout(mobileActionsHeightUnlockTimeoutRef.current);
                      mobileActionsHeightUnlockTimeoutRef.current = null;
                    }
                    isMobileActionsOpenRef.current = true;
                    setMobileFocusedColumnId(getFocusedAddDestinationId());
                    setIsMobileActionsOpen(true);
                  }}
                  type="button"
                >
                  <Plus className="h-6 w-6" />
                </button>

                {isMobileActionsOpen ? (
                  <div
                    className="fixed inset-0 z-[80] bg-slate-950/34 backdrop-blur-md motion-safe:animate-[mobile-action-backdrop-fade_220ms_ease-out_both] lg:hidden"
                    onClick={() => {
                      closeMobileActionsMenu();
                    }}
                    onTouchMove={(event) => event.preventDefault()}
                  >
                    <div className="pointer-events-none fixed inset-0 z-[90] lg:hidden">
                      <div
                        className="pointer-events-auto fixed bottom-[calc(env(safe-area-inset-bottom)+1.65rem)] right-[5.9rem] z-[95] flex flex-col-reverse gap-[0.4rem]"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {!activeMobileActionsSubmenu || activeMobileActionsSubmenu === "add" ? (
                          <div className="relative order-[5]" data-mobile-actions-submenu-root="true">
                            <button
                              aria-label={`Add ${boardVocabulary.singular}`}
                              className={clsx(
                                mobileActionPillClassName,
                                isMobileQuickAddPanelOpen && "motion-safe:animate-[mobile-action-button-travel_260ms_cubic-bezier(0.22,1,0.36,1)]",
                              )}
                              onClick={() => {
                                if (isMobileQuickAddPanelOpen) {
                                  closeMobileActionsMenu();
                                  return;
                                }
                                openMobileQuickAddPanel();
                              }}
                              type="button"
                              style={{
                                width: mobileActionPillWidth,
                                "--mobile-action-travel-offset": activeMobileActionTravelOffset,
                              } as CSSProperties}
                            >
                              <Plus className="absolute left-4 h-4 w-4" />
                              <span>{`Add ${boardVocabulary.singular}`}</span>
                            </button>

                            {isMobileQuickAddPanelOpen ? (
                              <form
                                className={mobileActionPopoverClassName}
                                onPasteCapture={(event) => handleArtworkPasteEvent("draft", event)}
                                onSubmit={handleDraftSubmit}
                              >
                                <div className="max-h-[min(68vh,560px)] overflow-y-auto p-3">
                                  <div className="mb-3 flex items-center justify-between gap-3 px-1">
                                    <div>
                                      <h3 className="text-lg font-black">{`Add ${boardVocabulary.singular}`}</h3>
                                    </div>
                                    <button
                                      className={clsx(
                                        "rounded-full p-2 transition",
                                        isDarkMode ? "bg-white/10 text-slate-200 hover:bg-white/15" : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                                      )}
                                      onClick={closeAddGameModal}
                                      type="button"
                                    >
                                      <X className="h-4 w-4" />
                                    </button>
                                  </div>

                                  <div className="grid gap-3">
                                    <label className="grid gap-2">
                                      <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>Title</span>
                                      <input
                                        ref={mobileQuickAddTitleInputRef}
                                        autoFocus
                                        name="title"
                                        className={clsx(
                                          "rounded-2xl border px-4 py-3 outline-none transition",
                                          isDarkMode
                                            ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                            : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                        )}
                                        placeholder={boardVocabulary.titleExamples}
                                        value={draft.title}
                                        onChange={(event) => {
                                          setDraftDuplicateAction(null);
                                          setDraft((current) => ({ ...current, title: event.target.value }));
                                        }}
                                      />
                                    </label>

                                    {shouldShowSeriesField ? (
                                      <label className="grid gap-2">
                                        <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{seriesFieldLabel}</span>
                                        <input
                                          className={clsx(
                                            "rounded-2xl border px-4 py-3 outline-none transition",
                                            isDarkMode
                                              ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                              : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                          )}
                                          list="mobile-quick-add-series-options"
                                          name="series"
                                          placeholder={boardVocabulary.seriesExamples}
                                          value={draft.series}
                                          onChange={(event) => {
                                            setDraftDuplicateAction(null);
                                            setDraft((current) => ({ ...current, series: event.target.value }));
                                          }}
                                        />
                                      </label>
                                    ) : null}

                                    {shouldShowReleaseYearField ? (
                                      <label className="grid gap-2">
                                        <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{releaseYearFieldLabel}</span>
                                        <input
                                          className={clsx(
                                            "rounded-2xl border px-4 py-3 outline-none transition",
                                            isDarkMode
                                              ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                              : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                          )}
                                          inputMode="numeric"
                                          name="releaseYear"
                                          placeholder="2025"
                                          value={draft.releaseYear}
                                          onChange={(event) => setDraft((current) => ({ ...current, releaseYear: event.target.value.replace(/[^\d]/g, "").slice(0, 4) }))}
                                        />
                                      </label>
                                    ) : null}

                                    {shouldShowImageField ? (
                                      <div className="grid gap-3 sm:grid-cols-2">
                                        {([
                                          {
                                            field: "landscape" as const,
                                            label: "Landscape Artwork",
                                            value: draft.imageUrl,
                                            onChange: (value: string) => {
                                              setDraftDuplicateAction(null);
                                              setDraft((current) => ({
                                                ...current,
                                                imageUrl: value,
                                                imageStoragePath: undefined,
                                              }));
                                            },
                                          },
                                          {
                                            field: "portrait" as const,
                                            label: "Portrait Artwork",
                                            value: draft.mobileTierListImageUrl,
                                            onChange: (value: string) => {
                                              setDraftDuplicateAction(null);
                                              setDraft((current) => ({
                                                ...current,
                                                mobileTierListImageUrl: value,
                                              }));
                                            },
                                          },
                                        ]).map((artworkField) => (
                                          <div key={artworkField.field} className="grid gap-2">
                                            <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{artworkField.label}</span>
                                            <div className="relative">
                                              <input
                                                ref={artworkField.field === "landscape" ? mobileQuickAddLandscapeArtworkRef : mobileQuickAddPortraitArtworkRef}
                                                name={artworkField.field === "landscape" ? "imageUrl" : "mobileTierListImageUrl"}
                                                className={clsx(
                                                  "w-full rounded-2xl border px-4 py-3 pr-24 outline-none transition",
                                                  isDarkMode
                                                    ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                                    : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                                )}
                                                value={artworkField.value}
                                                onChange={(event) => artworkField.onChange(event.target.value)}
                                                onPaste={(event) => {
                                                  const pastedValue = event.clipboardData.getData("text").trim();
                                                  if (!pastedValue) {
                                                    return;
                                                  }

                                                  event.preventDefault();
                                                  artworkField.onChange(pastedValue);
                                                }}
                                              />
                                              <button
                                                className={clsx(
                                                  "absolute right-[3.45rem] top-1/2 inline-flex h-9 w-10 -translate-y-1/2 items-center justify-center rounded-2xl border transition",
                                                  isDarkMode
                                                    ? "border-white/10 bg-slate-900 text-slate-200 hover:border-white/35 hover:bg-slate-800"
                                                    : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-400 hover:bg-white",
                                                )}
                                                onClick={() => {
                                                  const inputRef = artworkField.field === "landscape"
                                                    ? mobileQuickAddLandscapeArtworkRef
                                                    : mobileQuickAddPortraitArtworkRef;
                                                  void pasteArtworkFromClipboard("draft", artworkField.field, inputRef.current);
                                                }}
                                                type="button"
                                                aria-label={`Paste ${artworkField.label}`}
                                              >
                                                <ClipboardPaste className="h-4.5 w-4.5" />
                                              </button>
                                              <button
                                                className={clsx(
                                                  "absolute right-2 top-1/2 inline-flex h-9 w-10 -translate-y-1/2 items-center justify-center rounded-2xl border transition",
                                                  isDarkMode
                                                    ? "border-white/10 bg-slate-900 text-slate-200 hover:border-white/35 hover:bg-slate-800"
                                                    : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-400 hover:bg-white",
                                                )}
                                                onClick={() =>
                                                  setMobileQuickAddArtworkMenuField((current) =>
                                                    current === artworkField.field ? null : artworkField.field,
                                                  )
                                                }
                                                type="button"
                                                aria-label={`Artwork options for ${artworkField.label}`}
                                              >
                                                <ImagePlus className="h-4.5 w-4.5" />
                                              </button>
                                              {mobileQuickAddArtworkMenuField === artworkField.field ? (
                                                <div
                                                  className={clsx(
                                                    "absolute right-0 z-20 grid min-w-[9.5rem] gap-1 rounded-[20px] border p-2 shadow-[0_20px_40px_rgba(15,23,42,0.18)]",
                                                    artworkField.field === "portrait"
                                                      ? "bottom-[calc(100%+0.55rem)]"
                                                      : "top-[calc(100%+0.55rem)]",
                                                    isDarkMode ? "border-white/10 bg-slate-900 text-slate-100" : "border-slate-200 bg-white text-slate-900",
                                                  )}
                                                >
                                                  <button className={clsx("flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")} onClick={() => { setMobileQuickAddArtworkMenuField(null); handleAutofillDraftImageForField(artworkField.field, "image"); }} type="button">
                                                    <ImagePlus className="h-4 w-4" />
                                                    Image
                                                  </button>
                                                  <button className={clsx("flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")} onClick={() => { setMobileQuickAddArtworkMenuField(null); handleAutofillDraftImageForField(artworkField.field, "gif"); }} type="button">
                                                    <Clapperboard className="h-4 w-4" />
                                                    GIF
                                                  </button>
                                                  <button className={clsx("flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition disabled:opacity-60", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")} disabled={isUploadingArtwork} onClick={() => { setMobileQuickAddArtworkMenuField(null); openArtworkUploadPicker("draft", artworkField.field); }} type="button">
                                                    <Upload className="h-4 w-4" />
                                                    Upload
                                                  </button>
                                                </div>
                                              ) : null}
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    ) : null}

                                    {shouldShowNotesField ? (
                                      <label className="grid gap-2">
                                        <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{notesFieldLabel}</span>
                                        <textarea
                                          className={clsx(
                                            "min-h-24 rounded-2xl border px-4 py-3 outline-none transition",
                                            isDarkMode
                                              ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                              : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                          )}
                                          value={draft.notes}
                                          onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
                                        />
                                      </label>
                                    ) : null}

                                    {visibleCustomFieldDefinitions.map((field) => (
                                      <label key={field.id} className="grid gap-2">
                                        <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{field.label}</span>
                                        {field.type === "long_text" ? (
                                          <textarea
                                            className={clsx(
                                              "min-h-24 rounded-2xl border px-4 py-3 outline-none transition",
                                              isDarkMode
                                                ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                                : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                            )}
                                            value={draft.customFields[field.id] ?? ""}
                                            onChange={(event) =>
                                              setDraft((current) => ({
                                                ...current,
                                                customFields: {
                                                  ...current.customFields,
                                                  [field.id]: event.target.value,
                                                },
                                              }))
                                            }
                                          />
                                        ) : field.type === "select" ? (
                                          <select
                                            className={clsx(
                                              "rounded-2xl border px-4 py-3 outline-none transition",
                                              isDarkMode
                                                ? "border-white/10 bg-slate-950/70 text-white focus:border-white/40"
                                                : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                                            )}
                                            value={draft.customFields[field.id] ?? ""}
                                            onChange={(event) =>
                                              setDraft((current) => ({
                                                ...current,
                                                customFields: {
                                                  ...current.customFields,
                                                  [field.id]: event.target.value,
                                                },
                                              }))
                                            }
                                          >
                                            <option value="">Select one</option>
                                            {(field.options ?? []).map((option) => (
                                              <option key={option} value={option}>
                                                {option}
                                              </option>
                                            ))}
                                          </select>
                                        ) : (
                                          <input
                                            className={clsx(
                                              "rounded-2xl border px-4 py-3 outline-none transition",
                                              isDarkMode
                                                ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                                : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                            )}
                                            inputMode={field.type === "date" ? "numeric" : undefined}
                                            placeholder={field.type === "date" ? field.dateFormat ?? DEFAULT_DATE_FIELD_FORMAT : undefined}
                                            type="text"
                                            value={draft.customFields[field.id] ?? ""}
                                            onChange={(event) =>
                                              setDraft((current) => ({
                                                ...current,
                                                customFields: {
                                                  ...current.customFields,
                                                  [field.id]:
                                                    field.type === "date"
                                                      ? normalizeDateFieldInput(event.target.value, field.dateFormat ?? DEFAULT_DATE_FIELD_FORMAT)
                                                      : event.target.value,
                                                },
                                              }))
                                            }
                                          />
                                        )}
                                      </label>
                                    ))}

                                    <label className="grid gap-2">
                                      <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{activeBoardLayout === "tier-list" ? "Row" : "Column"}</span>
                                      <select
                                        className={clsx(
                                          "rounded-2xl border px-4 py-3 outline-none transition",
                                          isDarkMode
                                            ? "border-white/10 bg-slate-950/70 text-white focus:border-white/40"
                                            : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                                        )}
                                        value={draft.columnId || addCardTarget?.tierRowId || addCardTarget?.columnId || columns[0]?.id || ""}
                                        onChange={(event) => {
                                          const value = event.target.value;

                                          setDraft((current) => ({ ...current, columnId: value }));
                                          if (activeBoardLayout === "tier-list") {
                                            setAddCardTarget((current) =>
                                              current
                                                ? {
                                                    ...current,
                                                    columnId: defaultAddCardColumnId,
                                                    insertIndex: isMobileQuickAddPanelOpen
                                                      ? 0
                                                      : (cardsByColumn[defaultAddCardColumnId] ?? []).length,
                                                    tierRowId: value,
                                                    tierInsertIndex: isMobileQuickAddPanelOpen
                                                      ? 0
                                                      : normalizedTierListView.entryIdsByRow[value]?.length ?? 0,
                                                  }
                                                : current,
                                            );
                                          }
                                        }}
                                      >
                                        {addCardSelectorOptions.map((column) => (
                                          <option key={column.id} value={column.id}>
                                            {column.title}
                                          </option>
                                        ))}
                                        {activeBoardLayout !== "tier-list" ? (
                                          <option value={NEW_COLUMN_OPTION}>Create new column</option>
                                        ) : null}
                                      </select>
                                    </label>

                                    {activeBoardLayout !== "tier-list" && draft.columnId === NEW_COLUMN_OPTION ? (
                                      <label className="grid gap-2">
                                        <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>New column title</span>
                                        <input
                                          className={clsx(
                                            "rounded-2xl border px-4 py-3 outline-none transition",
                                            isDarkMode
                                              ? "border-white/10 bg-slate-950/70 text-white placeholder:text-slate-500 focus:border-white/40"
                                              : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                          )}
                                          placeholder="Favorites, 2026, Horror..."
                                          value={draft.newColumnTitle}
                                          onChange={(event) => setDraft((current) => ({ ...current, newColumnTitle: event.target.value }))}
                                        />
                                      </label>
                                    ) : null}

                                    {draftDuplicateAction ? (
                                      <div
                                        className={clsx(
                                          "grid gap-2 rounded-2xl border px-4 py-3 text-sm",
                                          isDarkMode
                                            ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
                                            : "border-amber-300 bg-amber-50 text-amber-900",
                                        )}
                                      >
                                        <span>&quot;{draftDuplicateAction.match.card.title}&quot; already exists in &quot;{draftDuplicateAction.match.column.title}&quot;.</span>
                                        <div className="flex flex-wrap gap-2">
                                          <button className="rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-slate-950" onClick={() => resolveDraftDuplicate("discard")} type="button">Discard</button>
                                          <button className="rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-slate-950" onClick={() => resolveDraftDuplicate("update")} type="button">Update Original</button>
                                          <button className="rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-slate-950" onClick={() => resolveDraftDuplicate("duplicate")} type="button">Allow Duplicate</button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                </div>

                                {artworkPasteError?.target === "draft" ? (
                                  <p className="px-3 pb-2 text-sm" role="alert">{artworkPasteError.message}</p>
                                ) : null}
                                <div className={clsx("flex items-center gap-2 border-t p-3", isDarkMode ? "border-white/10" : "border-slate-200")}>
                                  <div className="inline-flex items-center gap-2 px-1">
                                    <Clock className={clsx("h-4 w-4", isDarkMode ? "text-slate-300" : "text-slate-600")} />
                                    <span className={clsx("text-sm font-semibold", isDarkMode ? "text-slate-200" : "text-slate-700")}>Up Next</span>
                                    <ToggleSwitch
                                      ariaLabel="Toggle Up Next flag"
                                      enabled={draft.upNext}
                                      isDarkMode={isDarkMode}
                                      onClick={() => setDraft((current) => ({ ...current, upNext: !current.upNext }))}
                                    />
                                  </div>
                                  <button
                                    className={clsx(
                                      "flex-1 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                                      isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200" : "bg-slate-950 text-white hover:bg-slate-800",
                                    )}
                                    disabled={isUploadingArtwork}
                                    type="submit"
                                  >
                                    {`Add ${boardVocabulary.singular}`}
                                  </button>
                                </div>
                                <datalist id="mobile-quick-add-series-options">
                                  {allSeries.map((series) => (
                                    <option key={series} value={series} />
                                  ))}
                                </datalist>
                              </form>
                            ) : null}
                          </div>
                        ) : null}

                        {!activeMobileActionsSubmenu || activeMobileActionsSubmenu === "customization" ? (
                        <div className="relative order-[4]" data-mobile-actions-submenu-root="true">
                          <button
                            className={clsx(
                              mobileActionPillClassName,
                              isCustomizationMenuOpen && "motion-safe:animate-[mobile-action-button-travel_260ms_cubic-bezier(0.22,1,0.36,1)]",
                              isCustomizationMenuOpen && (isDarkMode ? "border-white/35" : "border-slate-400"),
                            )}
                            onClick={() => {
                              setIsCustomizationMenuOpen((current) => !current);
                              setIsMobileSearchMenuOpen(false);
                              setIsMaintenanceMenuOpen(false);
                              setIsTransferMenuOpen(false);
                              setIsMobileQuickAddPanelOpen(false);
                              setIsMobileQuickSharePanelOpen(false);
                              setIsActionsMenuOpen(false);
                            }}
                            type="button"
                            style={{
                              width: mobileActionPillWidth,
                              "--mobile-action-travel-offset": activeMobileActionTravelOffset,
                            } as CSSProperties}
                          >
                            <Sparkles className="absolute left-4 h-4 w-4" />
                            <span>Customization</span>
                          </button>

                          {isCustomizationMenuOpen ? (
                            <div
                              className={clsx(
                                "absolute bottom-[calc(100%+0.8rem)] left-1/2 z-[110] w-[min(calc(100vw-2.2rem),290px)] [translate:-50%_0] space-y-1 rounded-(--sorta-radius-24) border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.24)] backdrop-blur motion-safe:animate-[mobile-action-panel-rise_240ms_cubic-bezier(0.22,1,0.36,1)]",
                                isDarkMode
                                  ? "border-white/10 bg-slate-900/95 text-slate-100"
                                  : "border-white/80 bg-white/95 text-slate-900",
                              )}
                            >
                              <p className={clsx("px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.22em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                Customization
                              </p>
                              <div className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                <span>Tier List View</span>
                                <ToggleSwitch
                                  ariaLabel="Toggle Tier List View"
                                  enabled={activeBoardLayout === "tier-list"}
                                  isDarkMode={isDarkMode}
                                  onClick={toggleBoardViewLayout}
                                />
                              </div>
                              <div className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold", activeBoardLayout === "tier-list" ? "opacity-45" : isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                <span>Compact View</span>
                                <ToggleSwitch
                                  ariaLabel="Toggle Compact View"
                                  enabled={activeBoardSettings.collapseCards}
                                  isDarkMode={isDarkMode}
                                  onClick={activeBoardLayout === "tier-list" ? () => {} : toggleCollapseCardsSetting}
                                />
                              </div>
                              <div className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold", activeBoardLayout === "tier-list" ? "opacity-45" : isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                <span>Tier Highlights</span>
                                <ToggleSwitch
                                  ariaLabel="Toggle Tier Highlights"
                                  enabled={activeBoardSettings.showTierHighlights}
                                  isDarkMode={isDarkMode}
                                  onClick={activeBoardLayout === "tier-list" ? () => {} : () => updateActiveBoardSettings({ showTierHighlights: !activeBoardSettings.showTierHighlights })}
                                />
                              </div>
                              {renderTierListCustomizationControls(true)}
                              <button
                                className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                onClick={promptForCardLabel}
                                type="button"
                              >
                                <span>Card Label</span>
                                <span className="text-xs opacity-70">{activeBoardSettings.cardLabel?.trim() || boardVocabulary.singular}</span>
                              </button>
                              <button
                                className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                onClick={() => setIsBoardIconModalOpen(true)}
                                type="button"
                              >
                                <span>Board Icon</span>
                                {renderBoardIcon(boardIconKeysById.get(activeBoardId) ?? "game", activeBoard.settings?.boardIconUrl, "h-4 w-4")}
                              </button>
                              <button
                                className={clsx("flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                onClick={() => {
                                  setIsBoardFieldSettingsModalOpen(true);
                                  setIsActionsMenuOpen(false);
                                  resetMobileActionPanels();
                                  setIsMobileActionsOpen(false);
                                }}
                                type="button"
                              >
                                <span>Fields</span>
                                <Settings2 className="h-4 w-4 opacity-70" />
                              </button>
                            </div>
                          ) : null}
                        </div>
                        ) : null}

                        {false && (!activeMobileActionsSubmenu || activeMobileActionsSubmenu === "share") ? (
                          <div className="relative" data-mobile-actions-submenu-root="true">
                            <button
                              aria-label="Share"
                              className={clsx(
                                mobileActionPillClassName,
                                isMobileQuickSharePanelOpen && "motion-safe:animate-[mobile-action-button-travel_260ms_cubic-bezier(0.22,1,0.36,1)]",
                              )}
                              onClick={() => {
                                if (isMobileQuickSharePanelOpen) {
                                  setIsMobileQuickSharePanelOpen(false);
                                  return;
                                }
                                openMobileQuickSharePanel();
                              }}
                              type="button"
                              style={{
                                width: mobileActionPillWidth,
                                "--mobile-action-travel-offset": activeMobileActionTravelOffset,
                              } as CSSProperties}
                            >
                              <Share2 className="absolute left-4 h-4 w-4" />
                              <span>Share</span>
                            </button>

                            {isMobileQuickSharePanelOpen ? (
                              <div className={mobileActionPopoverClassName}>
                                <div className="max-h-[min(68vh,560px)] overflow-y-auto p-3">
                                  <div className="mb-3 flex items-center justify-between gap-3 px-1">
                                    <div>
                                      <p className={clsx("text-[11px] font-semibold uppercase tracking-[0.22em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                        Share
                                      </p>
                                      <h3 className="mt-1 text-lg font-black">{activeBoardTitle}</h3>
                                    </div>
                                    <button
                                      className={clsx(
                                        "rounded-full p-2 transition",
                                        isDarkMode ? "bg-white/10 text-slate-200 hover:bg-white/15" : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                                      )}
                                      onClick={() => setIsMobileQuickSharePanelOpen(false)}
                                      type="button"
                                    >
                                      <X className="h-4 w-4" />
                                    </button>
                                  </div>

                                  <div className="grid gap-3">
                                    <div className="grid gap-2">
                                      <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>View</span>
                                      <div className="grid grid-cols-2 gap-2">
                                        {([
                                          ["board", "Kanban"],
                                          ["tier-list", "Tier List"],
                                        ] as const).map(([view, label]) => {
                                          const enabled = shareDraft.view === view;
                                          return (
                                            <button
                                              key={view}
                                              className={clsx(
                                                "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                                                enabled
                                                  ? isDarkMode
                                                    ? "border-white/35 bg-white text-slate-950"
                                                    : "border-slate-950 bg-slate-950 text-white"
                                                  : isDarkMode
                                                    ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/30"
                                                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-400",
                                              )}
                                              onClick={() =>
                                                setShareDraft((current) => {
                                                  const nextOptions = view === "tier-list" ? normalizedTierListView.rows : columns;
                                                  const retainedColumnIds = current.columnIds.filter((id) =>
                                                    nextOptions.some((item) => item.id === id),
                                                  );

                                                  return {
                                                    ...current,
                                                    view,
                                                    columnIds: retainedColumnIds.length > 0
                                                      ? retainedColumnIds
                                                      : nextOptions.map((item) => item.id),
                                                  };
                                                })
                                              }
                                              type="button"
                                            >
                                              {label}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>
                                    <div className="grid gap-2">
                                      <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>{shareOptionLabel}</span>
                                      <div className="grid gap-2">
                                        {shareOptions.map((column) => {
                                          const enabled = shareDraft.columnIds.includes(column.id);
                                          return (
                                            <button
                                              key={column.id}
                                              className={clsx(
                                                "flex items-center justify-between rounded-2xl border px-4 py-3 text-left transition",
                                                enabled
                                                  ? isDarkMode
                                                    ? "border-white/25 bg-white/10 text-white"
                                                    : "border-slate-950 bg-slate-50 text-slate-950"
                                                  : isDarkMode
                                                    ? "border-white/10 bg-slate-950 text-slate-300 hover:border-white/25"
                                                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-400",
                                              )}
                                              onClick={() =>
                                                setShareDraft((current) => ({
                                                  ...current,
                                                  columnIds: current.columnIds.includes(column.id)
                                                    ? current.columnIds.filter((id) => id !== column.id)
                                                    : [...current.columnIds, column.id],
                                                }))
                                              }
                                              type="button"
                                            >
                                              <span className="truncate font-semibold">{column.title}</span>
                                              <span className={clsx("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full", enabled ? (isDarkMode ? "bg-white text-slate-950" : "bg-slate-950 text-white") : (isDarkMode ? "bg-white/10 text-slate-400" : "bg-slate-100 text-slate-400"))}>
                                                <Check className="h-3.5 w-3.5" />
                                              </span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>

                                    {copiedShareUrl ? (
                                      <div className={clsx("rounded-2xl border px-4 py-3", isDarkMode ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-100" : "border-emerald-300 bg-emerald-50 text-emerald-900")}>
                                        <p className="text-sm font-semibold">Live share link copied</p>
                                        <p className="mt-1 break-all text-xs opacity-80">{copiedShareUrl}</p>
                                      </div>
                                    ) : null}
                                  </div>
                                </div>

                                <div className={clsx("flex items-center gap-2 border-t p-3", isDarkMode ? "border-white/10" : "border-slate-200")}>
                                  <button
                                    className={clsx(
                                      "flex-1 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                                      isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200" : "bg-slate-950 text-white hover:bg-slate-800",
                                    )}
                                    disabled={shareDraft.columnIds.length === 0}
                                    onClick={() => {
                                      void shareActiveBoard();
                                    }}
                                    type="button"
                                  >
                                    {activeBoard.isPublic && activeBoard.publicSlug ? "Update Shared Board" : "Create Link"}
                                  </button>
                                  <button
                                    className={clsx(
                                      "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                                      isDarkMode ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40" : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                                    )}
                                    onClick={() => setIsMobileQuickSharePanelOpen(false)}
                                    type="button"
                                  >
                                    Close
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        {!activeMobileActionsSubmenu || activeMobileActionsSubmenu === "maintenance" ? (
                        <div className="relative order-[3]" data-mobile-actions-submenu-root="true">
                          <button
                            className={clsx(
                              mobileActionPillClassName,
                              isMaintenanceMenuOpen && "motion-safe:animate-[mobile-action-button-travel_260ms_cubic-bezier(0.22,1,0.36,1)]",
                              isMaintenanceMenuOpen && (isDarkMode ? "border-white/35" : "border-slate-400"),
                            )}
                            onClick={() => {
                              setIsMaintenanceMenuOpen((current) => !current);
                              setIsBoardsMenuOpen(false);
                              setIsMobileSearchMenuOpen(false);
                              setIsCustomizationMenuOpen(false);
                              setIsTransferMenuOpen(false);
                              setIsMobileQuickAddPanelOpen(false);
                              setIsMobileQuickSharePanelOpen(false);
                              setIsActionsMenuOpen(false);
                            }}
                            type="button"
                            style={{
                              width: mobileActionPillWidth,
                              "--mobile-action-travel-offset": activeMobileActionTravelOffset,
                            } as CSSProperties}
                          >
                            <Wrench className="absolute left-4 h-4 w-4" />
                            <span>Maintenance</span>
                          </button>

                          {isMaintenanceMenuOpen ? (
                            <div
                              className={clsx(
                                "absolute bottom-[calc(100%+0.8rem)] left-1/2 z-[110] w-[min(calc(100vw-2.2rem),290px)] [translate:-50%_0] space-y-1 rounded-(--sorta-radius-24) border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.24)] backdrop-blur motion-safe:animate-[mobile-action-panel-rise_240ms_cubic-bezier(0.22,1,0.36,1)]",
                                isDarkMode
                                  ? "border-white/10 bg-slate-900/95 text-slate-100"
                                  : "border-white/80 bg-white/95 text-slate-900",
                              )}
                            >
                              <p className={clsx("px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.22em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                Maintenance
                              </p>
                              <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openDuplicateCleanupModal()} type="button">
                                <Trash2 className="h-4 w-4" />
                                Delete Duplicates
                              </button>
                              <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openTitleTidyModal()} type="button">
                                <Sparkles className="h-4 w-4" />
                                Tidy Titles
                              </button>
                              <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openSeriesScrapeModal(); }} type="button">
                                <WandSparkles className="h-4 w-4" />
                                Series Scraper
                              </button>
                              <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openThumbnailScrapeModal(); }} type="button">
                                <ImagePlus className="h-4 w-4" />
                                Thumbnail Scraper
                              </button>
                              {activeBoardLayout === "tier-list" ? (
                                <>
                                  <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={syncKanbanCardsToTierListPool} type="button">
                                    <ArrowLeftRight className="h-4 w-4" />
                                    Sync Kanban to Tier List
                                  </button>
                                  <button className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={resetTierListToPool} type="button">
                                    <RotateCcw className="h-4 w-4" />
                                    Reset Tier List
                                  </button>
                                </>
                              ) : null}
                              <button
                                className={clsx(
                                  "flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition",
                                  isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                                  boards.length <= 1 && "cursor-not-allowed opacity-50",
                                )}
                                disabled={boards.length <= 1}
                                onClick={() => requestDeleteBoard()}
                                type="button"
                              >
                                <Trash2 className="h-4 w-4" />
                                Delete Board
                              </button>
                            </div>
                          ) : null}
                        </div>
                        ) : null}

                        {!activeMobileActionsSubmenu || activeMobileActionsSubmenu === "settings" ? (
                        <div className="relative order-[1]" data-mobile-actions-submenu-root="true">
                          <button
                            className={clsx(
                              mobileActionPillClassName,
                              isTransferMenuOpen && "motion-safe:animate-[mobile-action-button-travel_260ms_cubic-bezier(0.22,1,0.36,1)]",
                              isTransferMenuOpen && (isDarkMode ? "border-white/35" : "border-slate-400"),
                            )}
                            onClick={() => {
                              setIsTransferMenuOpen((current) => !current);
                              setIsMobileSearchMenuOpen(false);
                              setIsCustomizationMenuOpen(false);
                              setIsMaintenanceMenuOpen(false);
                              setIsMobileQuickAddPanelOpen(false);
                              setIsMobileQuickSharePanelOpen(false);
                              setIsActionsMenuOpen(false);
                            }}
                            type="button"
                            style={{
                              width: mobileActionPillWidth,
                              "--mobile-action-travel-offset": activeMobileActionTravelOffset,
                            } as CSSProperties}
                          >
                            <Settings2 className="absolute left-4 h-4 w-4" />
                            <span>Settings</span>
                          </button>

                          {isTransferMenuOpen ? (
                            <div
                              className={clsx(
                                "absolute bottom-[calc(100%+0.8rem)] left-1/2 z-[110] w-[min(calc(100vw-2.2rem),280px)] [translate:-50%_0] space-y-1 rounded-(--sorta-radius-24) border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.24)] backdrop-blur motion-safe:animate-[mobile-action-panel-rise_240ms_cubic-bezier(0.22,1,0.36,1)]",
                                isDarkMode
                                  ? "border-white/10 bg-slate-900/95 text-slate-100"
                                  : "border-white/80 bg-white/95 text-slate-900",
                              )}
                            >
                            <p className={clsx("px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.22em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                              Settings
                            </p>
                            <VisualThemeControl />
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                              onClick={() => {
                                setIsImportModalOpen(true);
                                setIsActionsMenuOpen(false);
                                setIsMobileActionsOpen(false);
                              }}
                              type="button"
                            >
                              <Upload className="h-4 w-4" />
                              Import
                            </button>
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                              onClick={() => {
                                exportActiveBoardAsJson();
                                setIsActionsMenuOpen(false);
                                setIsMobileActionsOpen(false);
                              }}
                              type="button"
                            >
                              <Save className="h-4 w-4" />
                              Export
                            </button>
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                              onClick={() => {
                                resetMobileActionPanels();
                                setIsMobileActionsOpen(false);
                                openShareModal();
                              }}
                              type="button"
                            >
                              <Share2 className="h-4 w-4" />
                              Share
                            </button>
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                              onClick={() => {
                                void toggleThemePreference();
                                setIsActionsMenuOpen(false);
                                setIsMobileActionsOpen(false);
                              }}
                              type="button"
                            >
                              {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                              {isDarkMode ? "Lumos" : "Nox"}
                            </button>
                            <button
                              className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                              onClick={() => void openBoardHistory()}
                              type="button"
                            >
                              <BookOpen className="h-4 w-4" />
                              Board history
                            </button>
                            {drive.signedIn ? (
                              <button
                                className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                                onClick={handleSignOut}
                                type="button"
                              >
                                <LogOut className="h-4 w-4" />
                                Disconnect Google Drive
                              </button>
                            ) : drive.enabled ? (
                              <button
                                className={clsx("flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm font-semibold transition disabled:opacity-50", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                                disabled={isAuthLoading}
                                onClick={() => {
                                  void handleOAuthLogin("google");
                                  setIsActionsMenuOpen(false);
                                  setIsMobileActionsOpen(false);
                                }}
                                type="button"
                              >
                                <LogIn className="h-4 w-4" />
                                Sign in with Google
                              </button>
                            ) : null}
                            </div>
                          ) : null}
                        </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div aria-hidden="true" className="h-7 w-7 shrink-0 opacity-0" />
                )}
              </>
            ) : null}
          </div>

          <section
            ref={columnMenuBoundaryRef}
            className={clsx(
              "sorta-board-surface relative z-0 flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-visible max-lg:rounded-none max-lg:border-transparent max-lg:bg-transparent max-lg:p-0 max-lg:shadow-none max-lg:backdrop-blur-none max-lg:mt-0 rounded-(--sorta-radius-32) border p-3 shadow-(--sorta-shadow-board) backdrop-blur -mt-[30px] sm:-mt-[2vh] sm:p-4",
              isDarkMode
                ? "border-white/10 bg-white/5"
                : "border-white/70 bg-white/60",
            )}
          >
            <div className="mb-2 min-w-0 max-lg:px-3 sm:mb-4">
              {isEditingBoardTitle ? (
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    autoFocus
                    className={clsx(
                      "min-w-[260px] flex-1 rounded-2xl border px-4 py-3 text-2xl font-black outline-none transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950/70 text-white focus:border-white/40"
                        : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                    )}
                    value={boardTitleDraft}
                    onChange={(event) => setBoardTitleDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        saveBoardTitle();
                      }

                      if (event.key === "Escape") {
                        event.preventDefault();
                        cancelEditingBoardTitle();
                      }
                    }}
                  />
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                      isDarkMode
                        ? "bg-white text-slate-950 hover:bg-slate-200"
                        : "bg-slate-950 text-white hover:bg-slate-800",
                    )}
                    onClick={saveBoardTitle}
                    type="button"
                  >
                    <Save className="h-4 w-4" />
                    Save
                  </button>
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                    )}
                    onClick={cancelEditingBoardTitle}
                    type="button"
                  >
                    <X className="h-4 w-4" />
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="group flex min-w-0 items-center justify-between gap-2 sm:gap-4">
                {isBoardSearchOpen ? (
                  <div className="relative min-w-0 flex-1 lg:hidden">
                    <input
                      aria-label="Search all columns"
                      autoFocus
                      className={clsx(
                        "h-[44px] w-full rounded-2xl border pl-4 pr-11 text-sm outline-none transition",
                        isDarkMode
                          ? "border-white/10 bg-slate-950/60 text-white placeholder:text-slate-500 focus:border-white/40"
                          : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                      )}
                      onChange={(event) => setSearchTerm(event.target.value)}
                      placeholder="Search title or series"
                      type="text"
                      value={searchTerm}
                    />
                    {searchTerm ? (
                      <button
                        aria-label="Clear search"
                        className={clsx(
                          "absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full transition",
                          isDarkMode ? "text-slate-400 hover:bg-white/10 hover:text-white" : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
                        )}
                        onClick={() => setSearchTerm("")}
                        type="button"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
                  <div ref={boardTitleHeaderRef} className={clsx("flex min-w-0 items-center gap-2 sm:gap-3", isBoardSearchOpen && "max-lg:hidden")}>
                    <div className="group/boards relative shrink-0" data-board-switcher-root="true">
                      <button
                        aria-label="Switch board"
                        className={clsx(
                          "inline-flex h-11 w-11 items-center justify-center rounded-2xl transition",
                          isDarkMode
                            ? "bg-white/10 text-white hover:bg-white/15"
                            : "border border-slate-200 bg-white text-slate-950 hover:border-slate-950 hover:bg-slate-100",
                        )}
                        onClick={() => {
                          setIsBoardsMenuOpen((current) => !current);
                          setIsActionsMenuOpen(false);
                          setIsMobileActionsOpen(false);
                        }}
                        type="button"
                      >
                        {renderBoardIcon(
                          boardIconKeysById.get(activeBoardId) ?? "game",
                          activeBoard.settings?.boardIconUrl,
                          "h-5 w-5",
                        )}
                      </button>
                      <HoverTooltip isDarkMode={isDarkMode} label="Boards" scope="boards" />
                      {isBoardsMenuOpen ? (
                        <ViewportMenuPanel
                          data-board-switcher-root="true"
                          align="left"
                          className={clsx(
                            "z-[270] min-w-[220px] rounded-3xl border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.2)] backdrop-blur",
                            isDarkMode
                              ? "border-white/10 bg-slate-950/95 text-slate-100"
                              : "border-slate-200 bg-white/95 text-slate-700",
                          )}
                        >
                          <div className={clsx("space-y-1 rounded-2xl", isDarkMode ? "bg-white/0" : "bg-transparent")}>
                            {boards.map((board) => (
                              <button
                                key={board.id}
                                className={clsx(
                                  "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition",
                                  isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-50",
                                  board.id === activeBoardId && (isDarkMode ? "text-white" : "text-slate-950"),
                                )}
                                onClick={() => switchBoard(board.id)}
                                type="button"
                              >
                                <span className="inline-flex min-w-0 items-center gap-2">
                                  {renderBoardIcon(
                                    boardIconKeysById.get(board.id) ?? "game",
                                    board.settings?.boardIconUrl,
                                    "h-4 w-4 shrink-0",
                                  )}
                                  <span className="truncate">
                                    {board.id === activeBoardId ? displayActiveBoardTitle : board.title}
                                  </span>
                                </span>
                                {board.id === activeBoardId ? <span className="text-xs opacity-70">Active</span> : null}
                              </button>
                            ))}
                            <button
                              className={clsx(
                                "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-50",
                              )}
                              onClick={() => {
                                openCreateBoardModal();
                                setIsBoardsMenuOpen(false);
                              }}
                              type="button"
                            >
                              <Plus className="h-4 w-4" />
                              New Board
                            </button>
                            {boards.length > 1 ? (
                              <button
                                className={clsx(
                                  "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                  isDarkMode ? "text-rose-200 hover:bg-white/10" : "text-rose-700 hover:bg-slate-50",
                                )}
                                onClick={() => requestDeleteBoard()}
                                type="button"
                              >
                                <Trash2 className="h-4 w-4" />
                                Delete Board
                              </button>
                            ) : null}
                          </div>
                        </ViewportMenuPanel>
                      ) : null}
                    </div>
                    <div className="group/rename flex min-w-0 items-center gap-2">
                      <button
                        className="min-w-0 text-left"
                        onClick={() => {
                          if (isMobileViewport) {
                            setIsMobileBoardRenameArmed((current) => !current);
                          }
                        }}
                        type="button"
                        aria-label={isMobileViewport ? `Show rename control for ${activeBoardTitle}` : undefined}
                      >
                        <h1
                          className={clsx(
                            "sorta-board-title min-w-0 wrap-anywhere text-2xl font-black transition-all duration-200 ease-out sm:truncate sm:text-3xl",
                            starterBoardTitlePhase === "exit" && "-translate-x-3 opacity-0",
                            starterBoardTitlePhase === "enter" && "translate-x-3 opacity-0",
                            isDarkMode ? "text-white" : "text-slate-950",
                          )}
                        >
                          {displayActiveBoardTitle}
                        </h1>
                      </button>
                      <div className="relative shrink-0">
                        <button
                          className={clsx(
                            "shrink-0 rounded-full p-2 transition",
                            isMobileViewport
                              ? isMobileBoardRenameArmed
                                ? "opacity-100"
                                : "pointer-events-none opacity-0"
                              : "opacity-0 group-hover/rename:opacity-100 group-focus-within/rename:opacity-100",
                            isDarkMode
                              ? "bg-white/10 text-slate-200 hover:bg-white/15"
                              : "bg-white text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={() => {
                            setIsMobileBoardRenameArmed(false);
                            startEditingBoardTitle();
                          }}
                          type="button"
                          aria-label={`Rename ${displayActiveBoardTitle}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <HoverTooltip isDarkMode={isDarkMode} label="Rename" scope="rename" />
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 mr-[env(safe-area-inset-right)] min-[600px]:mr-[max(4.25rem,env(safe-area-inset-right))] lg:hidden">
                    <div className="relative shrink-0">
                      <button
                        aria-label="Search board"
                        className={clsx(
                          "inline-flex h-[44px] w-[44px] items-center justify-center rounded-2xl border transition",
                          isBoardSearchOpen || searchTerm
                            ? isDarkMode
                              ? "border-violet-300/60 bg-violet-300/20 text-violet-100"
                              : "border-violet-300 bg-violet-100 text-violet-900"
                            : isDarkMode
                              ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40"
                              : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                        )}
                        onClick={() => setIsBoardSearchOpen((current) => !current)}
                        type="button"
                      >
                        <Search className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="relative shrink-0">
                      <button
                        aria-label={history.length === 0 ? "Nothing to undo" : "Undo"}
                        className={clsx(
                          "group/undo inline-flex h-[44px] w-[44px] items-center justify-center rounded-2xl border transition",
                          isDarkMode
                            ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40 disabled:border-white/10 disabled:text-slate-500"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-950 disabled:border-slate-200 disabled:text-slate-400",
                        )}
                        disabled={history.length === 0}
                        onClick={requestUndo}
                        type="button"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <HoverTooltip
                          isDarkMode={isDarkMode}
                          label="Undo"
                          placement="bottom"
                          scope="mobile-undo"
                        />
                      </button>
                    </div>
                    <SaveStatusButton
                      className="lg:hidden"
                      isDarkMode={isDarkMode}
                      isPersisting={isPersisting}
                      isMobileViewport={isMobileViewport}
                      lastSavedAt={drive.signedIn ? drive.lastSyncAt ?? lastSavedAt : lastSavedAt}
                      onRequireLogin={() => setIsSaveLoginModalOpen(true)}
                      onSync={() => void syncBoardNow()}
                      requiresLogin={drive.enabled && !drive.signedIn}
                      saveErrorMessage={drive.error ?? saveErrorMessage}
                      saveState={displayedSaveState}
                    />
                  </div>
                  <div className="hidden shrink-0 items-center gap-2 lg:flex">
                    <div className="relative w-[240px]">
                      <input
                        name="title"
                        className={clsx(
                          "w-full rounded-2xl border py-3 pl-4 pr-11 outline-none transition",
                          isDarkMode
                            ? "border-white/10 bg-slate-950/60 text-white placeholder:text-slate-500 focus:border-white/40"
                            : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                        )}
                        placeholder="Search title or series"
                        value={searchTerm}
                        onChange={(event) => setSearchTerm(event.target.value)}
                      />
                      {searchTerm ? (
                        <button
                          aria-label="Clear search"
                          className={clsx(
                            "absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full transition",
                            isDarkMode
                              ? "text-slate-400 hover:bg-white/10 hover:text-white"
                              : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
                          )}
                          onClick={() => setSearchTerm("")}
                          type="button"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                    <SeriesFilterButton
                      allSeries={allSeries}
                      className="w-[190px]"
                      currentSeriesFilter={seriesFilter}
                      isDarkMode={isDarkMode}
                      isOpen={isHeaderSeriesMenuOpen}
                      onSelect={(series) => {
                        setSeriesFilter(series);
                        setIsHeaderSeriesMenuOpen(false);
                      }}
                      onToggle={() => setIsHeaderSeriesMenuOpen((current) => !current)}
                    />
                    <button
                      className={clsx(
                        "inline-flex items-center justify-center gap-2 rounded-2xl border px-3 py-3 text-sm font-semibold transition",
                        isDarkMode
                          ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40 disabled:border-white/10 disabled:text-slate-500"
                          : "border-slate-200 bg-white text-slate-700 hover:border-slate-950 disabled:border-slate-200 disabled:text-slate-400",
                      )}
                      disabled={history.length === 0}
                      onClick={requestUndo}
                      type="button"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>Undo</span>
                    </button>
                    <div className="relative" data-actions-menu-root="true">
                      <button
                        aria-label="Settings"
                        className={clsx(
                          "inline-flex h-[52px] items-center justify-center gap-2 rounded-2xl border px-4 transition",
                          isDarkMode
                            ? "border-white/10 bg-slate-950/60 text-slate-100 hover:border-white/40"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                        )}
                        onClick={() => {
                          setIsBoardsMenuOpen(false);
                          setIsActionsMenuOpen((current) => !current);
                        }}
                        type="button"
                      >
                        <Settings2 className="h-4 w-4" />
                        <span>Settings</span>
                      </button>
                      {isActionsMenuOpen ? (
                        <ViewportMenuPanel
                          data-actions-menu-root="true"
                          className={clsx(
                            "z-[260] min-w-[220px] rounded-3xl border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.2)] backdrop-blur",
                            isDarkMode
                              ? "border-white/10 bg-slate-950/95 text-slate-100"
                              : "border-slate-200 bg-white/95 text-slate-700",
                          )}
                        >
                          <VisualThemeControl />
                          <button
                            className={clsx(
                              "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                              isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                            )}
                            onClick={openShareModal}
                            type="button"
                          >
                            <Share2 className="h-4 w-4" />
                            Share
                          </button>
                          <div className="rounded-2xl">
                            <MenuSectionButton
                              icon={<Sparkles className="h-4 w-4" />}
                              label="Customization"
                              isDarkMode={isDarkMode}
                              isOpen={isCustomizationMenuOpen}
                              onClick={() => {
                                setIsCustomizationMenuOpen((current) => !current);
                                setIsMaintenanceMenuOpen(false);
                                setIsTransferMenuOpen(false);
                              }}
                            />
                            {isCustomizationMenuOpen ? (
                              <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                                <div className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                  <span>Tier List View</span>
                                  <ToggleSwitch
                                    ariaLabel="Toggle Tier List View"
                                    enabled={activeBoardLayout === "tier-list"}
                                    isDarkMode={isDarkMode}
                                    onClick={toggleBoardViewLayout}
                                  />
                                </div>
                                <div className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                  <span>Compact View</span>
                                  <ToggleSwitch
                                    ariaLabel="Toggle Compact View"
                                    enabled={activeBoardSettings.collapseCards}
                                    isDarkMode={isDarkMode}
                                    onClick={toggleCollapseCardsSetting}
                                  />
                                </div>
                                <div className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}>
                                  <span>Tier Highlights</span>
                                  <ToggleSwitch
                                    ariaLabel="Toggle Tier Highlights"
                                    enabled={activeBoardSettings.showTierHighlights}
                                    isDarkMode={isDarkMode}
                                    onClick={() => updateActiveBoardSettings({ showTierHighlights: !activeBoardSettings.showTierHighlights })}
                                  />
                                </div>
                                {renderTierListCustomizationControls()}
                                <button
                                  className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                  onClick={promptForCardLabel}
                                  type="button"
                                >
                                  <span>Card Label</span>
                                  <span className="text-xs opacity-70">{activeBoardSettings.cardLabel?.trim() || boardVocabulary.singular}</span>
                                </button>
                                <button
                                  className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                  onClick={() => setIsBoardIconModalOpen(true)}
                                  type="button"
                                >
                                  <span>Board Icon</span>
                                  {renderBoardIcon(boardIconKeysById.get(activeBoardId) ?? "game", activeBoard.settings?.boardIconUrl, "h-4 w-4")}
                                </button>
                                <button
                                  className={clsx("flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")}
                                  onClick={() => {
                                    setIsBoardFieldSettingsModalOpen(true);
                                    setIsActionsMenuOpen(false);
                                    setIsMobileActionsOpen(false);
                                  }}
                                  type="button"
                                >
                                  <span>Fields</span>
                                  <Settings2 className="h-4 w-4 opacity-70" />
                                </button>
                              </div>
                            ) : null}
                          </div>
                          <div className="rounded-2xl">
                            <MenuSectionButton
                              icon={<Wrench className="h-4 w-4" />}
                              label="Maintenance"
                              isDarkMode={isDarkMode}
                              isOpen={isMaintenanceMenuOpen}
                              onClick={() => {
                                setIsMaintenanceMenuOpen((current) => !current);
                                setIsBoardsMenuOpen(false);
                                setIsCustomizationMenuOpen(false);
                                setIsTransferMenuOpen(false);
                              }}
                            />
                            {isMaintenanceMenuOpen ? (
                              <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openDuplicateCleanupModal()} type="button">
                                  <Trash2 className="h-4 w-4" />
                                  Delete Duplicates
                                </button>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => openTitleTidyModal()} type="button">
                                  <Sparkles className="h-4 w-4" />
                                  Tidy Titles
                                </button>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openSeriesScrapeModal(); }} type="button">
                                  <WandSparkles className="h-4 w-4" />
                                  Series Scraper
                                </button>
                                <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={() => { void openThumbnailScrapeModal(); }} type="button">
                                  <ImagePlus className="h-4 w-4" />
                                  Thumbnail Scraper
                                </button>
                                {activeBoardLayout === "tier-list" ? (
                                  <>
                                    <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={syncKanbanCardsToTierListPool} type="button">
                                      <ArrowLeftRight className="h-4 w-4" />
                                      Sync Kanban to Tier List
                                    </button>
                                    <button className={clsx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-white")} onClick={resetTierListToPool} type="button">
                                      <RotateCcw className="h-4 w-4" />
                                      Reset Tier List
                                    </button>
                                  </>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          <div className="rounded-2xl">
                            <MenuSectionButton
                              icon={<Upload className="h-4 w-4" />}
                              label="Import/Export"
                              isDarkMode={isDarkMode}
                              isOpen={isTransferMenuOpen}
                              onClick={() => {
                                setIsTransferMenuOpen((current) => !current);
                                setIsBoardsMenuOpen(false);
                                setIsCustomizationMenuOpen(false);
                                setIsMaintenanceMenuOpen(false);
                              }}
                            />
                            {isTransferMenuOpen ? (
                              <div className={clsx("mt-1 space-y-1 rounded-2xl px-2 pb-2", isDarkMode ? "bg-white/5" : "bg-slate-50")}>
                                <button
                                  className={clsx(
                                    "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                    isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                                  )}
                                  onClick={() => {
                                    setIsImportModalOpen(true);
                                    setIsActionsMenuOpen(false);
                                  }}
                                  type="button"
                                >
                                  <Upload className="h-4 w-4" />
                                  Import
                                </button>
                                <button
                                  className={clsx(
                                    "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                    isDarkMode ? "hover:bg-white/10" : "hover:bg-white",
                                  )}
                                  onClick={exportActiveBoardAsJson}
                                  type="button"
                                >
                                  <Save className="h-4 w-4" />
                                  Export
                                </button>
                              </div>
                            ) : null}
                          </div>
                          <button
                            className={clsx(
                              "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                              isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                            )}
                            onClick={() => {
                              void toggleThemePreference();
                              setIsActionsMenuOpen(false);
                            }}
                            type="button"
                          >
                            {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                            {isDarkMode ? "Lumos" : "Nox"}
                          </button>
                          <button
                            className={clsx("flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition", isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100")}
                            onClick={() => void openBoardHistory()}
                            type="button"
                          >
                            <BookOpen className="h-4 w-4" />
                            Board history
                          </button>
                          {drive.signedIn ? (
                            <button
                              className={clsx(
                                "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                              )}
                              onClick={handleSignOut}
                              type="button"
                            >
                              <LogOut className="h-4 w-4" />
                              Disconnect Google Drive
                            </button>
                          ) : drive.enabled ? (
                            <button
                              className={clsx(
                                "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition",
                                isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                              )}
                              disabled={isAuthLoading}
                              onClick={() => {
                                void handleOAuthLogin("google");
                                setIsActionsMenuOpen(false);
                              }}
                              type="button"
                            >
                              <LogOut className="h-4 w-4" />
                              Sign in with Google
                            </button>
                          ) : null}
                        </ViewportMenuPanel>
                      ) : null}
                    </div>
                    <SaveStatusButton
                      className="hidden lg:block"
                      isDarkMode={isDarkMode}
                      isPersisting={isPersisting}
                      isMobileViewport={isMobileViewport}
                      lastSavedAt={drive.signedIn ? drive.lastSyncAt ?? lastSavedAt : lastSavedAt}
                      onRequireLogin={() => setIsSaveLoginModalOpen(true)}
                      onSync={() => void syncBoardNow()}
                      requiresLogin={drive.enabled && !drive.signedIn}
                      saveErrorMessage={drive.error ?? saveErrorMessage}
                      saveState={displayedSaveState}
                    />
                  </div>
                </div>
              )}
            </div>
            <DndContext
              autoScroll={{
                enabled: false,
                activator: AutoScrollActivator.Pointer,
                acceleration: 10,
                interval: 4,
                threshold: { x: 0.16, y: 0.28 },
              }}
              sensors={sensors}
              collisionDetection={(args) => {
                if (activeBoardLayout === "board" && isDragGapSuppressed) {
                  return [];
                }

                const boardPointerCoordinates =
                  args.pointerCoordinates ?? dragPointerCoordsRef.current;

                if (
                  activeBoardLayout === "board" &&
                  boardPointerCoordinates &&
                  !isDragGapSuppressed
                ) {
                  const boardInsertCollision = getBoardInsertCollision(
                    boardPointerCoordinates,
                    args.droppableContainers as Array<{ id: string | number }>,
                  );

                  return boardInsertCollision ?? [];
                }

                const tierListPointerCoordinates =
                  activeBoardLayout === "tier-list"
                    ? args.pointerCoordinates ?? dragPointerCoordsRef.current
                    : null;

                if (
                  activeBoardLayout === "tier-list" &&
                  tierListPointerCoordinates &&
                  !isDragGapSuppressed
                ) {
                  const tierListInsertCollision = getTierListInsertCollision(
                    tierListPointerCoordinates,
                    args.droppableContainers as Array<{ id: string | number }>,
                  );

                  if (tierListInsertCollision) {
                    return tierListInsertCollision;
                  }
                }

                const tierListArgs =
                  activeBoardLayout === "tier-list" &&
                  !args.pointerCoordinates &&
                  dragPointerCoordsRef.current
                    ? {
                        ...args,
                        pointerCoordinates: dragPointerCoordsRef.current,
                      }
                    : args;
                const pointerHits = pointerWithin(tierListArgs);
                if (pointerHits.length > 0) {
                  if (isDragGapSuppressed) {
                    return pointerHits.filter(
                      (hit) => !String(hit.id).startsWith("insert::"),
                    );
                  }
                  const insertHits = pointerHits.filter((hit) =>
                    String(hit.id).startsWith("insert::"),
                  );
                  return insertHits.length > 0 ? insertHits : pointerHits;
                }

                return closestCorners(tierListArgs);
              }}
              onDragStart={({ active, activatorEvent }) => {
                const activeId = String(active.id);
                setIsCardDragging(true);
                beginDesktopAddCardCooldown();
                captureDragPointer(activatorEvent);
                lastBoardInsertTargetRef.current = null;
                setActiveTierListInsertTarget(null);
                if (activeBoardLayout === "board") {
                  const sourceColumnId = findColumnIdForEntry(activeId);
                  const sourceCards = sourceColumnId ? cardsByColumn[sourceColumnId] ?? [] : [];
                  const sourceIndex = sourceCards.findIndex((card) => card.entryId === activeId);

                  if (sourceColumnId && sourceIndex >= 0) {
                    applyActiveBoardInsertTarget(
                      {
                        columnId: sourceColumnId,
                        insertIndex: sourceIndex,
                      },
                      { syncVisualState: true },
                    );
                  } else {
                    setActiveBoardInsertTarget(null);
                  }
                } else {
                  setActiveBoardInsertTarget(null);
                }
                setActiveDragEntryId(activeId);
              }}
              onDragCancel={() => {
                setIsCardDragging(false);
                setIsDragGapSuppressed(false);
                endDesktopAddCardCooldownWithDelay();
                setDragPointerKind(null);
                dragPointerCoordsRef.current = null;
                lastBoardInsertTargetRef.current = null;
                setActiveBoardInsertTarget(null);
                setActiveTierListInsertTarget(null);
                setActiveDragEntryId(null);
              }}
              onDragMove={() => {
                if (activeBoardLayout === "tier-list") {
                  const pointerCoordinates = dragPointerCoordsRef.current;
                  const nextTarget = pointerCoordinates
                    ? resolveTierListInsertTarget(pointerCoordinates)
                    : null;

                  setActiveTierListInsertTarget((current) =>
                    current?.columnId === nextTarget?.columnId &&
                    current?.insertIndex === nextTarget?.insertIndex
                      ? current
                      : nextTarget,
                  );
                }
              }}
              onDragEnd={handleDragEnd}
            >
              {activeBoardLayout === "tier-list" ? (
                <div
                  ref={boardLaneRef}
                  className="scrollbar-hidden relative z-10 flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
                  onScroll={(event) => {
                    if (isMobileViewport && event.currentTarget.scrollLeft !== 0) {
                      event.currentTarget.scrollLeft = 0;
                    }
                  }}
                  style={{
                    touchAction: isCardDragging ? "none" : "pan-y pinch-zoom",
                    overscrollBehaviorY: "contain",
                    overscrollBehaviorX: "none",
                    WebkitOverflowScrolling: "touch",
                  }}
                >
                  {tierListRows.map(({ row, cards }) => {
                    const visibleCards = filterCards(
                      cards,
                      effectiveSearchTerm,
                      seriesFilter,
                    );

                    return (
                      <Fragment key={row.id}>
                        <TierListRow
                          addLabel={boardVocabulary.singular}
                          cards={visibleCards}
                          collapseCards={activeBoardSettings.collapseCards}
                          column={row}
                          frontFieldDefinitions={activeBoardFieldDefinitions}
                          isDarkMode={isDarkMode}
                          isMobileViewport={isMobileViewport}
                          isEditingColumn={editingColumnId === row.id}
                          isFreshColumnEdit={freshColumnEditId === row.id}
                          editingColumnDraft={editingColumnDraft}
                          isUnsortedRow={row.id === tierListPoolRowId}
                          onColumnDraftChange={setEditingColumnDraft}
                          onCancelColumnEdit={cancelEditingColumn}
                          onSaveColumnEdit={() => saveEditingColumn(row.id)}
                          onOpenRowOptions={(anchorRect) => openTierRowOptions(row.id, anchorRect)}
                          onOpenAddChooser={openTierRowAddChooser}
                          onDragScrollActivity={suppressDragGapsTemporarily}
                          onEditCard={startEditingCard}
                          isAnyCardDragging={isCardDragging}
                          isDragGapSuppressed={isDragGapSuppressed}
                          isActiveDragTarget={activeTierListInsertTarget?.columnId === row.id}
                          cardAspectRatio={tierListCardAspectRatio}
                          rowOverflow={tierListRowOverflow}
                          showArtworkOnCards={shouldShowArtworkOnCards}
                          showSeriesOnCards={Boolean(seriesFieldDefinition?.showOnCardFront)}
                        />
                        {row.id !== tierListPoolRowId ? (
                          <TierListAddRowDivider
                            isDarkMode={isDarkMode}
                            isMobileViewport={isMobileViewport}
                            mobileArmed={revealedMobileAddTierRowIndex === tierListRows.findIndex((item) => item.row.id === row.id) + 1}
                            onArm={() =>
                              setRevealedMobileAddTierRowIndex(
                                tierListRows.findIndex((item) => item.row.id === row.id) + 1,
                              )
                            }
                            onClick={() => addTierListRowAt(tierListRows.findIndex((item) => item.row.id === row.id) + 1)}
                          />
                        ) : null}
                      </Fragment>
                    );
                  })}
                </div>
              ) : (
                <div
                  ref={boardLaneRef}
                  className={clsx(
                    "scrollbar-hidden relative z-10 flex w-full min-w-0 max-w-full items-start overflow-x-auto overflow-y-hidden pb-[calc(env(safe-area-inset-bottom)+0.1rem)] max-sm:[[data-theme=polished]_&]:pb-0",
                    isMobileViewport
                      ? clsx("gap-2 px-0 max-sm:min-h-0 max-sm:flex-1", isCardDragging ? "snap-none" : "snap-x snap-mandatory")
                      : "snap-x snap-mandatory gap-2 px-6 sm:px-0 sm:snap-none",
                  )}
                  style={
                    isMobileViewport
                      ? {
                          paddingInline: mobileBoardLaneInset,
                          scrollPaddingInline: mobileBoardLaneInset,
                          touchAction: isCardDragging ? "none" : "pan-x pinch-zoom",
                          overflowX: isCardDragging ? "hidden" : undefined,
                          overscrollBehaviorX: "contain",
                          overscrollBehaviorY: "none",
                          overscrollBehavior: "contain",
                          WebkitOverflowScrolling: isCardDragging ? "auto" : "touch",
                        }
                      : undefined
                  }
                  onScroll={(event) => {
                    if (!isMobileViewport) return;
                    const lane = event.currentTarget;
                    const cols = lane.querySelectorAll<HTMLElement>("[data-column-id]");
                    let best = 0; let bestDist = Number.POSITIVE_INFINITY;
                    cols.forEach((el, i) => { const d = Math.abs(el.offsetLeft - lane.scrollLeft - 8); if (d < bestDist) { bestDist = d; best = i; } });
                    setMobileLaneIndex((cur) => (cur === best ? cur : best));
                  }}
                  onTouchMove={(event) => {
                    if (isCardDragging && event.cancelable) {
                      event.preventDefault();
                    }
                  }}
                >
                  {columns.map((column, columnIndex) => {
                    const visibleCards = filterCards(
                      cardsByColumn[column.id] ?? [],
                      effectiveSearchTerm,
                      seriesFilter,
                    );

                    return (
                      <div key={column.id} className="contents">
                        <BoardColumn
                          column={column}
                          fullCards={cardsByColumn[column.id] ?? []}
                          addLabel={boardVocabulary.singular}
                          collapseCards={activeBoardSettings.collapseCards}
                          showSeriesOnCards={Boolean(seriesFieldDefinition?.showOnCardFront)}
                          showArtworkOnCards={shouldShowArtworkOnCards}
                          showTierHighlights={activeBoardSettings.showTierHighlights}
                          isDarkMode={isDarkMode}
                          isMobileViewport={isMobileViewport}
                          frontFieldDefinitions={activeBoardFieldDefinitions}
                          disableAddAffordances={Boolean(column.mirrorsEntireBoard) || hasBlockingMenuOpen}
                          suppressAddCardAffordances={isDesktopAddCardCooldownActive}
                          isCardDragging={isCardDragging}
                          isDragGapSuppressed={false}
                          activeDragEntryId={activeDragEntryId}
                          activeBoardInsertTarget={activeBoardInsertTarget}
                          cards={visibleCards}
                          activeTierFilter={columnTierFilters[column.id] ?? "all"}
                          upNextActive={Boolean(columnUpNextFilters[column.id])}
                          upNextEntries={upNextEntries}
                          onToggleUpNext={toggleColumnUpNextFilter}
                          columnSearchTerm={columnSearchTerms[column.id] ?? ""}
                          onColumnSearchTermChange={setColumnSearchTerm}
                          currentSeriesFilter={seriesFilter}
                          filtering={filtering}
                          isEditingColumn={editingColumnId === column.id}
                          isFreshColumnEdit={freshColumnEditId === column.id}
                          editingColumnDraft={editingColumnDraft}
                          onColumnDraftChange={setEditingColumnDraft}
                          onEditColumn={() => startEditingColumn(column)}
                          onCancelColumnEdit={cancelEditingColumn}
                          onSaveColumnEdit={() => saveEditingColumn(column.id)}
                          onEditCard={startEditingCard}
                          onAddCard={openAddGameModal}
                          onStartBoardCardDrag={startPendingBoardDrag}
                          suppressBoardCardClickUntil={suppressBoardCardClickUntilRef.current}
                          onOpenPairwiseQuiz={() => {
                            void openPairwiseQuiz(column.id);
                          }}
                          onSortCards={sortColumnCards}
                          isMenuOpen={openColumnMenuId === column.id}
                          isSortMenuOpen={openColumnSortMenuId === column.id}
                          isFilterMenuOpen={openColumnFilterMenuId === column.id}
                          isMirrorMenuOpen={openColumnMirrorMenuId === column.id}
                          isColumnsMenuOpen={openColumnColumnsMenuId === column.id}
                          isMaintenanceMenuOpen={openColumnMaintenanceMenuId === column.id}
                          onToggleMenu={() =>
                            setOpenColumnMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId !== column.id) {
                                setOpenColumnSortMenuId(null);
                                setOpenColumnFilterMenuId(null);
                                setOpenColumnMirrorMenuId(null);
                                setOpenColumnColumnsMenuId(null);
                                setOpenColumnMaintenanceMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onToggleSortMenu={() =>
                            setOpenColumnSortMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId === column.id) {
                                setOpenColumnFilterMenuId(null);
                                setOpenColumnMirrorMenuId(null);
                                setOpenColumnColumnsMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onToggleFilterMenu={() =>
                            setOpenColumnFilterMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId === column.id) {
                                setOpenColumnSortMenuId(null);
                                setOpenColumnMirrorMenuId(null);
                                setOpenColumnColumnsMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onToggleMirrorMenu={() =>
                            setOpenColumnMirrorMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId === column.id) {
                                setOpenColumnSortMenuId(null);
                                setOpenColumnFilterMenuId(null);
                                setOpenColumnColumnsMenuId(null);
                                setOpenColumnMaintenanceMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onToggleColumnsMenu={() =>
                            setOpenColumnColumnsMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId === column.id) {
                                setOpenColumnSortMenuId(null);
                                setOpenColumnFilterMenuId(null);
                                setOpenColumnMirrorMenuId(null);
                                setOpenColumnMaintenanceMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onToggleMaintenanceMenu={() =>
                            setOpenColumnMaintenanceMenuId((current) => {
                              const nextId = current === column.id ? null : column.id;
                              if (nextId === column.id) {
                                setOpenColumnSortMenuId(null);
                                setOpenColumnFilterMenuId(null);
                                setOpenColumnMirrorMenuId(null);
                                setOpenColumnColumnsMenuId(null);
                              }
                              return nextId;
                            })
                          }
                          onOpenDuplicateCleanup={() => openDuplicateCleanupModal(column.id)}
                          onOpenMoveAll={() => requestMoveAllCards(column.id)}
                          onOpenTitleTidy={() => openTitleTidyModal(column.id)}
                          onOpenSeriesScrape={() => {
                            void openSeriesScrapeModal(column.id);
                          }}
                          onOpenThumbnailScrape={() => {
                            void openThumbnailScrapeModal(column.id);
                          }}
                          onDeleteColumn={deleteColumn}
                          onToggleBoardMirrorColumn={toggleBoardMirrorColumn}
                          onToggleDontRank={toggleColumnDontRank}
                          onToggleExcludeFromBoardMirrors={toggleExcludeColumnFromBoardMirrors}
                          onLinkMirrorMatches={linkMatchingMirrorCards}
                          onSetTierFilter={setColumnTierFilter}
                          onSetSeriesFilter={(nextSeries) => {
                            setSeriesFilter(nextSeries);
                            setOpenColumnMenuId(null);
                          }}
                          onDragScrollActivity={refreshBoardInsertTargetFromPointer}
                          onColumnDragStart={setDraggingColumnId}
                          onColumnDrop={moveColumnToTarget}
                          onMoveColumnLeft={(columnId) => moveColumnByDirection(columnId, "left")}
                          onMoveColumnRight={(columnId) => moveColumnByDirection(columnId, "right")}
                          onAddColumnLeft={() => {
                            setOpenColumnMenuId(null);
                            setOpenColumnColumnsMenuId(null);
                            addColumnAt(columnIndex);
                          }}
                          onAddColumnRight={() => {
                            setOpenColumnMenuId(null);
                            setOpenColumnColumnsMenuId(null);
                            addColumnAt(columnIndex + 1);
                          }}
                          draggingColumnId={draggingColumnId}
                          revealedMobileAddCardTarget={revealedMobileAddCardTarget}
                          onRevealMobileAddCardTarget={setRevealedMobileAddCardTarget}
                        />
                        {!isMobileViewport ? (
                          <AddColumnButton
                            inline
                            isDarkMode={isDarkMode}
                            isMobileViewport={isMobileViewport}
                            mobileArmed={revealedMobileAddColumnIndex === columnIndex + 1}
                            onArm={() => setRevealedMobileAddColumnIndex(columnIndex + 1)}
                            onClick={() => {
                              setRevealedMobileAddColumnIndex(null);
                              addColumnAt(columnIndex + 1);
                            }}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                  {columns.length === 0 ? (
                    <div className="flex min-h-[220px] w-full items-center justify-center">
                      <AddColumnButton
                        isDarkMode={isDarkMode}
                        isMobileViewport={isMobileViewport}
                        onClick={() => addColumnAt(0)}
                      />
                    </div>
                  ) : null}
                </div>
              )}
              {typeof document !== "undefined" && activeDragCard
                ? activeBoardLayout === "board" && customBoardDrag && dragPointerCoordsRef.current
                  ? createPortal(
                      <div
                        ref={customBoardDragOverlayRef}
                        className="pointer-events-none fixed left-0 top-0 z-[300]"
                        style={{
                          transform: `translate3d(${dragPointerCoordsRef.current.x - customBoardDrag.pointerOffsetX}px, ${dragPointerCoordsRef.current.y - customBoardDrag.pointerOffsetY}px, 0)`,
                          willChange: "transform",
                        }}
                      >
                        <div className="sorta-drag-lift pointer-events-none opacity-100" style={{ width: customBoardDrag.width }}>
                          <CardTile
                            card={activeDragCard}
                            collapseCards={activeBoardSettings.collapseCards}
                            isDarkMode={isDarkMode}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showArtwork={shouldShowArtworkOnCards}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            rankBadge={activeDragRankBadge}
                            mobileArtworkVariant={isMobileViewport ? "board" : undefined}
                            cardAspectRatio="landscape"
                            showDragCursor={false}
                          />
                        </div>
                      </div>,
                      document.body,
                    )
                  : createPortal(
                      <DragOverlay dropAnimation={null}>
                        <div
                          className={clsx(
                            "sorta-drag-lift pointer-events-none opacity-100",
                            activeBoardLayout === "tier-list"
                              ? getTierListOverlayWidthClass(tierListCardAspectRatio, isMobileViewport)
                              : "w-[min(calc(100vw-3rem),320px)]",
                          )}
                        >
                          <CardTile
                            card={activeDragCard}
                            collapseCards={activeBoardSettings.collapseCards}
                            isDarkMode={isDarkMode}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showArtwork={shouldShowArtworkOnCards}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            rankBadge={activeDragRankBadge}
                            forceSquare={activeBoardLayout === "tier-list" && tierListCardAspectRatio === "square"}
                            mobileArtworkVariant={
                              activeBoardLayout === "tier-list"
                                ? getTierListArtworkVariant(tierListCardAspectRatio, isMobileViewport)
                                : isMobileViewport
                                  ? "board"
                                  : undefined
                            }
                            compactImageOnly={false}
                            hideTextOverlay={false}
                            cardAspectRatio={
                              activeBoardLayout === "tier-list"
                                ? isMobileViewport
                                  ? "portrait"
                                  : tierListCardAspectRatio
                                : "landscape"
                            }
                          />
                        </div>
                      </DragOverlay>,
                      document.body,
                    )
                : null}
            </DndContext>
            {isMobileViewport && activeBoardLayout === "board" && columns.length > 1 && !isCardDragging ? (
              <div aria-hidden="true" className="flex items-center justify-center gap-1.5 pb-1 pt-2">
                {columns.map((c, i) => (
                  <span key={c.id} className={clsx("h-[7px] rounded-full transition-all duration-300", i === mobileLaneIndex ? (isDarkMode ? "w-[18px] bg-white" : "w-[18px] bg-slate-900") : (isDarkMode ? "w-[7px] bg-white/35" : "w-[7px] bg-slate-900/25"))} />
                ))}
              </div>
            ) : null}
          </section>
        </section>

        {isMobileViewport && activeMobileFilterTrayMode ? (
          <div className="pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom)+1rem)] right-4 z-[125] flex max-w-[calc(100vw-2rem)] justify-end lg:hidden">
            <div
              className={clsx(
                "pointer-events-auto w-[min(calc(100vw-2rem),320px)] rounded-(--sorta-radius-24) border p-3 shadow-[0_24px_60px_rgba(19,27,68,0.24)] backdrop-blur",
                isDarkMode
                  ? "border-white/10 bg-slate-900/94 text-slate-100"
                  : "border-white/80 bg-white/94 text-slate-900",
              )}
            >
              <div className="flex items-center justify-between gap-3">
                <p className={clsx("text-[11px] font-semibold uppercase tracking-[0.22em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                  {activeMobileFilterTrayMode === "series" ? "Series Filter" : "Search"}
                </p>
                <button
                  className={clsx(
                    "inline-flex h-8 w-8 items-center justify-center rounded-full transition",
                    isDarkMode ? "text-slate-400 hover:bg-white/10 hover:text-white" : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
                  )}
                  onClick={() => {
                    if (activeMobileFilterTrayMode === "series") {
                      setSeriesFilter("");
                    } else {
                      setSearchTerm("");
                    }
                    setIsHeaderSeriesMenuOpen(false);
                  }}
                  type="button"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3">
                {activeMobileFilterTrayMode === "series" ? (
                  <SeriesFilterButton
                    allSeries={allSeries}
                    currentSeriesFilter={seriesFilter}
                    isDarkMode={isDarkMode}
                    isOpen={isHeaderSeriesMenuOpen}
                    menuPlacement="up"
                    onSelect={(series) => {
                      setSeriesFilter(series);
                      setMobileFilterTrayMode("series");
                      setIsHeaderSeriesMenuOpen(false);
                    }}
                    onToggle={() => setIsHeaderSeriesMenuOpen((current) => !current)}
                  />
                ) : (
                  <div className="relative">
                    <input
                      className={clsx(
                        "w-full rounded-2xl border py-3 pl-4 pr-11 outline-none transition",
                        isDarkMode
                          ? "border-white/10 bg-slate-950/60 text-white placeholder:text-slate-500 focus:border-white/40"
                          : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                      )}
                      placeholder="Search title or series"
                      value={searchTerm}
                      onChange={(event) => {
                        setMobileFilterTrayMode("search");
                        setSearchTerm(event.target.value);
                      }}
                    />
                    {searchTerm ? (
                      <button
                        aria-label="Clear search"
                        className={clsx(
                          "absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full transition",
                          isDarkMode
                            ? "text-slate-400 hover:bg-white/10 hover:text-white"
                            : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
                        )}
                        onClick={() => setSearchTerm("")}
                        type="button"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        <EditCardDialog
          activeBoardFieldDefinitions={activeBoardFieldDefinitions}
          boardSingular={boardVocabulary.singular}
          canRankByQuiz={Boolean(
            editingCardId &&
              (() => {
                const editingColumnId = findColumnIdForEntry(editingCardId);
                const editingColumn = columns.find((column) => column.id === editingColumnId);
                return (
                  editingColumn &&
                  isRankedColumn(editingColumn) &&
                  (cardsByColumn[editingColumn.id] ?? []).length > 1
                );
              })(),
          )}
          currentCardIsMirrored={getCardLinkedSiblings(cardsByColumn, editingCardId).length > 0}
          defaultDateFieldFormat={DEFAULT_DATE_FIELD_FORMAT}
          editArtworkInputRef={editArtworkInputRef}
          editingCardDraft={editingCardDraft}
          editingCardId={editingCardId}
          editingDuplicateAction={editingDuplicateAction}
          isDarkMode={isDarkMode}
          isEditFieldSettingsOpen={isEditFieldSettingsOpen}
          isOpen={Boolean(editingCardId && editingCardDraft)}
          isUploadingArtwork={isUploadingArtwork}
          mirroredSiblingColumnTitle={getMirroredSiblingColumnTitle(editingCardId)}
          notesFieldLabel={notesFieldLabel}
          onArtworkFileSelection={(event) => {
            void handleArtworkFileSelection("edit", event);
          }}
          onClose={cancelEditingCard}
          onOpenSibling={() => requestUnlinkMirroredCard(editingCardId)}
          onCopy={() => {
            const currentCard = editingCardId
              ? Object.values(cardsByColumn)
                  .flat()
                  .find((card) => card.entryId === editingCardId)
              : null;
            if (currentCard) {
              copyCardToDraft(currentCard);
            }
          }}
          onCustomFieldChange={(fieldId, value) =>
            setEditingCardDraft((current) =>
              current
                ? {
                    ...current,
                    customFields: {
                      ...current.customFields,
                      [fieldId]: value,
                    },
                  }
                : current,
            )
          }
          onDelete={() => {
            if (editingCardId) {
              const columnId = findColumnIdForEntry(editingCardId);
              if (columnId) {
                requestDeleteCard(columnId, editingCardId);
              }
            }
          }}
          onImageUrlChange={(value) => {
            setEditingDuplicateAction(null);
            setEditingCardDraft((current) =>
              current ? { ...current, imageUrl: value, imageStoragePath: undefined } : current,
            );
          }}
          onMobileTierListImageUrlChange={(value) => {
            setEditingDuplicateAction(null);
            setEditingCardDraft((current) =>
              current ? { ...current, mobileTierListImageUrl: value } : current,
            );
          }}
          onMove={() => {
            const currentCard = editingCardId
              ? Object.values(cardsByColumn)
                  .flat()
                  .find((card) => card.entryId === editingCardId)
              : null;
            if (currentCard) {
              openMoveCardModal(currentCard);
            }
          }}
          onRankByQuiz={() => {
            const currentCard = editingCardId
              ? Object.values(cardsByColumn)
                  .flat()
                  .find((card) => card.entryId === editingCardId)
              : null;
            if (currentCard) {
              void startPairwiseCardPlacementQuiz(currentCard);
            }
          }}
          onNotesChange={(value) =>
            setEditingCardDraft((current) =>
              current ? { ...current, notes: value } : current,
            )
          }
          onUpNextChange={(value) =>
            setEditingCardDraft((current) =>
              current ? { ...current, upNext: value } : current,
            )
          }
          onOpenGifSearch={(field) => autofillEditingCardImageForField(field, "gif")}
          onOpenImageSearch={(field) => autofillEditingCardImageForField(field, "image")}
          onOpenUploadPicker={(field) => openArtworkUploadPicker("edit", field)}
          artworkPasteError={artworkPasteError?.target === "edit" ? artworkPasteError.message : null}
          onPasteArtwork={(field, input) => {
            void pasteArtworkFromClipboard("edit", field, input);
          }}
          onPasteImage={(event) => handleArtworkPasteEvent("edit", event)}
          onReleaseYearChange={(value) =>
            setEditingCardDraft((current) =>
              current
                ? {
                    ...current,
                    releaseYear: value.replace(/[^\d]/g, "").slice(0, 4),
                  }
                : current,
            )
          }
          onResolveDuplicate={resolveEditingDuplicate}
          onSeriesChange={(value) => {
            setEditingDuplicateAction(null);
            setEditingCardDraft((current) =>
              current ? { ...current, series: value } : current,
            );
          }}
          onSubmit={handleEditingCardSubmit}
          onTitleChange={(value) => {
            setEditingDuplicateAction(null);
            setEditingCardDraft((current) =>
              current ? { ...current, title: value } : current,
            );
          }}
          onToggleFieldSettings={() => setIsEditFieldSettingsOpen((current) => !current)}
          onToggleFieldVisibility={toggleActiveBoardFieldVisibility}
          releaseYearFieldLabel={releaseYearFieldLabel}
          seriesFieldLabel={seriesFieldLabel}
          shouldShowImageField={shouldShowImageField}
          shouldShowNotesField={shouldShowNotesField}
          shouldShowReleaseYearField={shouldShowReleaseYearField}
          shouldShowSeriesField={shouldShowSeriesField}
          visibleCustomFieldDefinitions={visibleCustomFieldDefinitions}
          normalizeDateFieldInput={normalizeDateFieldInput}
        />

        <input
          accept="image/*,.gif"
          className="hidden"
          onChange={(event) => { void handleArtworkFileSelection("draft", event); }}
          ref={addArtworkInputRef}
          type="file"
        />
        <AddCardDialog
          activeBoardFieldDefinitions={activeBoardFieldDefinitions}
          addCardTargetColumnId={addCardTarget?.tierRowId ?? addCardTarget?.columnId ?? columns[0]?.id ?? ""}
          allSeries={allSeries}
          boardSingular={boardVocabulary.singular}
          columnLabel={activeBoardLayout === "tier-list" ? "Row" : "Column"}
          columns={addCardSelectorOptions}
          defaultDateFieldFormat={DEFAULT_DATE_FIELD_FORMAT}
          draft={draft}
          draftDuplicateAction={draftDuplicateAction}
          isAddFieldSettingsOpen={isAddFieldSettingsOpen}
          isDarkMode={isDarkMode}
          isOpen={Boolean(addCardTarget) && !isMobileQuickAddPanelOpen}
          isUploadingArtwork={isUploadingArtwork}
          newColumnOption={NEW_COLUMN_OPTION}
          notesFieldLabel={notesFieldLabel}
          onClose={closeAddGameModal}
          onColumnIdChange={(value) => {
            if (activeBoardLayout === "tier-list" && addCardTarget) {
              setDraft((current) => ({
                ...current,
                columnId: value,
              }));
              setAddCardTarget((current) =>
                current
                  ? {
                      ...current,
                      columnId: defaultAddCardColumnId,
                      insertIndex: (cardsByColumn[defaultAddCardColumnId] ?? []).length,
                      tierRowId: value,
                      tierInsertIndex: normalizedTierListView.entryIdsByRow[value]?.length ?? 0,
                    }
                  : current,
              );
              return;
            }

            setDraft((current) => ({
              ...current,
              columnId: value,
            }));
          }}
          allowCreateNewColumn={activeBoardLayout !== "tier-list"}
          onCustomFieldChange={(fieldId, value) =>
            setDraft((current) => ({
              ...current,
              customFields: {
                ...current.customFields,
                [fieldId]: value,
              },
            }))
          }
          onImageUrlChange={(value) => {
            setDraftDuplicateAction(null);
            setDraft((current) => ({
              ...current,
              imageUrl: value,
              imageStoragePath: undefined,
            }));
          }}
          onMobileTierListImageUrlChange={(value) => {
            setDraftDuplicateAction(null);
            setDraft((current) => ({
              ...current,
              mobileTierListImageUrl: value,
            }));
          }}
          onNewColumnTitleChange={(value) =>
            setDraft((current) => ({
              ...current,
              newColumnTitle: value,
            }))
          }
          onNotesChange={(value) =>
            setDraft((current) => ({
              ...current,
              notes: value,
            }))
          }
          onOpenGifSearch={(field) => handleAutofillDraftImageForField(field, "gif")}
          onOpenImageSearch={(field) => handleAutofillDraftImageForField(field, "image")}
          onOpenUploadPicker={(field) => openArtworkUploadPicker("draft", field)}
          artworkPasteError={artworkPasteError?.target === "draft" ? artworkPasteError.message : null}
          onPasteArtwork={(field, input) => {
            void pasteArtworkFromClipboard("draft", field, input);
          }}
          onPasteImage={(event) => handleArtworkPasteEvent("draft", event)}
          onReleaseYearChange={(value) =>
            setDraft((current) => ({
              ...current,
              releaseYear: value.replace(/[^\d]/g, "").slice(0, 4),
            }))
          }
          onResolveDuplicate={resolveDraftDuplicate}
          onSeriesChange={(value) => {
            setDraftDuplicateAction(null);
            setDraft((current) => ({ ...current, series: value }));
          }}
          onSubmit={handleDraftSubmit}
          onTitleChange={(value) => {
            setDraftDuplicateAction(null);
            setDraft((current) => ({ ...current, title: value }));
          }}
          onUpNextChange={(value) => {
            setDraft((current) => ({ ...current, upNext: value }));
          }}
          onToggleFieldSettings={() => setIsAddFieldSettingsOpen((current) => !current)}
          onToggleFieldVisibility={toggleActiveBoardFieldVisibility}
          releaseYearFieldLabel={releaseYearFieldLabel}
          seriesFieldLabel={seriesFieldLabel}
          seriesPlaceholder={boardVocabulary.seriesExamples}
          shouldShowImageField={shouldShowImageField}
          shouldShowNotesField={shouldShowNotesField}
          shouldShowReleaseYearField={shouldShowReleaseYearField}
          shouldShowSeriesField={shouldShowSeriesField}
          titlePlaceholder={boardVocabulary.titleExamples}
          visibleCustomFieldDefinitions={visibleCustomFieldDefinitions}
          normalizeDateFieldInput={normalizeDateFieldInput}
        />

        {artworkPicker ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setArtworkPicker(null)}
          >
            <div
              className={clsx(
                "flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Choose artwork
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Pick the best match from the images found for this title.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setArtworkPicker(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 grid max-h-[58vh] gap-4 overflow-y-auto pr-1 sm:grid-cols-2">
                {artworkPicker.options.map((imageUrl) => (
                  <button
                    key={imageUrl}
                    className={clsx(
                      "overflow-hidden rounded-(--sorta-radius-24) border text-left transition hover:-translate-y-0.5",
                      isDarkMode ? "border-white/10 bg-slate-950/60" : "border-slate-200 bg-slate-50",
                    )}
                    onClick={() => selectArtworkOption(imageUrl)}
                    type="button"
                  >
                    <div
                      className="aspect-video max-h-[180px] bg-cover bg-center"
                      style={{ backgroundImage: `url(${imageUrl})` }}
                    />
                    <div className="px-4 py-3 text-sm font-semibold">
                      Use this image
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {isBoardFieldSettingsModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setIsBoardFieldSettingsModalOpen(false)}
          >
            <div
              className={clsx(
                "flex max-h-[min(92vh,860px)] w-full max-w-3xl flex-col overflow-hidden rounded-(--sorta-radius-32) border shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4 px-6 pt-6">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Fields
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Add, rename, hide, or remove the fields this board uses.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setIsBoardFieldSettingsModalOpen(false)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-6">
                <FieldDefinitionManager
                  isDarkMode={isDarkMode}
                  fieldDefinitions={activeBoardFieldDefinitions}
                  onToggleVisibility={toggleActiveBoardFieldVisibility}
                  onUpdateField={updateActiveBoardField}
                  onRemoveField={removeActiveBoardField}
                  onAddField={addActiveBoardField}
                  defaultDateFieldFormat={DEFAULT_DATE_FIELD_FORMAT}
                />
              </div>
            </div>
          </div>
        ) : null}

        <ShareBoardDialog
          boardTitle={activeBoardTitle}
          columns={shareOptions}
          copiedShareUrl={copiedShareUrl}
          hasExistingShare={Boolean(activeBoard.isPublic && activeBoard.publicSlug)}
          isDarkMode={isDarkMode}
          isOpen={isShareModalOpen}
          selectedColumnIds={shareDraft.columnIds}
          shareView={shareDraft.view}
          onClose={() => setIsShareModalOpen(false)}
          onCopyAgain={() => {
            if (copiedShareUrl) {
              void copyShareUrlToClipboard(copiedShareUrl);
            }
          }}
          onShareViewChange={(view) =>
            setShareDraft((current) => {
              const nextOptions = view === "tier-list" ? normalizedTierListView.rows : columns;
              const retainedColumnIds = current.columnIds.filter((id) =>
                nextOptions.some((item) => item.id === id),
              );

              return {
                ...current,
                view,
                columnIds: retainedColumnIds.length > 0
                  ? retainedColumnIds
                  : nextOptions.map((item) => item.id),
              };
            })
          }
          onSubmit={() => {
            void shareActiveBoard();
          }}
          onToggleColumn={(columnId) =>
            setShareDraft((current) => ({
              ...current,
              columnIds: current.columnIds.includes(columnId)
                ? current.columnIds.filter((value) => value !== columnId)
                : [...current.columnIds, columnId],
            }))
          }
        />

        {isImportModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setIsImportModalOpen(false)}
          >
            <div
              className={clsx(
                "w-full max-w-[760px] rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog) sm:min-w-[680px]",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Upload a JSON file
                  </h2>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setIsImportModalOpen(false)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <p className={clsx("mt-4 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                Upload a JSON export from another list app to replace the current board
                on this device. Trello JSON is supported right now.
              </p>

              <input
                ref={fileInputRef}
                className="hidden"
                accept=".json,application/json"
                onChange={handleImportTrelloBoard}
                type="file"
              />

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() => fileInputRef.current?.click()}
                  type="button"
                >
                  <Upload className="h-4 w-4" />
                  Choose JSON File
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setIsImportModalOpen(false)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingMirrorUnlink ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingMirrorUnlink(null)}
          >
            <div
              className={clsx(
                "w-full max-w-2xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Sever clone link?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    <strong>{pendingMirrorUnlink.title}</strong>
                    {pendingMirrorUnlink.siblingColumnTitle ? ` is linked to a card in ${pendingMirrorUnlink.siblingColumnTitle}.` : " is linked to another card."}
                    {" "}Severing the link will let each card be edited independently.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingMirrorUnlink(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() => {
                    unlinkMirroredCard(pendingMirrorUnlink.entryId);
                    setPendingMirrorUnlink(null);
                  }}
                  type="button"
                >
                  <Link2 className="h-4 w-4" />
                  Sever Link
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingMirrorUnlink(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingMirrorLinkSuggestions ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingMirrorLinkSuggestions(null)}
          >
            <div
              className={clsx(
                "w-full max-w-3xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Link duplicates
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Review the matching cards below and link them to their duplicates.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingMirrorLinkSuggestions(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                {pendingMirrorLinkSuggestions.length === 0 ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    No same-title cards were found to link right now.
                  </div>
                ) : (
                  pendingMirrorLinkSuggestions.map((suggestion) => (
                    <div
                      key={suggestion.id}
                      className={clsx(
                        "relative rounded-3xl border p-4 transition",
                        suggestion.enabled
                          ? isDarkMode
                            ? "border-white/15 bg-slate-950/50 hover:bg-slate-950/70"
                            : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                          : isDarkMode
                            ? "border-white/10 bg-slate-950/20 opacity-70 hover:bg-slate-950/40"
                            : "border-slate-200 bg-slate-50/40 opacity-70 hover:bg-slate-100",
                      )}
                    >
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                        <div className="w-full shrink-0 sm:w-[240px]">
                          <CardTile
                            card={{
                              entryId: suggestion.sourceEntryId,
                              itemId: suggestion.sourceItemId,
                              title: suggestion.sourceCardTitle,
                              imageUrl: suggestion.sourceImageUrl,
                              imageStoragePath: suggestion.sourceImageStoragePath,
                              series: suggestion.sourceSeries,
                              releaseYear: suggestion.sourceReleaseYear,
                              notes: suggestion.sourceNotes,
                              customFieldValues: suggestion.sourceCustomFieldValues,
                            }}
                            collapseCards={false}
                            isDarkMode={isDarkMode}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showArtwork={shouldShowArtworkOnCards}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            rankBadge={null}
                            showDragCursor={false}
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold">{suggestion.mirrorTitle}</p>
                              <p className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                                {suggestion.kind === "link"
                                  ? `Link existing mirror card to ${suggestion.sourceColumnTitle}`
                                  : `Create a new clone from ${suggestion.sourceColumnTitle}`}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 self-center">
                              {suggestion.kind === "link" && suggestion.mirrorEntryId ? (
                                <div className="relative">
                                  <button
                                    className={clsx(
                                      "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold transition",
                                      isDarkMode ? "text-rose-300 hover:bg-rose-400/10" : "text-rose-500 hover:bg-rose-100",
                                    )}
                                    onClick={() =>
                                      setPendingMirrorDelete({
                                        columnId: suggestion.mirrorColumnId,
                                        entryId: suggestion.mirrorEntryId!,
                                        itemId: suggestion.sourceItemId,
                                        title: suggestion.mirrorTitle,
                                        columnTitle: suggestion.sourceColumnTitle,
                                      })
                                    }
                                    type="button"
                                    aria-label={`Delete ${suggestion.mirrorTitle}`}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                    Delete
                                  </button>
                                  {pendingMirrorDelete?.entryId === suggestion.mirrorEntryId ? (
                                    <div
                                      className={clsx(
                                        "absolute right-0 top-11 z-20 w-56 rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                                        isDarkMode ? "border-white/10 bg-slate-900" : "border-slate-200 bg-white",
                                      )}
                                    >
                                      <button
                                        className={clsx(
                                          "flex w-full items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                          isDarkMode ? "text-white hover:bg-white/10" : "text-slate-700 hover:bg-slate-100",
                                        )}
                                        onClick={() =>
                                          deleteOnlyMirrorCopy(
                                            pendingMirrorDelete.columnId,
                                            pendingMirrorDelete.entryId,
                                            pendingMirrorDelete.itemId,
                                          )
                                        }
                                        type="button"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                        Delete This Copy
                                      </button>
                                      <button
                                        className={clsx(
                                          "flex w-full items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                          isDarkMode ? "text-white hover:bg-white/10" : "text-slate-700 hover:bg-slate-100",
                                        )}
                                        onClick={() =>
                                          deleteAllLinkedCopies(
                                            pendingMirrorDelete.itemId,
                                            pendingMirrorDelete.entryId,
                                          )
                                        }
                                        type="button"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                        Delete Both Copies
                                      </button>
                                      <button
                                        className={clsx(
                                          "flex w-full items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                                          isDarkMode ? "text-rose-300 hover:bg-rose-400/10" : "text-rose-500 hover:bg-rose-100",
                                        )}
                                        onClick={() => setPendingMirrorDelete(null)}
                                        type="button"
                                      >
                                        <X className="h-4 w-4" />
                                        Cancel
                                      </button>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                              <span className={clsx("text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                Link
                              </span>
                              <ToggleSwitch
                                ariaLabel={`Toggle linking ${suggestion.mirrorTitle}`}
                                enabled={suggestion.enabled}
                                isDarkMode={isDarkMode}
                                onClick={() => togglePendingMirrorLinkSuggestion(suggestion.id)}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  disabled={pendingMirrorLinkSuggestions.length === 0}
                  onClick={applyPendingMirrorLinkSuggestions}
                  type="button"
                >
                  <Link2 className="h-4 w-4" />
                  Confirm Links
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingMirrorLinkSuggestions(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingMirrorDelete ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingMirrorDelete(null)}
          >
            <div
              className={clsx(
                "w-full max-w-2xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Delete mirror card?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    <strong>{pendingMirrorDelete.title}</strong> is linked to another copy. Choose whether to remove only this mirror copy or both linked cards.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingMirrorDelete(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() =>
                    deleteOnlyMirrorCopy(
                      pendingMirrorDelete.columnId,
                      pendingMirrorDelete.entryId,
                      pendingMirrorDelete.itemId,
                    )
                  }
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete This Copy
                </button>
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-rose-500 text-white hover:bg-rose-400"
                      : "bg-rose-600 text-white hover:bg-rose-500",
                  )}
                  onClick={() =>
                    deleteAllLinkedCopies(
                      pendingMirrorDelete.itemId,
                      pendingMirrorDelete.entryId,
                    )
                  }
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Both Copies
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingMirrorDelete(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingCardDelete ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingCardDelete(null)}
          >
            <div
              className={clsx(
                "w-full max-w-2xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Delete this card?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    <strong>{pendingCardDelete.title}</strong> will be removed from this column.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingCardDelete(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() => {
                    handleDeleteCard(pendingCardDelete.columnId, pendingCardDelete.entryId);
                    setPendingMirrorLinkSuggestions((current) =>
                      current?.filter((suggestion) => suggestion.mirrorEntryId !== pendingCardDelete.entryId) ?? current,
                    );
                    setPendingCardDelete(null);
                  }}
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Card
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingCardDelete(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pairwiseQuizSavedNotice ? (
          <div className="fixed right-4 top-4 z-[320]">
            <div
              className={clsx(
                "rounded-2xl px-4 py-3 text-sm font-semibold shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                pairwiseQuizSavedNotice.includes("could not")
                  ? isDarkMode
                    ? "bg-rose-500/90 text-white"
                    : "bg-rose-500 text-white"
                  : isDarkMode
                    ? "bg-emerald-500/90 text-white"
                    : "bg-emerald-500 text-white",
              )}
            >
              {pairwiseQuizSavedNotice}
            </div>
          </div>
        ) : null}

        {pendingPairwiseQuizResume ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingPairwiseQuizResume(null)}
          >
            <div
              className={clsx(
                "flex w-full max-w-xl flex-col rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Continue where you left off?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    {pendingPairwiseQuizResume.startMode === "card"
                      ? `You have saved placement quiz progress for ${pendingPairwiseQuizResume.focusCardTitle ?? "this card"} in ${pendingPairwiseQuizResume.columnTitle}.`
                      : `You have saved quiz progress for ${pendingPairwiseQuizResume.columnTitle}.`}
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingPairwiseQuizResume(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={continueSavedPairwiseQuiz}
                  type="button"
                >
                  Continue Quiz
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => {
                    if (pendingPairwiseQuizResume.startMode === "card" && pendingPairwiseQuizResume.focusEntryId) {
                      const card = Object.values(cardsByColumn)
                        .flat()
                        .find((item) => item.entryId === pendingPairwiseQuizResume.focusEntryId);
                      if (card) {
                        void persistPairwiseQuizProgress(pendingPairwiseQuizResume.columnId, null);
                        setPendingPairwiseQuizResume(null);
                        showPairwiseQuiz(buildCardPlacementQuizState(card));
                        return;
                      }
                    }

                    startPairwiseQuizFromScratch(pendingPairwiseQuizResume.columnId);
                  }}
                  type="button"
                >
                  Start From Scratch
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingPairwiseQuizResume(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pairwiseQuizState && !pairwiseQuizReview ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPairwiseQuizState(null)}
          >
            <div
              className={clsx(
                "flex max-h-[min(88dvh,calc(100dvh-2rem))] max-md:h-[88dvh] w-full max-w-[656px] flex-col overflow-hidden rounded-(--sorta-radius-32) border p-4 shadow-(--sorta-shadow-dialog) sm:p-6",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("shrink-0 text-2xl font-black sm:text-3xl", isDarkMode ? "text-white" : "text-slate-950")}>
                Which do you like more?
              </h2>

              <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2 md:mt-6 md:grid md:grid-cols-2 md:content-start md:justify-items-center md:gap-4 md:overflow-y-auto md:px-2 md:pt-2 md:pr-1">
                {pairwiseQuizState.pair.map((entryId) => quizCards.find((card) => card.entryId === entryId)).map((card, index) =>
                  card ? (
                    <button
                      key={`${card.entryId}-${index}`}
                      className={clsx(
                        "mx-auto w-full max-w-[303px] overflow-visible rounded-(--sorta-radius-28) border border-transparent text-left transition max-md:flex max-md:min-h-0 max-md:flex-1 sm:max-w-[332px] md:max-w-[363px] md:p-2",
                        isDarkMode
                          ? "text-white hover:border-white/60"
                          : "text-slate-950 hover:border-slate-300",
                      )}
                      onClick={() => resolvePairwiseChoice(index === 0 ? 1 : 0)}
                      type="button"
                    >
                      <CardTile
                        card={card}
                        collapseCards={activeBoardSettings.collapseCards}
                        isDarkMode={isDarkMode}
                        showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                        showArtwork={shouldShowArtworkOnCards}
                        showTierHighlights={activeBoardSettings.showTierHighlights}
                        frontFieldDefinitions={activeBoardFieldDefinitions}
                        rankBadge={null}
                        fillQuizRowOnMobile
                        allowOuterButtonClick
                        showDragCursor={false}
                      />
                    </button>
                  ) : null,
                )}
              </div>

              <button
                className={clsx(
                  "mt-2 shrink-0 self-center rounded-full border px-3 py-1 text-xs font-semibold transition",
                  isDarkMode ? "border-white/10 hover:border-white/40" : "border-slate-200 hover:border-slate-950",
                )}
                onClick={() => resolvePairwiseChoice(0.5)}
                type="button"
              >
                Too close to call
              </button>

              <div className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm sm:mt-6 sm:pt-6">
                <div className="min-w-[180px] flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className={clsx("text-xs font-semibold uppercase tracking-[0.16em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                      Progress
                    </span>
                    <span className={clsx("text-sm font-semibold", isDarkMode ? "text-slate-200" : "text-slate-700")}>
                      {pairwiseQuizState.history.length} duels · {quizProgress.settled} of {quizCards.length} cards settled
                      {quizProgress.duelsLeft > 0 && ` · about ${quizProgress.duelsLeft} duels left`}
                    </span>
                  </div>
                  <div className={clsx("mt-2 h-2 overflow-hidden rounded-full", isDarkMode ? "bg-white/10" : "bg-slate-200")}>
                    <div
                      className={clsx("h-full rounded-full transition-all", isDarkMode ? "bg-white" : "bg-slate-950")}
                      style={{
                        width: `${quizProgress.fraction * 100}%`,
                      }}
                    />
                  </div>
                </div>
                <div className="flex max-w-full flex-auto flex-nowrap items-center gap-2">
                  <button
                    className={clsx(
                      "grid size-11 shrink-0 place-items-center rounded-2xl border transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40 disabled:border-white/10 disabled:text-slate-500"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950 disabled:border-slate-200 disabled:text-slate-400",
                    )}
                    aria-label="Back"
                    disabled={pairwiseQuizState.history.length === 0}
                    onClick={undoPairwiseChoice}
                    type="button"
                  >
                    <ArrowLeft aria-hidden="true" className="size-5" />
                  </button>
                  <button
                    className={clsx(
                      "h-11 flex-1 whitespace-nowrap rounded-2xl border px-2 font-semibold transition max-[360px]:text-xs",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                    )}
                    onClick={() => reviewPairwiseQuiz(pairwiseQuizState)}
                    type="button"
                  >
                    Review &amp; Save
                  </button>
                  <button
                    className={clsx(
                      "grid size-11 shrink-0 place-items-center rounded-2xl border transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                    )}
                    aria-label="Cancel"
                    onClick={() => setPairwiseQuizState(null)}
                    type="button"
                  >
                    <X aria-hidden="true" className="size-5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {pairwiseQuizReview && pairwiseQuizState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={dismissPairwiseQuizReview}
          >
            <div
              className={clsx(
                "flex max-h-[88vh] w-full max-w-4xl flex-col rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    {pairwiseQuizState.mode === "card" ? "Review placement" : "Review results"}
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Tweak the order if you want, then save the ranking.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  aria-label="Close review"
                  onClick={dismissPairwiseQuizReview}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex-1 space-y-3 overflow-y-auto pr-1">
                {pairwiseQuizReview.rankedCards.map((card, index) => (
                  <div
                    key={card.entryId}
                    className={clsx(
                      "flex flex-col gap-3 rounded-3xl border p-4 sm:flex-row sm:items-center",
                      isDarkMode ? "border-white/10 bg-slate-950/50" : "border-slate-200 bg-slate-50/70",
                    )}
                  >
                    <div className={clsx("w-10 shrink-0 text-center text-lg font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                      #{index + 1}
                    </div>
                    <MaintenancePreviewCard
                      card={card}
                      collapseCards={activeBoardSettings.collapseCards}
                      frontFieldDefinitions={activeBoardFieldDefinitions}
                      isDarkMode={isDarkMode}
                      showArtwork={shouldShowArtworkOnCards}
                      showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                      showTierHighlights={activeBoardSettings.showTierHighlights}
                      className="sm:w-[220px]"
                    />
                    <div className="min-w-0 flex-1">
                      <h3 className={clsx("truncate text-lg font-bold", isDarkMode ? "text-white" : "text-slate-950")}>
                        {card.title}
                      </h3>
                      <p className="text-sm">
                        Elo {Math.round((pairwiseQuizState.ratings[card.entryId] ?? DEFAULT_QUIZ_RATING).rating)}
                        {" · "}{pairwiseQuizState.ratings[card.entryId]?.matches ?? 0}{" "}
                        {pairwiseQuizState.ratings[card.entryId]?.matches === 1 ? "match" : "matches"}
                      </p>
                      {card.series ? (
                        <p className={clsx("truncate text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                          {card.series}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2 sm:flex-col">
                      <button
                        className={clsx(
                          "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                          isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                        )}
                        disabled={index === 0}
                        onClick={() => movePairwiseReviewCard(index, -1)}
                        type="button"
                      >
                        Move Up
                      </button>
                      <button
                        className={clsx(
                          "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                          isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                        )}
                        disabled={index === pairwiseQuizReview.rankedCards.length - 1}
                        onClick={() => movePairwiseReviewCard(index, 1)}
                        type="button"
                      >
                        Move Down
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={savePairwiseQuizReview}
                  type="button"
                >
                  <Save className="h-4 w-4" />
                  Save Ranking
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode ? "border-white/10 hover:border-white/40" : "border-slate-200 hover:border-slate-950",
                  )}
                  disabled={isSavingPairwiseQuiz}
                  onClick={() => void savePairwiseQuizForLater()}
                  type="button"
                >
                  {isSavingPairwiseQuiz ? "Saving..." : "Save & Continue Later"}
                </button>
                <button
                  className={clsx(
                    "px-2 py-2 text-sm font-semibold underline-offset-4 hover:underline",
                    isDarkMode ? "text-slate-300" : "text-slate-600",
                  )}
                  onClick={keepDueling}
                  type="button"
                >
                  Keep dueling
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <WelcomeDialog
          isDarkMode={isDarkMode}
          isLoginDisabled={isAuthLoading}
          isOpen={isWelcomeModalOpen}
          onGetStarted={dismissWelcomeToNewBoard}
          onLogin={() => {
            void handleOAuthLogin("google");
          }}
        />

        {isSaveLoginModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setIsSaveLoginModalOpen(false)}
          >
            <div
              className={clsx(
                "w-full max-w-[520px] rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Sync with Google Drive
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Sign in with Google to sync your locally saved boards across devices.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode ? "bg-white/10 text-slate-200 hover:bg-white/15" : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setIsSaveLoginModalOpen(false)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200 disabled:bg-white/60" : "bg-slate-950 text-white hover:bg-slate-800 disabled:bg-slate-400",
                  )}
                  disabled={isAuthLoading}
                  onClick={() => {
                    setIsSaveLoginModalOpen(false);
                    void handleOAuthLogin("google");
                  }}
                  type="button"
                >
                  <LogIn className="h-4 w-4" />
                  Sign in with Google
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40" : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setIsSaveLoginModalOpen(false)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <BoardSetupDialog
          isDarkMode={isDarkMode}
          isOpen={isCreateBoardModalOpen}
          newBoardTitle={newBoardTitle}
          boardLayout="board"
          fieldDefinitions={normalizeFieldDefinitions(newBoardSettings.fieldDefinitions, newBoardTitle || "New Board", newBoardSettings)}
          defaultDateFieldFormat={DEFAULT_DATE_FIELD_FORMAT}
          showLoginHint={drive.enabled && !drive.signedIn}
          isLoginDisabled={isAuthLoading}
          onClose={() => {
            setIsCreateBoardModalOpen(false);
            setNewBoardTitle("");
            setNewBoardSettings(getDefaultBoardSettings("New Board", "board"));
          }}
          onLogin={() => {
            void handleOAuthLogin("google");
          }}
          onTitleChange={(nextTitle) => {
            const nextDefaults = getDefaultBoardSettings(nextTitle || "New Board", newBoardSettings.boardLayout ?? "board");
            const previousDefaultLabel = deriveDefaultCardLabel(newBoardTitle || "New Board");
            setNewBoardTitle(nextTitle);
            setNewBoardSettings((current) => ({
              ...current,
              cardLabel:
                !current.cardLabel?.trim() || current.cardLabel === previousDefaultLabel
                  ? nextDefaults.cardLabel
                  : current.cardLabel,
              fieldDefinitions: normalizeFieldDefinitions(
                current.fieldDefinitions,
                nextTitle || "New Board",
                nextDefaults,
              ).map((field) =>
                field.builtInKey === "series"
                  ? {
                      ...field,
                      label:
                        getDefaultFieldDefinitions(nextTitle || "New Board").find(
                          (defaultField) => defaultField.builtInKey === "series",
                        )?.label ?? field.label,
                    }
                  : field,
              ),
            }));
          }}
          onBoardLayoutChange={() => {}}
          onToggleVisibility={(fieldId) =>
            setNewBoardSettings((current) => ({
              ...current,
              fieldDefinitions: normalizeFieldDefinitions(current.fieldDefinitions, newBoardTitle || "New Board", current).map((field) =>
                field.id === fieldId ? { ...field, visible: !field.visible } : field,
              ),
            }))
          }
          onUpdateField={(fieldId, patch) =>
            setNewBoardSettings((current) => ({
              ...current,
              fieldDefinitions: normalizeFieldDefinitions(current.fieldDefinitions, newBoardTitle || "New Board", current).map((field) =>
                field.id === fieldId ? { ...field, ...patch } : field,
              ),
            }))
          }
          onRemoveField={(fieldId) =>
            setNewBoardSettings((current) => ({
              ...current,
              fieldDefinitions: normalizeFieldDefinitions(current.fieldDefinitions, newBoardTitle || "New Board", current).filter(
                (field) => field.id !== fieldId,
              ),
            }))
          }
          onAddField={(type) =>
            setNewBoardSettings((current) => ({
              ...current,
              fieldDefinitions: [
                ...normalizeFieldDefinitions(current.fieldDefinitions, newBoardTitle || "New Board", current),
                {
                  id: makeFieldId(),
                  label:
                    type === "short_text"
                      ? "New Field"
                      : type === "long_text"
                        ? "New Notes"
                        : type === "date"
                          ? "New Date"
                          : "New Dropdown",
                  type,
                  visible: true,
                  showLabelOnCardFront: true,
                  options: type === "select" ? ["Option 1", "Option 2"] : undefined,
                  dateFormat: type === "date" ? DEFAULT_DATE_FIELD_FORMAT : undefined,
                },
              ],
            }))
          }
          onCreateBoard={createBoardFromModal}
        />

        {isBoardIconModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setIsBoardIconModalOpen(false)}
          >
            <div
              className={clsx(
                "w-full max-w-3xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Board icon
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Pick one of the built-in icons or upload a custom image for this board.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setIsBoardIconModalOpen(false)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 grid gap-3 sm:grid-cols-3">
                {BOARD_ICON_OPTIONS.map((iconKey) => {
                  const enabled = (activeBoard.settings?.boardIconKey || boardIconKeysById.get(activeBoardId) || "game") === iconKey && !activeBoard.settings?.boardIconUrl;
                  return (
                    <button
                      key={iconKey}
                      className={clsx(
                        "flex items-center gap-3 rounded-2xl border px-4 py-3 text-left transition",
                        enabled
                          ? isDarkMode
                            ? "border-white/40 bg-white/10"
                            : "border-slate-950 bg-slate-100"
                          : isDarkMode
                            ? "border-white/10 hover:border-white/30 hover:bg-white/5"
                            : "border-slate-200 hover:border-slate-950 hover:bg-slate-50",
                      )}
                      onClick={() => updateBoardIconSettings({ boardIconKey: iconKey, boardIconUrl: "" })}
                      type="button"
                    >
                      {renderBoardKindIcon(iconKey, "h-5 w-5")}
                      <span className="capitalize">{iconKey}</span>
                    </button>
                  );
                })}
              </div>

              <input
                ref={boardIconUploadInputRef}
                accept="image/*"
                className="hidden"
                onChange={handleBoardIconUpload}
                type="file"
              />

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() => boardIconUploadInputRef.current?.click()}
                  type="button"
                >
                  <Upload className="h-4 w-4" />
                  Upload Custom Icon
                </button>
                {(activeBoard.settings?.boardIconUrl || activeBoard.settings?.boardIconKey) ? (
                  <button
                    className={clsx(
                      "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                    )}
                    onClick={() => updateBoardIconSettings({ boardIconKey: "", boardIconUrl: "" })}
                    type="button"
                  >
                    Reset to Auto
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {isDuplicateCleanupModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => {
              setIsDuplicateCleanupModalOpen(false);
              setDuplicateCleanupSuggestions([]);
            }}
          >
            <div
              className={clsx(
                "w-full max-w-3xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Clean up duplicates
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    These are same-title cards found in the current scope. The suggested removal is the entry with less content.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    setIsDuplicateCleanupModalOpen(false);
                    setDuplicateCleanupSuggestions([]);
                  }}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 max-h-[50vh] space-y-3 overflow-y-auto pr-1">
                {duplicateCleanupSuggestions.length === 0 ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    No duplicate titles were found within the current board.
                  </div>
                ) : (
                  duplicateCleanupSuggestions.map((suggestion) => (
                    <div
                      key={suggestion.id}
                      className={clsx(
                        "rounded-3xl border p-4",
                        isDarkMode ? "border-white/10 bg-slate-950/50" : "border-slate-200 bg-slate-50/70",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold">{suggestion.columnTitle}</p>
                          <p className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                            Keep <strong>{suggestion.keepCard.title}</strong>
                            {suggestion.keepColumnTitle ? ` in ${suggestion.keepColumnTitle}` : ""}, remove <strong>{suggestion.removeCard.title}</strong> in {suggestion.columnTitle}.
                          </p>
                        </div>
                        <button
                          className={clsx(
                            "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                            isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={() => removeDuplicateCleanupSuggestion(suggestion.id)}
                          type="button"
                        >
                          Keep both
                        </button>
                      </div>
                      <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <div className={clsx("rounded-2xl border p-3", isDarkMode ? "border-emerald-400/20 bg-emerald-400/10" : "border-emerald-200 bg-emerald-50")}>
                          <p className="mb-3 text-sm font-semibold">Keep</p>
                          <div className="space-y-3">
                            <MaintenancePreviewCard
                              card={suggestion.keepCard}
                              collapseCards={activeBoardSettings.collapseCards}
                              frontFieldDefinitions={activeBoardFieldDefinitions}
                              isDarkMode={isDarkMode}
                              showArtwork={shouldShowArtworkOnCards}
                              showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                              showTierHighlights={activeBoardSettings.showTierHighlights}
                              className="sm:w-full"
                            />
                            <div className={clsx("rounded-2xl border p-3 text-sm", isDarkMode ? "border-white/10 bg-slate-950/40 text-slate-200" : "border-white/80 bg-white/80 text-slate-700")}>
                              <p>{suggestion.keepCard.title}</p>
                              <p className="mt-2 opacity-70">{`Series: ${suggestion.keepCard.series || "None"}`}</p>
                              <p className="opacity-70">{`Image: ${suggestion.keepCard.imageUrl ? "Yes" : "No"}`}</p>
                              <p className="opacity-70">{`Notes: ${suggestion.keepCard.notes ? "Yes" : "No"}`}</p>
                            </div>
                          </div>
                        </div>
                        <div className={clsx("rounded-2xl border p-3", isDarkMode ? "border-rose-400/20 bg-rose-400/10" : "border-rose-200 bg-rose-50")}>
                          <p className="mb-3 text-sm font-semibold">Remove</p>
                          <div className="space-y-3">
                            <MaintenancePreviewCard
                              card={suggestion.removeCard}
                              collapseCards={activeBoardSettings.collapseCards}
                              frontFieldDefinitions={activeBoardFieldDefinitions}
                              isDarkMode={isDarkMode}
                              showArtwork={shouldShowArtworkOnCards}
                              showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                              showTierHighlights={activeBoardSettings.showTierHighlights}
                              className="sm:w-full"
                            />
                            <div className={clsx("rounded-2xl border p-3 text-sm", isDarkMode ? "border-white/10 bg-slate-950/40 text-slate-200" : "border-white/80 bg-white/80 text-slate-700")}>
                              <p>{suggestion.removeCard.title}</p>
                              <p className="mt-2 opacity-70">{`Series: ${suggestion.removeCard.series || "None"}`}</p>
                              <p className="opacity-70">{`Image: ${suggestion.removeCard.imageUrl ? "Yes" : "No"}`}</p>
                              <p className="opacity-70">{`Notes: ${suggestion.removeCard.notes ? "Yes" : "No"}`}</p>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={applyDuplicateCleanupSuggestions}
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Apply Cleanup
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => {
                    setIsDuplicateCleanupModalOpen(false);
                    setDuplicateCleanupSuggestions([]);
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {isTitleTidyModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => {
              setIsTitleTidyModalOpen(false);
              setTitleTidySuggestions([]);
            }}
          >
            <div
              className={clsx(
                "w-full max-w-4xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Tidy titles
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Review the proposed title cleanup list, edit anything you want, and then apply the approved changes.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    setIsTitleTidyModalOpen(false);
                    setTitleTidySuggestions([]);
                  }}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                {titleTidySuggestions.length === 0 ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    No title cleanup suggestions were found for the current board.
                  </div>
                ) : (
                  titleTidySuggestions.map((suggestion) => {
                    const sourceCard =
                      Object.values(cardsByColumn)
                        .flat()
                        .find((card) => card.entryId === suggestion.entryId) ?? null;
                    const previewCard = buildMaintenancePreviewCard(
                      sourceCard ?? {
                        entryId: suggestion.entryId,
                        itemId: suggestion.itemId,
                        title: suggestion.originalTitle,
                      },
                      {
                        title: suggestion.proposedTitle,
                      },
                    );

                    return (
                      <div
                        key={suggestion.id}
                        className={clsx(
                          "rounded-3xl border p-4",
                          isDarkMode ? "border-white/10 bg-slate-950/50" : "border-slate-200 bg-slate-50/70",
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold">{suggestion.columnTitle}</p>
                            <p className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                              {suggestion.originalTitle}
                            </p>
                          </div>
                          <button
                            className={clsx(
                              "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                              isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                            )}
                            onClick={() => removeTitleTidySuggestion(suggestion.id)}
                            type="button"
                          >
                            Skip
                          </button>
                        </div>
                        <div className="mt-4 flex flex-col gap-4 sm:flex-row">
                          <MaintenancePreviewCard
                            card={previewCard}
                            collapseCards={activeBoardSettings.collapseCards}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            isDarkMode={isDarkMode}
                            showArtwork={shouldShowArtworkOnCards}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                              <div
                                className={clsx(
                                  "rounded-2xl border px-4 py-3 text-sm",
                                  isDarkMode ? "border-white/10 bg-slate-900/70" : "border-slate-200 bg-white",
                                )}
                              >
                                {suggestion.originalTitle}
                              </div>
                              <div className="text-center text-sm font-semibold opacity-60">to</div>
                              <input
                                className={clsx(
                                  "rounded-2xl border px-4 py-3 text-sm outline-none transition",
                                  isDarkMode
                                    ? "border-white/10 bg-slate-950 text-white placeholder:text-slate-500 focus:border-white/40"
                                    : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
                                )}
                                value={suggestion.proposedTitle}
                                onChange={(event) => updateTitleTidySuggestion(suggestion.id, event.target.value)}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={applyTitleTidySuggestions}
                  type="button"
                >
                  <Sparkles className="h-4 w-4" />
                  Apply Changes
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => {
                    setIsTitleTidyModalOpen(false);
                    setTitleTidySuggestions([]);
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {isSeriesScrapeModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => {
              setIsSeriesScrapeModalOpen(false);
              setSeriesScrapeSuggestions([]);
              setSeriesScrapeScopeColumnId(undefined);
            }}
          >
            <div
              className={clsx(
                "w-full max-w-4xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Series Scraper
                  </h2>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    setIsSeriesScrapeModalOpen(false);
                    setSeriesScrapeSuggestions([]);
                    setIsSeriesScrapeLoading(false);
                    setSeriesScrapeScopeColumnId(undefined);
                  }}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                {isSeriesScrapeLoading ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    Looking up likely series...
                  </div>
                ) : seriesScrapeSuggestions.length === 0 ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    <p>No confident series suggestions were found for this view.</p>
                    <button
                      className={clsx(
                        "mt-4 inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                        isDarkMode
                          ? "bg-white text-slate-950 hover:bg-slate-200"
                          : "bg-slate-950 text-white hover:bg-slate-800",
                      )}
                      onClick={() => {
                        setSeriesScrapeSuggestions(buildSeriesScrapeFallbackSuggestions(seriesScrapeScopeColumnId));
                      }}
                      type="button"
                    >
                      <Edit3 className="h-4 w-4" />
                      Review Cards Manually
                    </button>
                  </div>
                ) : (
                  seriesScrapeSuggestions.map((suggestion) => {
                    const sourceCard =
                      Object.values(cardsByColumn)
                        .flat()
                        .find((card) => card.entryId === suggestion.entryId) ?? null;
                    const previewCard = buildMaintenancePreviewCard(
                      sourceCard ?? {
                        entryId: suggestion.entryId,
                        itemId: suggestion.itemId,
                        title: suggestion.title,
                        imageUrl: suggestion.imageUrl,
                      },
                      {
                        series: suggestion.proposedSeries,
                      },
                    );

                    return (
                      <div
                        key={suggestion.id}
                        className={clsx(
                          "rounded-3xl border p-4",
                          isDarkMode ? "border-white/10 bg-slate-950/50" : "border-slate-200 bg-slate-50/70",
                        )}
                      >
                        <div className="flex flex-col gap-4 sm:flex-row">
                          <MaintenancePreviewCard
                            card={previewCard}
                            collapseCards={activeBoardSettings.collapseCards}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            isDarkMode={isDarkMode}
                            showArtwork={shouldShowArtworkOnCards}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                          />
                          <div className="min-w-0 flex-1 space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold">{suggestion.columnTitle}</p>
                              </div>
                              <button
                                className={clsx(
                                  "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                                  isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                                )}
                                onClick={() => removeSeriesScrapeSuggestion(suggestion.id)}
                                type="button"
                              >
                                Skip
                              </button>
                            </div>
                            <SeriesInput
                              allSeries={allSeries}
                              isDarkMode={isDarkMode}
                              label="Series"
                              name={`series-scrape-${suggestion.id}`}
                              onChange={(value) => updateSeriesScrapeSuggestion(suggestion.id, value)}
                              placeholder={boardVocabulary.seriesExamples}
                              value={suggestion.proposedSeries}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={applySeriesScrapeSuggestions}
                  type="button"
                >
                  <WandSparkles className="h-4 w-4" />
                  Apply Changes
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => {
                    setIsSeriesScrapeModalOpen(false);
                    setSeriesScrapeSuggestions([]);
                    setIsSeriesScrapeLoading(false);
                    setSeriesScrapeScopeColumnId(undefined);
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {isThumbnailScrapeModalOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => {
              setIsThumbnailScrapeModalOpen(false);
              setThumbnailScrapeSuggestions([]);
              setThumbnailScrapeScopeColumnId(undefined);
            }}
          >
            <div
              className={clsx(
                "w-full max-w-4xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Thumbnail Scraper
                  </h2>
                  <p className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Artwork found online for cards that have none. Pick a candidate or paste your own link, then apply.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    setIsThumbnailScrapeModalOpen(false);
                    setThumbnailScrapeSuggestions([]);
                    setIsThumbnailScrapeLoading(false);
                    setThumbnailScrapeScopeColumnId(undefined);
                  }}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                {isThumbnailScrapeLoading ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    Looking up thumbnails...
                  </div>
                ) : thumbnailScrapeSuggestions.length === 0 ? (
                  <div
                    className={clsx(
                      "rounded-3xl border px-4 py-6 text-sm",
                      isDarkMode ? "border-white/10 bg-slate-950/50 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    <p>No thumbnails were found for cards missing artwork in this view.</p>
                    <button
                      className={clsx(
                        "mt-4 inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                        isDarkMode
                          ? "bg-white text-slate-950 hover:bg-slate-200"
                          : "bg-slate-950 text-white hover:bg-slate-800",
                      )}
                      onClick={() => {
                        setThumbnailScrapeSuggestions(buildThumbnailScrapeFallbackSuggestions(thumbnailScrapeScopeColumnId));
                      }}
                      type="button"
                    >
                      <Edit3 className="h-4 w-4" />
                      Review Cards Manually
                    </button>
                  </div>
                ) : (
                  thumbnailScrapeSuggestions.map((suggestion) => {
                    const sourceCard =
                      Object.values(cardsByColumn)
                        .flat()
                        .find((card) => card.entryId === suggestion.entryId) ?? null;
                    const previewCard = buildMaintenancePreviewCard(
                      sourceCard ?? {
                        entryId: suggestion.entryId,
                        itemId: suggestion.itemId,
                        title: suggestion.title,
                        imageUrl: "",
                      },
                      {
                        imageUrl: suggestion.proposedImageUrl,
                        imageStoragePath: undefined,
                        mobileBoardImageUrl: "",
                        mobileTierListImageUrl: "",
                      },
                    );

                    return (
                      <div
                        key={suggestion.id}
                        className={clsx(
                          "rounded-3xl border p-4",
                          isDarkMode ? "border-white/10 bg-slate-950/50" : "border-slate-200 bg-slate-50/70",
                        )}
                      >
                        <div className="flex flex-col gap-4 sm:flex-row">
                          <MaintenancePreviewCard
                            card={previewCard}
                            collapseCards={activeBoardSettings.collapseCards}
                            frontFieldDefinitions={activeBoardFieldDefinitions}
                            isDarkMode={isDarkMode}
                            showArtwork={shouldShowArtworkOnCards}
                            showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                            showTierHighlights={activeBoardSettings.showTierHighlights}
                          />
                          <div className="min-w-0 flex-1 space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold">{suggestion.columnTitle}</p>
                                <p className={clsx("truncate text-xs", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                  {suggestion.title}
                                </p>
                              </div>
                              <button
                                className={clsx(
                                  "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                                  isDarkMode ? "bg-white/10 text-white hover:bg-white/15" : "bg-white text-slate-700 hover:bg-slate-100",
                                )}
                                onClick={() => removeThumbnailScrapeSuggestion(suggestion.id)}
                                type="button"
                              >
                                Skip
                              </button>
                            </div>
                            {suggestion.candidates.length > 1 ? (
                              <div className="flex flex-wrap gap-2">
                                {suggestion.candidates.map((candidate) => (
                                  <button
                                    key={candidate.url}
                                    className={clsx(
                                      "overflow-hidden rounded-lg border-2 transition",
                                      suggestion.proposedImageUrl === candidate.url
                                        ? "border-amber-400"
                                        : isDarkMode
                                          ? "border-white/10 hover:border-white/40"
                                          : "border-slate-200 hover:border-slate-400",
                                    )}
                                    onClick={() => updateThumbnailScrapeSuggestion(suggestion.id, candidate.url)}
                                    title={`${candidate.source}: ${candidate.url}`}
                                    type="button"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img alt={candidate.source} className="h-12 w-20 object-cover" src={candidate.url} />
                                  </button>
                                ))}
                              </div>
                            ) : null}
                            <label className="block">
                              <span className={clsx("mb-1 block text-xs font-semibold", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                                Image URL{suggestion.candidates.length > 0 ? ` · ${suggestion.candidates.find((candidate) => candidate.url === suggestion.proposedImageUrl)?.source ?? "Custom"}` : ""}
                              </span>
                              <input
                                className={clsx(
                                  "w-full rounded-xl border px-3 py-2 text-sm outline-none transition",
                                  isDarkMode
                                    ? "border-white/10 bg-slate-950/60 text-slate-100 placeholder:text-slate-500 focus:border-white/40"
                                    : "border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-slate-400",
                                )}
                                name={`thumbnail-scrape-${suggestion.id}`}
                                onChange={(event) => updateThumbnailScrapeSuggestion(suggestion.id, event.target.value)}
                                placeholder="https://…"
                                type="url"
                                value={suggestion.proposedImageUrl}
                              />
                            </label>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={applyThumbnailScrapeSuggestions}
                  type="button"
                >
                  <ImagePlus className="h-4 w-4" />
                  Apply Changes
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => {
                    setIsThumbnailScrapeModalOpen(false);
                    setThumbnailScrapeSuggestions([]);
                    setIsThumbnailScrapeLoading(false);
                    setThumbnailScrapeScopeColumnId(undefined);
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {tierRowOptionsState && typeof document !== "undefined"
          ? createPortal(
              <div
                className={clsx(
                  "fixed z-[320] flex min-w-[180px] flex-col rounded-2xl border p-2 shadow-[0_24px_60px_rgba(19,27,68,0.24)]",
                  isDarkMode ? "border-white/10 bg-slate-950 text-slate-100" : "border-slate-200 bg-white text-slate-700",
                )}
                data-tier-row-options-root="true"
                style={{
                  top: tierRowOptionsState.anchorRect.bottom + 8,
                  left: Math.max(16, tierRowOptionsState.anchorRect.left - 72),
                }}
              >
                <button
                  className={clsx(
                    "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                    isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                  )}
                  onClick={() => {
                    const row = normalizedTierListView.rows.find((column) => column.id === tierRowOptionsState.rowId);
                    if (row) {
                      startEditingColumn(row);
                    }
                    setTierRowOptionsState(null);
                  }}
                  type="button"
                >
                  <Edit3 className="h-4 w-4" />
                  Rename Row
                </button>
                {activeBoardLayout === "tier-list" ? (
                  <div
                    className={clsx(
                      "mt-1 grid gap-2 rounded-xl px-2 py-2",
                      isDarkMode ? "bg-white/5" : "bg-slate-50",
                    )}
                  >
                    {renderTierListCustomizationControls(true)}
                  </div>
                ) : null}
                <button
                  className={clsx(
                    "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold transition",
                    isDarkMode ? "text-rose-300 hover:bg-white/10" : "text-rose-600 hover:bg-slate-100",
                  )}
                  onClick={() => requestDeleteTierRow(tierRowOptionsState.rowId)}
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Row
                </button>
              </div>,
              document.body,
            )
          : null}

        {pendingBoardDelete ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingBoardDelete(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Delete board?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    <strong>{pendingBoardDelete.title}</strong> and all of its columns, cards, and field values will be removed.
                    This won&apos;t affect your other boards.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingBoardDelete(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-rose-500 text-white hover:bg-rose-400"
                      : "bg-rose-600 text-white hover:bg-rose-500",
                  )}
                  onClick={confirmDeleteBoard}
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Board
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingBoardDelete(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingColumnDelete ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingColumnDelete(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                {activeBoardLayout === "tier-list" ? "Delete row?" : "Delete column?"}
              </h2>
              <p className={clsx("mt-3 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                {activeBoardLayout === "tier-list" ? (
                  <>
                    <strong>{pendingColumnDelete.title}</strong> will be removed, and its cards will move back into <strong>Pool</strong>.
                  </>
                ) : (
                  <>
                    <strong>{pendingColumnDelete.title}</strong> and all cards inside it will be removed.
                  </>
                )}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-rose-500 text-white hover:bg-rose-400"
                      : "bg-rose-600 text-white hover:bg-rose-500",
                  )}
                  onClick={confirmDeleteColumn}
                  type="button"
                >
                  <Trash2 className="h-4 w-4" />
                  {activeBoardLayout === "tier-list" ? "Delete Row" : "Delete Column"}
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingColumnDelete(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {pendingSharedColumnInclude ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setPendingSharedColumnInclude(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Add to shared board?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    <strong>{pendingSharedColumnInclude.column.title}</strong> is ready to add. Should it also appear in the live shared board?
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode
                      ? "bg-white/10 text-slate-200 hover:bg-white/15"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setPendingSharedColumnInclude(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={() => {
                    finalizeAddColumn(
                      pendingSharedColumnInclude.column,
                      pendingSharedColumnInclude.insertIndex,
                      true,
                    );
                    setPendingSharedColumnInclude(null);
                  }}
                  type="button"
                >
                  <Share2 className="h-4 w-4" />
                  Include in Shared Board
                </button>
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-slate-800 text-white hover:bg-slate-700"
                      : "bg-slate-100 text-slate-900 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    finalizeAddColumn(
                      pendingSharedColumnInclude.column,
                      pendingSharedColumnInclude.insertIndex,
                      false,
                    );
                    setPendingSharedColumnInclude(null);
                  }}
                  type="button"
                >
                  Keep Private
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setPendingSharedColumnInclude(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {isResetTierListConfirmOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setIsResetTierListConfirmOpen(false)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                Reset Tier List?
              </h2>
              <p className={clsx("mt-3 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                This will move all Tier List cards back into <strong>Pool</strong>. Your Kanban rankings will stay unchanged.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={confirmResetTierListToPool}
                  type="button"
                >
                  <RotateCcw className="h-4 w-4" />
                  Reset Tier List
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setIsResetTierListConfirmOpen(false)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {moveAllCardsState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setMoveAllCardsState(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                Move all cards
              </h2>
              <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                Move all {moveAllCardsState.cardCount} cards from <strong>{moveAllCardsState.sourceColumnTitle}</strong> into another column.
              </p>
              <div className="mt-6 grid gap-2">
                <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>Target column</span>
                <select
                  className={clsx(
                    "rounded-2xl border px-4 py-3 outline-none transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-white focus:border-white/40"
                      : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                  )}
                  value={moveAllCardsState.targetColumnId}
                  onChange={(event) =>
                    setMoveAllCardsState((current) =>
                      current ? { ...current, targetColumnId: event.target.value } : current,
                    )
                  }
                >
                  {columns
                    .filter((column) => column.id !== moveAllCardsState.sourceColumnId)
                    .map((column) => (
                      <option key={column.id} value={column.id}>
                        {column.title}
                      </option>
                    ))}
                </select>
              </div>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={confirmMoveAllCards}
                  type="button"
                >
                  <MoveVertical className="h-4 w-4" />
                  Move All
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setMoveAllCardsState(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {tierListSeedPromptState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setTierListSeedPromptState(null)}
          >
            <div
              className={clsx(
                "flex max-h-[min(88vh,720px)] w-full max-w-2xl flex-col rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Set up Tier List?
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Your Tier List is empty, so Sorta can use your Kanban rankings as a starting point.
                    Choose how each ranked Kanban column should be handled.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode ? "bg-white/10 text-slate-200 hover:bg-white/15" : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setTierListSeedPromptState(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="mt-6 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                <div className={clsx("grid gap-3 rounded-2xl border p-3", isDarkMode ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-50")}>
                  <p className="text-sm font-black">Optional curation</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-2">
                      <span className={clsx("text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                        Series
                      </span>
                      <select
                        className={clsx(
                          "rounded-2xl border px-3 py-2.5 text-sm outline-none transition",
                          isDarkMode
                            ? "border-white/10 bg-slate-950 text-white focus:border-white/40"
                            : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                        )}
                        value={tierListSeedPromptState.seriesFilter}
                        onChange={(event) =>
                          setTierListSeedPromptState((current) =>
                            current ? { ...current, seriesFilter: event.target.value } : current,
                          )
                        }
                      >
                        <option value="">All series</option>
                        {allSeries.map((series) => (
                          <option key={series} value={series}>
                            {series}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="grid gap-2">
                      <span className={clsx("text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                        Rank tier
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {([
                          ["all", "All"],
                          ["top10", "Top 10"],
                          ["top20", "Top 20"],
                          ["top30", "Top 30"],
                        ] as const).map(([value, label]) => {
                          const enabled = tierListSeedPromptState.tierFilter === value;
                          return (
                            <button
                              key={value}
                              className={clsx(
                                "rounded-full border px-3 py-2 text-xs font-semibold transition",
                                enabled
                                  ? isDarkMode
                                    ? "border-white/35 bg-white text-slate-950"
                                    : "border-slate-950 bg-slate-950 text-white"
                                  : isDarkMode
                                    ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/30"
                                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-400",
                              )}
                              onClick={() =>
                                setTierListSeedPromptState((current) =>
                                  current ? { ...current, tierFilter: value } : current,
                                )
                              }
                              type="button"
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
                {tierListSeedPromptState.columns.map((column) => (
                  <div
                    key={column.id}
                    className={clsx(
                      "rounded-2xl border p-3",
                      isDarkMode ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-50",
                    )}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-black">{column.title}</p>
                        <p className={clsx("text-xs", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                          {column.cardCount} card{column.cardCount === 1 ? "" : "s"}
                        </p>
                      </div>
                      <div className="grid shrink-0 grid-cols-3 gap-1">
                        {([
                          ["seed", "Seed"],
                          ["pool", "Pool"],
                          ["exclude", "Omit"],
                        ] as const).map(([mode, label]) => (
                          <button
                            key={mode}
                            className={clsx(
                              "rounded-xl px-3 py-2 text-xs font-semibold transition",
                              column.mode === mode
                                ? isDarkMode
                                  ? "bg-white text-slate-950"
                                  : "bg-slate-950 text-white"
                                : isDarkMode
                                  ? "bg-white/10 text-slate-200 hover:bg-white/15"
                                  : "bg-white text-slate-700 hover:bg-slate-100",
                            )}
                            onClick={() =>
                              setTierListSeedPromptState((current) =>
                                current
                                  ? {
                                      ...current,
                                      columns: current.columns.map((item) =>
                                        item.id === column.id ? { ...item, mode } : item,
                                      ),
                                    }
                                  : current,
                              )
                            }
                            type="button"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex flex-wrap gap-3 border-t border-slate-200/20 pt-4">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200" : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={confirmTierListSeedPrompt}
                  type="button"
                >
                  Enable Tier List
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40" : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setTierListSeedPromptState(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {tierListConversionState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setTierListConversionState(null)}
          >
            <div
              className={clsx(
                "flex max-h-[min(92vh,860px)] w-full max-w-lg flex-col overflow-hidden rounded-(--sorta-radius-32) border shadow-(--sorta-shadow-dialog) sm:max-w-2xl",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="border-b px-6 pt-6 pb-4">
                <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                  {tierListConversionState.mode === "to-tier-list" ? "Convert to Tier List" : "Convert to Kanban Board"}
                </h2>
                <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                  {tierListConversionState.mode === "to-tier-list"
                    ? "This creates a new tier-list copy of the current board and leaves your existing board untouched."
                    : "This creates a new kanban-board copy of the current tier list and leaves your existing tier list untouched."}
                </p>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                {tierListConversionState.mode === "to-tier-list" ? (
                  <div>
                    <p className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>
                      Copy cards from these columns
                    </p>
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {columns.filter((column) => !column.mirrorsEntireBoard).map((column) => {
                        const enabled = tierListConversionState.selectedColumnIds.includes(column.id);
                        return (
                          <button
                            key={column.id}
                            className={clsx(
                              "flex items-center justify-between rounded-2xl border px-4 py-3 text-left text-sm font-semibold transition",
                              enabled
                                ? isDarkMode
                                  ? "border-white/30 bg-white/10 text-white"
                                  : "border-amber-300 bg-amber-50 text-slate-950"
                                : isDarkMode
                                  ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/30"
                                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-400",
                            )}
                            onClick={() =>
                              setTierListConversionState((current) =>
                                current && current.mode === "to-tier-list"
                                  ? {
                                      ...current,
                                      selectedColumnIds: current.selectedColumnIds.includes(column.id)
                                        ? current.selectedColumnIds.filter((id) => id !== column.id)
                                        : [...current.selectedColumnIds, column.id],
                                    }
                                  : current,
                              )
                            }
                            type="button"
                          >
                            <span>{column.title}</span>
                            <ToggleSwitch
                              ariaLabel={`Toggle ${column.title}`}
                              enabled={enabled}
                              isDarkMode={isDarkMode}
                              onClick={() =>
                                setTierListConversionState((current) =>
                                  current && current.mode === "to-tier-list"
                                    ? {
                                        ...current,
                                        selectedColumnIds: current.selectedColumnIds.includes(column.id)
                                          ? current.selectedColumnIds.filter((id) => id !== column.id)
                                          : [...current.selectedColumnIds, column.id],
                                      }
                                    : current,
                                )
                              }
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="border-t px-6 py-4">
                <div className="flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  disabled={
                    tierListConversionState.mode === "to-tier-list" &&
                    tierListConversionState.selectedColumnIds.length === 0
                  }
                  onClick={() => {
                    if (tierListConversionState.mode === "to-tier-list") {
                      convertActiveBoardToTierList();
                    } else {
                      convertActiveBoardToKanbanBoard();
                    }
                  }}
                  type="button"
                >
                  <ListOrdered className="h-4 w-4" />
                  {tierListConversionState.mode === "to-tier-list" ? "Create Tier List Copy" : "Create Kanban Copy"}
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setTierListConversionState(null)}
                  type="button"
                >
                  Cancel
                </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {moveCardState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setMoveCardState(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-5 shadow-(--sorta-shadow-dialog) sm:max-w-3xl sm:p-7",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("break-words text-2xl font-black sm:text-3xl", isDarkMode ? "text-white" : "text-slate-950")}>
                Move {moveCardState.title}
              </h2>
              <div className="mt-6 grid gap-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] sm:gap-5">
                <label className="grid min-w-0 gap-2">
                  <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>
                    {activeBoardLayout === "tier-list" ? "Row" : "Column"}
                  </span>
                  <select
                    className={clsx(
                      "w-full min-w-0 rounded-2xl border px-4 py-3 outline-none transition",
                      isDarkMode
                        ? "border-white/10 bg-slate-950 text-white focus:border-white/40"
                        : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                    )}
                    value={moveCardState.targetColumnId}
                    onChange={(event) =>
                      setMoveCardState((current) =>
                        current ? { ...current, targetColumnId: event.target.value } : current,
                      )
                    }
                  >
                    {(activeBoardLayout === "tier-list" ? normalizedTierListView.rows : columns).map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
                {activeBoardLayout !== "tier-list" ? (
                  <label className="grid min-w-0 content-start gap-2">
                    <span className={clsx("text-sm font-medium", isDarkMode ? "text-slate-200" : "text-slate-700")}>Rank</span>
                    <div
                      className={clsx(
                        "flex items-center gap-3 rounded-2xl border px-4 py-3 transition",
                        isDarkMode
                          ? "border-white/10 bg-slate-950 text-white focus-within:border-white/40"
                          : "border-slate-200 bg-white text-slate-950 focus-within:border-slate-950",
                      )}
                    >
                      <span className={clsx("text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-slate-500" : "text-slate-400")}>#</span>
                      <input
                        className={clsx(
                          "min-w-0 flex-1 bg-transparent outline-none",
                          isDarkMode ? "placeholder:text-slate-500" : "placeholder:text-slate-400",
                        )}
                        inputMode="numeric"
                        placeholder="1"
                        value={moveCardState.targetRank}
                        onChange={(event) =>
                          setMoveCardState((current) =>
                            current ? { ...current, targetRank: event.target.value.replace(/[^\d]/g, "") } : current,
                          )
                        }
                      />
                      <span className={clsx("text-sm font-semibold", isDarkMode ? "text-slate-300" : "text-slate-500")}>
                        / {moveCardPreview?.finalCount ?? 1}
                      </span>
                    </div>
                    <div
                      className={clsx(
                        "min-w-0 break-words rounded-2xl border px-4 py-3 text-sm leading-6",
                        isDarkMode ? "border-white/10 bg-slate-950/60 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600",
                      )}
                    >
                      {moveCardPreview ? (
                        moveCardPreview.beforeCard && moveCardPreview.afterCard ? (
                          <span>
                            This will land between <strong>{moveCardPreview.beforeCard.title}</strong> and{" "}
                            <strong>{moveCardPreview.afterCard.title}</strong>.
                          </span>
                        ) : moveCardPreview.afterCard ? (
                          <span>
                            This will move to the top, above <strong>{moveCardPreview.afterCard.title}</strong>.
                          </span>
                        ) : moveCardPreview.beforeCard ? (
                          <span>
                            This will move to the bottom, below <strong>{moveCardPreview.beforeCard.title}</strong>.
                          </span>
                        ) : (
                          <span>This will be the only card in this column.</span>
                        )
                      ) : null}
                    </div>
                  </label>
                ) : null}
              </div>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "bg-white text-slate-950 hover:bg-slate-200"
                      : "bg-slate-950 text-white hover:bg-slate-800",
                  )}
                  onClick={confirmMoveCard}
                  type="button"
                >
                  <MoveVertical className="h-4 w-4" />
                  Move Card
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setMoveCardState(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {tierRowAddState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setTierRowAddState(null)}
          >
            <div
              className={clsx(
                "w-full max-w-lg rounded-(--sorta-radius-32) border p-6 shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                Add to {tierRowAddState.rowTitle}
              </h2>
              <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                Create a new {boardVocabulary.singular.toLowerCase()} or pull one in from Pool.
              </p>
              <div className="mt-6 grid gap-3 sm:grid-cols-2">
                <button
                  className={clsx(
                    "flex min-h-[136px] flex-col items-start justify-between rounded-(--sorta-radius-28) border p-5 text-left transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 hover:border-white/35"
                      : "border-slate-200 bg-white hover:border-slate-950",
                  )}
                  onClick={() => {
                    const nextTarget = tierRowAddState;
                    setTierRowAddState(null);
                    openAddGameModal(nextTarget.rowId, nextTarget.insertIndex);
                  }}
                  type="button"
                >
                  <Plus className="h-6 w-6" />
                  <div>
                    <div className="text-base font-bold">Create</div>
                    <div className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                      Make a brand-new card directly in this row.
                    </div>
                  </div>
                </button>
                <button
                  className={clsx(
                    "flex min-h-[136px] flex-col items-start justify-between rounded-(--sorta-radius-28) border p-5 text-left transition",
                    tierListPoolCards.length === 0
                      ? "cursor-not-allowed opacity-45"
                      : isDarkMode
                        ? "border-white/10 bg-slate-950 hover:border-white/35"
                        : "border-slate-200 bg-white hover:border-slate-950",
                  )}
                  disabled={tierListPoolCards.length === 0}
                  onClick={() => {
                    setTierRowInsertState(tierRowAddState);
                    setTierRowAddState(null);
                  }}
                  type="button"
                >
                  <MoveVertical className="h-6 w-6" />
                  <div>
                    <div className="text-base font-bold">Insert from Pool</div>
                    <div className={clsx("mt-1 text-sm", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                      {tierListPoolCards.length === 0
                        ? "Pool is empty right now."
                        : `Choose from ${tierListPoolCards.length} card${tierListPoolCards.length === 1 ? "" : "s"} already in Pool.`}
                    </div>
                  </div>
                </button>
              </div>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                  )}
                  onClick={() => setTierRowAddState(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {tierRowInsertState ? (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            onClick={() => setTierRowInsertState(null)}
          >
            <div
              className={clsx(
                "flex max-h-[min(92vh,860px)] w-full max-w-2xl flex-col overflow-hidden rounded-(--sorta-radius-32) border shadow-(--sorta-shadow-dialog)",
                isDarkMode
                  ? "border-white/10 bg-slate-900 text-slate-100"
                  : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4 px-6 pt-6">
                <div>
                  <h2 className={clsx("text-3xl font-black", isDarkMode ? "text-white" : "text-slate-950")}>
                    Insert from Pool
                  </h2>
                  <p className={clsx("mt-2 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                    Choose a card to move into <strong>{tierRowInsertState.rowTitle}</strong>.
                  </p>
                </div>
                <button
                  className={clsx(
                    "rounded-full p-2 transition",
                    isDarkMode ? "bg-white/10 text-slate-200 hover:bg-white/15" : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => setTierRowInsertState(null)}
                  type="button"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div
                className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 pb-6 pt-4"
                style={{ touchAction: "pan-y", overscrollBehaviorX: "none" }}
              >
                <div className="grid gap-3">
                  {tierListPoolCards.map((card) => (
                    <button
                      key={card.entryId}
                      className={clsx(
                        "flex min-w-0 items-center gap-3 overflow-hidden rounded-(--sorta-radius-24) border p-3 text-left transition sm:gap-4",
                        isDarkMode
                          ? "border-white/10 bg-slate-950 hover:border-white/35"
                          : "border-slate-200 bg-white hover:border-slate-950",
                      )}
                      onClick={() => insertCardFromPoolIntoTierRow(card.entryId)}
                      type="button"
                    >
                      <div
                        className={clsx(
                          "shrink-0 overflow-hidden rounded-[18px] bg-slate-900",
                          isMobileViewport
                            ? "w-[92px]"
                            : tierListCardAspectRatio === "landscape"
                              ? "w-[220px]"
                              : tierListCardAspectRatio === "portrait"
                                ? "w-[92px]"
                                : "w-[120px]",
                        )}
                      >
                        <CardTile
                          card={card}
                          collapseCards={false}
                          isDarkMode={isDarkMode}
                          showSeries={Boolean(seriesFieldDefinition?.showOnCardFront)}
                          showArtwork={shouldShowArtworkOnCards}
                          showTierHighlights={false}
                          frontFieldDefinitions={activeBoardFieldDefinitions}
                          rankBadge={null}
                          cardAspectRatio={isMobileViewport ? "portrait" : tierListCardAspectRatio}
                          forceSquare={!isMobileViewport && tierListCardAspectRatio === "square"}
                          mobileArtworkVariant={getTierListArtworkVariant(tierListCardAspectRatio, isMobileViewport)}
                          hideTextOverlay={false}
                          compactImageOnly={false}
                          showDragCursor={false}
                        />
                      </div>
                      <div className="min-w-0 max-w-full flex-1">
                        <div className="line-clamp-2 break-words text-base font-bold leading-5">{card.title}</div>
                        {card.series ? (
                          <div
                            className={clsx(
                              "mt-1 line-clamp-2 break-words text-sm leading-5",
                              isDarkMode ? "text-slate-300" : "text-slate-600",
                            )}
                          >
                            {card.series}
                          </div>
                        ) : null}
                      </div>
                    </button>
                  ))}
                  {tierListPoolCards.length === 0 ? (
                    <div className={clsx("rounded-(--sorta-radius-24) border px-4 py-5 text-sm", isDarkMode ? "border-white/10 bg-slate-950 text-slate-300" : "border-slate-200 bg-white text-slate-600")}>
                      Pool is empty.
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        <BoardHistoryDialog
          entries={boardChangeHistory}
          error={boardChangeHistoryError}
          isDarkMode={isDarkMode}
          isLoading={isBoardChangeHistoryLoading}
          isOpen={isBoardHistoryOpen}
          onClose={() => setIsBoardHistoryOpen(false)}
          onSignIn={drive.enabled && !drive.signedIn ? signInWithGoogle : undefined}
          onRestore={(change) => setPendingBoardHistoryAction({ mode: "restore", change })}
          onUndo={(change) => setPendingBoardHistoryAction({ mode: "undo", change })}
        />

        {pendingBoardHistoryAction ? (
          <div
            className="fixed inset-0 z-[430] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
            onClick={() => setPendingBoardHistoryAction(null)}
          >
            <div
              className={clsx(
                "w-full max-w-xl rounded-(--sorta-radius-32) border p-6 shadow-[0_30px_80px_rgba(15,23,42,0.35)]",
                isDarkMode ? "border-white/10 bg-slate-900 text-slate-100" : "border-white/70 bg-white text-slate-950",
              )}
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className="text-2xl font-black">
                {pendingBoardHistoryAction.mode === "undo" ? "Undo this saved change?" : "Restore this earlier version?"}
              </h2>
              <p className={clsx("mt-3 text-sm leading-6", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                {pendingBoardHistoryAction.mode === "undo"
                  ? "Sorta will reverse this change while preserving newer unrelated edits when possible. Any conflicts will be left untouched."
                  : "Sorta will replace this board with the checkpoint from immediately before the selected change. Your current version will be saved as a new history entry first."}
              </p>
              <div className="mt-4 rounded-2xl bg-slate-500/10 p-4 text-sm font-semibold">
                {pendingBoardHistoryAction.change.summaries[0]?.label ?? "Board update"}
              </div>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  className={clsx(
                    "inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold",
                    isDarkMode ? "bg-white text-slate-950" : "bg-slate-950 text-white",
                  )}
                  onClick={confirmBoardHistoryAction}
                  type="button"
                >
                  <RotateCcw className="h-4 w-4" />
                  {pendingBoardHistoryAction.mode === "undo" ? "Undo Change" : "Restore Board"}
                </button>
                <button
                  className={clsx(
                    "rounded-2xl border px-4 py-3 text-sm font-semibold",
                    isDarkMode ? "border-white/10" : "border-slate-200",
                  )}
                  onClick={() => setPendingBoardHistoryAction(null)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
  return <DriveArtworkContext.Provider value={drive.signedIn}>{content}</DriveArtworkContext.Provider>;
}

function AddColumnButton({
  isDarkMode,
  inline = false,
  isMobileViewport = false,
  mobileArmed = false,
  onArm,
  onClick,
}: {
  isDarkMode: boolean;
  inline?: boolean;
  isMobileViewport?: boolean;
  mobileArmed?: boolean;
  onArm?: () => void;
  onClick: () => void;
}) {
  return (
    <div
      data-mobile-inline-add-root="true"
      className={clsx(
        inline
          ? "group relative z-[20] flex min-h-[min(82dvh,940px)] w-8 shrink-0 snap-start items-center justify-center overflow-visible transition sm:min-h-[720px] sm:w-4 sm:snap-align-none"
          : "group relative z-[20] flex min-h-[min(82dvh,940px)] w-[92px] shrink-0 snap-start items-center justify-center rounded-(--sorta-radius-28) border border-dashed transition sm:min-h-[720px] sm:snap-align-none",
        isDarkMode
          ? inline
            ? "text-white"
            : "border-white/15 bg-white/5 text-white hover:border-white/35 hover:bg-white/10"
          : inline
            ? "text-slate-700"
            : "border-slate-300/70 bg-white/50 text-slate-700 hover:border-slate-950 hover:bg-white",
      )}
      onClick={() => {
        if (inline && isMobileViewport && !mobileArmed) {
          onArm?.();
        }
      }}
    >
      {inline ? (
        <span
          className={clsx(
            "relative flex h-full w-full transition",
            isMobileViewport
              ? mobileArmed
                ? "opacity-100"
                : "opacity-100"
              : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-visible:opacity-100",
          )}
        >
          <span
            className={clsx(
              "absolute inset-y-0 left-1/2 w-px -translate-x-1/2",
              isDarkMode ? "bg-white/12 group-hover:bg-white/30" : "bg-slate-300/35 group-hover:bg-slate-500/55",
            )}
          />
          <span
            className={clsx(
              "absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border shadow-[0_12px_28px_rgba(15,23,42,0.22)] ring-4 transition",
              isMobileViewport && !mobileArmed && "scale-75 opacity-0",
              isDarkMode
                ? "border-white/20 bg-slate-900 text-white ring-slate-950/80 group-hover:border-white/40 group-hover:bg-slate-800"
                : "border-white bg-white text-slate-950 ring-white/70 group-hover:border-slate-300",
            )}
          >
            <button
              className={clsx(
                "group/edit absolute inset-0 flex items-center justify-center rounded-full",
                isMobileViewport && !mobileArmed && "pointer-events-none",
              )}
              onClick={(event) => {
                event.stopPropagation();
                onClick();
              }}
              type="button"
              aria-label="Add column"
            >
              <Plus className="h-5 w-5" />
              <HoverTooltip
                isDarkMode={isDarkMode}
                label="Add Column"
                scope="edit"
              />
            </button>
          </span>
        </span>
      ) : (
        <span
          className={clsx(
            "flex h-12 w-12 items-center justify-center rounded-full shadow-lg",
            isDarkMode ? "bg-slate-950 text-white" : "bg-white text-slate-950",
          )}
        >
          <button
            className="group/edit flex h-full w-full items-center justify-center rounded-full"
            onClick={onClick}
            type="button"
            aria-label="Add column"
          >
            <Plus className="h-6 w-6" />
            <HoverTooltip isDarkMode={isDarkMode} label="Add Column" scope="edit" />
          </button>
        </span>
      )}
    </div>
  );
}

function SeriesFilterButton({
  allSeries,
  currentSeriesFilter,
  isDarkMode,
  isOpen,
  onSelect,
  onToggle,
  className,
  menuPlacement = "down",
}: {
  allSeries: string[];
  currentSeriesFilter: string;
  isDarkMode: boolean;
  isOpen: boolean;
  onSelect: (series: string) => void;
  onToggle: () => void;
  className?: string;
  menuPlacement?: "up" | "down";
}) {
  return (
    <div className={clsx("relative", className)} data-series-filter-root="true">
      <button
        className={clsx(
          "flex w-full items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-left outline-none transition",
          isDarkMode
            ? "border-white/10 bg-slate-950/60 text-white hover:border-white/40"
            : "border-slate-200 bg-white text-slate-950 hover:border-slate-950",
        )}
        onClick={onToggle}
        type="button"
      >
        <span className="truncate">
          {currentSeriesFilter ? getSeriesFilterDisplayLabel(currentSeriesFilter) : "All series"}
        </span>
        <span className="flex items-center gap-2">
          {currentSeriesFilter ? (
            <span
              className={clsx(
                "rounded-full p-1 transition",
                isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
              )}
              onClick={(event) => {
                event.stopPropagation();
                onSelect("");
              }}
              aria-label="Clear filter"
              role="button"
            >
              <X className="h-3.5 w-3.5" />
            </span>
          ) : null}
          <span className="text-xs opacity-70">{isOpen ? "▾" : "▸"}</span>
        </span>
      </button>
      {isOpen ? (
        <div
          className={clsx(
            "absolute left-0 right-0 z-[260] flex max-h-[min(50vh,320px)] flex-col overflow-y-auto rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
            menuPlacement === "up" ? "bottom-full mb-2" : "top-full mt-2",
            isDarkMode ? "border-white/10 bg-slate-900" : "border-slate-200 bg-white",
          )}
        >
          <button
            className={clsx(
              "rounded-xl px-3 py-2 text-left text-sm transition",
              currentSeriesFilter.length === 0
                ? isDarkMode
                  ? "bg-white/10 text-white"
                  : "bg-slate-100 text-slate-900"
                : isDarkMode
                  ? "text-white hover:bg-white/10"
                  : "text-slate-700 hover:bg-slate-100",
            )}
            onClick={() => onSelect("")}
            type="button"
          >
            All series
          </button>
          {allSeries.map((series) => (
            <button
              key={series}
              className={clsx(
                "rounded-xl px-3 py-2 text-left text-sm transition",
                currentSeriesFilter === series
                  ? isDarkMode
                    ? "bg-white/10 text-white"
                    : "bg-slate-100 text-slate-900"
                  : isDarkMode
                    ? "text-white hover:bg-white/10"
                    : "text-slate-700 hover:bg-slate-100",
              )}
              onClick={() => onSelect(series)}
              type="button"
            >
              <span className="flex items-center justify-between gap-3">
                <span className="truncate">{getSeriesFilterDisplayLabel(series)}</span>
                {currentSeriesFilter === series ? (
                  <span
                    className={clsx(
                      "rounded-full p-1 transition",
                      isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                    )}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect("");
                    }}
                    aria-label={`Clear ${series} filter`}
                    role="button"
                  >
                    <X className="h-3.5 w-3.5" />
                  </span>
                ) : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ViewportMenuPanel({
  align = "right",
  children,
  className,
  ...rootMarker
}: {
  align?: "left" | "right";
} & React.HTMLAttributes<HTMLDivElement>) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current?.parentElement;
    const panel = panelRef.current;
    if (!anchor || !panel) return;

    const viewport = window.visualViewport;
    const margin = 16;
    const gap = 8;
    const naturalHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;

    function positionPanel() {
      if (!anchor || !panel) return;
      const bounds = anchor.getBoundingClientRect();
      // The panel is position:fixed, so it lives in visual-viewport
      // coordinates — the same space getBoundingClientRect reports. Do NOT add
      // visualViewport.offsetTop/offsetLeft: on iOS standalone web apps those
      // offsets are non-zero in landscape/open-foldable mode, and adding them
      // pushed menus below the visible area (board switcher "dead tap" when
      // the Duo is open, fine when closed).
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const top = margin;
      const bottom = viewportHeight - margin;
      const left = margin;
      const right = viewportWidth - margin;

      // Clamp the anchor into the visible viewport instead of hiding the panel
      // forever when the reported bounds fall outside it (standalone web apps on
      // foldables can report a visual viewport that disagrees with layout
      // coordinates, which previously left menus permanently invisible).
      const anchorTop = Math.max(top, Math.min(bounds.top, bottom));
      const anchorBottom = Math.max(top, Math.min(bounds.bottom, bottom));
      const anchorLeft = Math.max(left, Math.min(bounds.left, right));
      const anchorRight = Math.max(left, Math.min(bounds.right, right));

      const below = Math.max(top, anchorBottom + gap);
      const above = Math.min(bottom, anchorTop - gap);
      const spaceBelow = bottom - below;
      const spaceAbove = above - top;
      const opensUp = spaceBelow < naturalHeight && spaceAbove > spaceBelow;

      panel.style.maxHeight = `min(calc(100dvh - ${2 * margin}px), ${Math.max(0, opensUp ? spaceAbove : spaceBelow)}px)`;
      panel.style.maxWidth = `${right - left}px`;
      const panelWidth = panel.offsetWidth;
      const alignedLeft = align === "left" ? anchorLeft : anchorRight - panelWidth;
      panel.style.left = `${Math.max(left, Math.min(alignedLeft, right - panelWidth))}px`;
      panel.style.top = `${opensUp ? above : below}px`;
      panel.style.transform = opensUp ? "translateY(-100%)" : "";
      panel.style.visibility = "visible";
    }

    positionPanel();
    const settleFrame = window.requestAnimationFrame(positionPanel);
    const settleTimer = window.setTimeout(positionPanel, 200);
    window.addEventListener("scroll", positionPanel, true);
    window.addEventListener("resize", positionPanel);
    viewport?.addEventListener("scroll", positionPanel);
    viewport?.addEventListener("resize", positionPanel);

    return () => {
      window.cancelAnimationFrame(settleFrame);
      window.clearTimeout(settleTimer);
      window.removeEventListener("scroll", positionPanel, true);
      window.removeEventListener("resize", positionPanel);
      viewport?.removeEventListener("scroll", positionPanel);
      viewport?.removeEventListener("resize", positionPanel);
    };
  }, [align]);

  return (
    <>
      <span ref={anchorRef} hidden />
      {createPortal(
        <div
          {...rootMarker}
          ref={panelRef}
          className={clsx("invisible fixed top-0 left-0 overflow-y-auto overscroll-contain", className)}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}

function BoardColumn({
  column,
  fullCards,
  addLabel,
  collapseCards,
  showSeriesOnCards,
  showArtworkOnCards,
  showTierHighlights,
  isDarkMode,
  isMobileViewport,
  frontFieldDefinitions,
  disableAddAffordances,
  suppressAddCardAffordances,
  isCardDragging,
  isDragGapSuppressed,
  activeDragEntryId,
  activeBoardInsertTarget,
  cards,
  activeTierFilter,
  upNextActive,
  upNextEntries,
  onToggleUpNext,
  columnSearchTerm,
  onColumnSearchTermChange,
  currentSeriesFilter,
  filtering,
  isEditingColumn,
  isFreshColumnEdit,
  editingColumnDraft,
  onColumnDraftChange,
  onEditColumn,
  onCancelColumnEdit,
  onSaveColumnEdit,
  onEditCard,
  onAddCard,
  onStartBoardCardDrag,
  suppressBoardCardClickUntil,
  onOpenPairwiseQuiz,
  onSortCards,
  isMenuOpen,
  isSortMenuOpen,
  isFilterMenuOpen,
  isMirrorMenuOpen,
  isColumnsMenuOpen,
  isMaintenanceMenuOpen,
  onToggleMenu,
  onToggleSortMenu,
  onToggleFilterMenu,
  onToggleMirrorMenu,
  onToggleColumnsMenu,
  onToggleMaintenanceMenu,
  onOpenDuplicateCleanup,
  onOpenMoveAll,
  onOpenTitleTidy,
  onOpenSeriesScrape,
  onOpenThumbnailScrape,
  onDeleteColumn,
  onToggleBoardMirrorColumn,
  onToggleDontRank,
  onToggleExcludeFromBoardMirrors,
  onLinkMirrorMatches,
  onSetTierFilter,
  onSetSeriesFilter,
  onDragScrollActivity,
  onColumnDragStart,
  onColumnDrop,
  onMoveColumnLeft,
  onMoveColumnRight,
  onAddColumnLeft,
  onAddColumnRight,
  draggingColumnId,
  revealedMobileAddCardTarget,
  onRevealMobileAddCardTarget,
}: {
  column: ColumnDefinition;
  fullCards: CardEntry[];
  addLabel: string;
  collapseCards: boolean;
  showSeriesOnCards: boolean;
  showArtworkOnCards: boolean;
  showTierHighlights: boolean;
  isDarkMode: boolean;
  isMobileViewport: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  disableAddAffordances: boolean;
  suppressAddCardAffordances: boolean;
  isCardDragging: boolean;
  isDragGapSuppressed: boolean;
  activeDragEntryId: string | null;
  activeBoardInsertTarget: { columnId: string; insertIndex: number } | null;
  cards: CardEntry[];
  activeTierFilter: TierFilter;
  upNextActive: boolean;
  upNextEntries: UpNextEntry[];
  onToggleUpNext: (columnId: string) => void;
  columnSearchTerm: string;
  onColumnSearchTermChange: (columnId: string, value: string) => void;
  currentSeriesFilter: string;
  filtering: boolean;
  isEditingColumn: boolean;
  isFreshColumnEdit: boolean;
  editingColumnDraft: ColumnEditorDraft | null;
  onColumnDraftChange: React.Dispatch<
    React.SetStateAction<ColumnEditorDraft | null>
  >;
  onEditColumn: () => void;
  onCancelColumnEdit: () => void;
  onSaveColumnEdit: () => void;
  onEditCard: (card: CardEntry) => void;
  onAddCard: (columnId: string, insertIndex: number) => void;
  onStartBoardCardDrag: (
    entryId: string,
    columnId: string,
    sourceIndex: number,
    event: React.PointerEvent<HTMLElement>,
  ) => void;
  suppressBoardCardClickUntil: number;
  onOpenPairwiseQuiz: () => void;
  onSortCards: (
    columnId: string,
    mode: Exclude<ColumnSortMode, "manual">,
  ) => void;
  isMenuOpen: boolean;
  isSortMenuOpen: boolean;
  isFilterMenuOpen: boolean;
  isMirrorMenuOpen: boolean;
  isColumnsMenuOpen: boolean;
  isMaintenanceMenuOpen: boolean;
  onToggleMenu: () => void;
  onToggleSortMenu: () => void;
  onToggleFilterMenu: () => void;
  onToggleMirrorMenu: () => void;
  onToggleColumnsMenu: () => void;
  onToggleMaintenanceMenu: () => void;
  onOpenDuplicateCleanup: () => void;
  onOpenMoveAll: () => void;
  onOpenTitleTidy: () => void;
  onOpenSeriesScrape: () => void;
  onOpenThumbnailScrape: () => void;
  onDeleteColumn: (columnId: string) => void;
  onToggleBoardMirrorColumn: (columnId: string) => void;
  onToggleDontRank: (columnId: string) => void;
  onToggleExcludeFromBoardMirrors: (columnId: string) => void;
  onLinkMirrorMatches: (columnId: string) => void;
  onSetTierFilter: (columnId: string, tierFilter: TierFilter) => void;
  onSetSeriesFilter: (series: string) => void;
  onDragScrollActivity: () => void;
  onColumnDragStart: React.Dispatch<React.SetStateAction<string | null>>;
  onColumnDrop: (sourceColumnId: string, targetColumnId: string) => void;
  onMoveColumnLeft: (columnId: string) => void;
  onMoveColumnRight: (columnId: string) => void;
  onAddColumnLeft: () => void;
  onAddColumnRight: () => void;
  draggingColumnId: string | null;
  revealedMobileAddCardTarget: MobileAddCardTarget | null;
  onRevealMobileAddCardTarget: React.Dispatch<React.SetStateAction<MobileAddCardTarget | null>>;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
  });
  const [showMirrorEnableConfirm, setShowMirrorEnableConfirm] = useState(false);
  const columnScrollRef = useRef<HTMLDivElement | null>(null);
  const columnTouchXRef = useRef<number | null>(null);
  const columnTouchYRef = useRef<number | null>(null);
  const [columnCanScroll, setColumnCanScroll] = useState(true);
  const isTierFiltering = activeTierFilter !== "all";
  const showUpNext = upNextActive;
  const columnSeries = Array.from(new Set(fullCards.map((card) => card.series.trim()).filter(Boolean))).sort(compareTitlesForDisplay);
  const tierFilteredCards = cards.filter((card) => {
    const originalRank = isRankedColumn(column)
      ? fullCards.findIndex((columnCard) => columnCard.entryId === card.entryId) + 1
      : null;
    return matchesTierFilter(originalRank, activeTierFilter);
  });
  const draggedCardIndex = isCardDragging
    ? tierFilteredCards.findIndex((card) => card.entryId === activeDragEntryId)
    : -1;
  const [isColumnSearchOpen, setIsColumnSearchOpen] = useState(false);
  const normalizedColumnSearch = columnSearchTerm.trim().toLowerCase();
  const isColumnSearching = normalizedColumnSearch.length > 0;
  const searchedCards = isColumnSearching
    ? tierFilteredCards.filter((card) =>
        `${card.title} ${card.series}`.toLowerCase().includes(normalizedColumnSearch),
      )
    : tierFilteredCards;
  const visibleCardCount = tierFilteredCards.length - (draggedCardIndex >= 0 ? 1 : 0);

  useEffect(() => {
    const node = columnScrollRef.current;
    if (!node) {
      return;
    }

    const updateScrollability = () => {
      setColumnCanScroll(node.scrollHeight > node.clientHeight + 2);
    };

    updateScrollability();
    const frameId = window.requestAnimationFrame(updateScrollability);
    const resizeObserver = new ResizeObserver(updateScrollability);
    resizeObserver.observe(node);
    Array.from(node.children).forEach((child) => {
      resizeObserver.observe(child);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
    };
  }, [tierFilteredCards.length, searchedCards.length, upNextEntries.length, showUpNext, isMobileViewport, filtering, activeTierFilter, currentSeriesFilter, collapseCards, showArtworkOnCards, showSeriesOnCards]);

  if (!showUpNext && !isColumnSearching && (filtering || isTierFiltering) && tierFilteredCards.length === 0) {
    return null;
  }

  return (
    <div
      data-column-id={column.id}
      ref={setNodeRef}
      className={clsx(
        "relative z-10 flex shrink-0 flex-col rounded-(--sorta-radius-28) border p-2 sm:h-[min(78vh,920px)] sm:min-h-[720px] sm:snap-align-none sm:p-3",
        isMobileViewport
          ? "max-sm:h-full"
          : "h-[min(82dvh,980px)] min-h-[min(82dvh,940px)]",
        isMobileViewport ? "w-[min(calc(100vw-3rem),360px)] snap-start snap-always max-sm:max-w-full" : "w-[320px] snap-start",
        isDarkMode ? "bg-slate-950 text-white" : "bg-(--sorta-paper) text-slate-950",
        !isDarkMode && "shadow-none",
        draggingColumnId === column.id && "opacity-60",
        isDarkMode
          ? isOver && !(isCardDragging && isDragGapSuppressed)
            ? "border-white/80"
            : "border-slate-800"
          : isOver && !(isCardDragging && isDragGapSuppressed)
            ? "border-slate-950"
            : "border-slate-200",
      )}
      style={{
        overscrollBehaviorY: "contain",
      }}
    >
      <div
        className="sticky top-0 z-30 w-full"
        draggable={!isEditingColumn}
        onDragStart={() => onColumnDragStart(column.id)}
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDrop={() => {
          if (draggingColumnId) {
            onColumnDrop(draggingColumnId, column.id);
            onColumnDragStart(null);
          }
        }}
        onDragEnd={() => onColumnDragStart(null)}
      >
        <div className="sorta-column-title-frame rounded-[14px] p-0">
          <div
            className={clsx(
              "sorta-column-title-card rounded-[14px] px-2 py-1.5",
              !isEditingColumn && "cursor-grab active:cursor-grabbing",
            )}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-2">
            {isEditingColumn && editingColumnDraft ? (
              <div className="col-span-2 w-full space-y-3">
                <input
                  autoFocus
                  className={clsx(
                    "w-full rounded-2xl border px-3 py-2 text-sm outline-none transition",
                    isDarkMode
                      ? "border-white/10 bg-white/8 text-white focus:border-white/50"
                      : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                  )}
                  value={editingColumnDraft.title}
                  onFocus={(event) => {
                    if (isFreshColumnEdit) {
                      event.currentTarget.select();
                    }
                  }}
                  onChange={(event) =>
                    onColumnDraftChange((current) =>
                      current
                        ? { ...current, title: event.target.value }
                        : current,
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onSaveColumnEdit();
                    }

                    if (event.key === "Escape") {
                      event.preventDefault();
                      onCancelColumnEdit();
                    }
                  }}
                />
                <div className="flex gap-2">
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold",
                      isDarkMode ? "bg-white text-slate-950" : "bg-slate-950 text-white",
                    )}
                    onClick={onSaveColumnEdit}
                    type="button"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save
                  </button>
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold",
                      isDarkMode ? "bg-white/10 text-white" : "bg-slate-100 text-slate-700",
                    )}
                    onClick={onCancelColumnEdit}
                    type="button"
                  >
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h2 className="flex h-10 w-full items-center truncate whitespace-nowrap pr-1 text-left text-base font-bold leading-none">{column.title}</h2>
                <div className="flex items-center gap-1">
                                <button
                  aria-label={`Search in ${column.title}`}
                  className={clsx(
                    "mr-1 rounded-full p-2 transition",
                    isColumnSearching || isColumnSearchOpen
                      ? isDarkMode
                        ? "bg-violet-300 text-violet-950"
                        : "bg-violet-200 text-violet-900"
                      : isDarkMode
                        ? "bg-white/10 text-slate-200 hover:bg-white/20"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                  )}
                  onClick={() => {
                    if (isColumnSearching) {
                      onColumnSearchTermChange(column.id, "");
                    }
                    setIsColumnSearchOpen((current) => !current);
                  }}
                  type="button"
                >
                  <Search className="h-4 w-4" />
                </button>
                </div>
                <div className="group relative flex h-10 items-center justify-end" data-column-menu-root="true">
                  <div className="group/column-trigger relative inline-flex">
                    <button
                      className={clsx(
                        "rounded-full p-2 transition",
                        isDarkMode
                          ? "bg-white/10 text-slate-200 hover:bg-white/20"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200",
                      )}
                      onClick={onToggleMenu}
                      type="button"
                      aria-label={`Open actions for ${column.title}`}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    <HoverTooltip
                      disabled={isMenuOpen}
                      isDarkMode={isDarkMode}
                      label="Column Settings"
                      placement="bottom"
                      scope="column-trigger"
                    />
                  </div>
                  {isMenuOpen ? (
                    <div
                      className={clsx(
                        "absolute right-0 top-[calc(100%+0.5rem)] z-[120] max-h-[70dvh] w-64 overflow-y-auto overscroll-contain rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.28)]",
                        isDarkMode
                          ? "border-white/10 bg-slate-900"
                          : "border-slate-200 bg-white",
                      )}
                      data-column-menu-root="true"
                    >
                          <div className="flex items-center justify-between gap-3 px-3 pb-1 pt-2">
                            <span className={clsx("min-w-0 truncate text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                              {column.title}
                            </span>
                            <span className={clsx("shrink-0 text-xs font-medium tabular-nums", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                              {showUpNext
                                ? `${upNextEntries.length} Up Next`
                                : isColumnSearching
                                  ? `${searchedCards.length} of ${fullCards.length} cards`
                                  : `${fullCards.length} cards`}
                            </span>
                          </div>
                      <button
                        className={clsx(
                          "flex items-center gap-2 rounded-xl px-3 py-2 text-sm transition",
                          isDarkMode
                            ? "text-white hover:bg-white/10"
                            : "text-slate-700 hover:bg-slate-100",
                        )}
                        onClick={onEditColumn}
                        type="button"
                      >
                        <Edit3 className="h-4 w-4" />
                        Rename
                      </button>
                      {isRankedColumn(column) ? (
                        <button
                          className={clsx(
                            "flex items-center gap-2 rounded-xl px-3 py-2 text-sm transition",
                            isDarkMode
                              ? "text-white hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-100",
                          )}
                          disabled={fullCards.length < 2}
                          onClick={onOpenPairwiseQuiz}
                          type="button"
                        >
                          <span className="inline-flex h-4 w-4 items-center justify-center text-sm font-semibold leading-none">?</span>
                          Rank by Quiz
                        </button>
                      ) : null}
                      <div className="relative">
                        <button
                          className={clsx(
                            "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm transition",
                            isDarkMode
                              ? "text-white hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={onToggleColumnsMenu}
                          type="button"
                        >
                          <span className="inline-flex items-center gap-2">
                            <ArrowLeftRight className="h-4 w-4" />
                            Columns
                          </span>
                          <span className="text-xs opacity-70">{isColumnsMenuOpen ? "▾" : "▸"}</span>
                        </button>
                        {isColumnsMenuOpen ? (
                          <div
                            className={clsx(
                              "mt-1 flex flex-col rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                              isDarkMode
                                ? "border-white/10 bg-slate-900"
                                : "border-slate-200 bg-white",
                            )}
                          >
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onAddColumnLeft}
                              type="button"
                            >
                              <Plus className="h-4 w-4" />
                              Add Left
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onAddColumnRight}
                              type="button"
                            >
                              <Plus className="h-4 w-4" />
                              Add Right
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={() => onMoveColumnLeft(column.id)}
                              type="button"
                            >
                              <ArrowLeft className="h-4 w-4" />
                              Move Left
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={() => onMoveColumnRight(column.id)}
                              type="button"
                            >
                              <ArrowRight className="h-4 w-4" />
                              Move Right
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <div className="relative">
                        <button
                          className={clsx(
                            "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm transition",
                            isDarkMode
                              ? "text-white hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={onToggleSortMenu}
                          type="button"
                        >
                          <span className="inline-flex items-center gap-2">
                            <ArrowUpDown className="h-4 w-4" />
                            Sort
                          </span>
                          <span className="text-xs opacity-70">{isSortMenuOpen ? "▾" : "▸"}</span>
                        </button>
                        {isSortMenuOpen ? (
                          <div
                            className={clsx(
                              "mt-1 flex max-h-[50vh] flex-col overflow-y-auto rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                              isDarkMode
                                ? "border-white/10 bg-slate-900"
                                : "border-slate-200 bg-white",
                            )}
                          >
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode ? "text-white hover:bg-white/10" : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span className="inline-flex items-center gap-2">
                                <ListOrdered className="h-4 w-4" />
                                Ranked
                              </span>
                              <ToggleSwitch
                                ariaLabel={`Toggle ranked view for ${column.title}`}
                                enabled={isRankedColumn(column)}
                                isDarkMode={isDarkMode}
                                onClick={() => onToggleDontRank(column.id)}
                              />
                            </div>
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode ? "text-white hover:bg-white/10" : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span className="inline-flex items-center gap-2">
                                <Clock className="h-4 w-4" />
                                Up Next
                              </span>
                              <ToggleSwitch
                                ariaLabel={`Toggle Up Next filter for ${column.title}`}
                                enabled={showUpNext}
                                isDarkMode={isDarkMode}
                                onClick={() => onToggleUpNext(column.id)}
                              />
                            </div>
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span>A-Z</span>
                              <ToggleSwitch
                                ariaLabel={`Toggle A-Z sort for ${column.title}`}
                                enabled={getColumnSortMode(column) === "title-asc"}
                                isDarkMode={isDarkMode}
                                onClick={() => onSortCards(column.id, "title-asc")}
                              />
                            </div>
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span>Z-A</span>
                              <ToggleSwitch
                                ariaLabel={`Toggle Z-A sort for ${column.title}`}
                                enabled={getColumnSortMode(column) === "title-desc"}
                                isDarkMode={isDarkMode}
                                onClick={() => onSortCards(column.id, "title-desc")}
                              />
                            </div>
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span>Newest first</span>
                              <ToggleSwitch
                                ariaLabel={`Toggle newest-first sort for ${column.title}`}
                                enabled={getColumnSortMode(column) === "added-desc"}
                                isDarkMode={isDarkMode}
                                onClick={() => onSortCards(column.id, "added-desc")}
                              />
                            </div>
                            <div
                              className={clsx(
                                "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span>Oldest first</span>
                              <ToggleSwitch
                                ariaLabel={`Toggle oldest-first sort for ${column.title}`}
                                enabled={getColumnSortMode(column) === "added-asc"}
                                isDarkMode={isDarkMode}
                                onClick={() => onSortCards(column.id, "added-asc")}
                              />
                            </div>
                          </div>
                        ) : null}
                      </div>
                      {isRankedColumn(column) ? (
                        <div className="relative">
                          <button
                            className={clsx(
                              "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm transition",
                              isDarkMode
                                ? "text-white hover:bg-white/10"
                                : "text-slate-700 hover:bg-slate-100",
                            )}
                            onClick={onToggleFilterMenu}
                            type="button"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Filter className="h-4 w-4" />
                              Filter
                            </span>
                            <span className="text-xs opacity-70">
                              {activeTierFilter === "all" ? "All" : activeTierFilter.replace("top", "Top ")}
                            </span>
                          </button>
                          {isFilterMenuOpen ? (
                            <div
                              className={clsx(
                                "mt-1 flex max-h-[min(50vh,320px)] flex-col overflow-y-auto rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                                isDarkMode
                                  ? "border-white/10 bg-slate-900"
                                  : "border-slate-200 bg-white",
                              )}
                            >
                              {(["all", "top10", "top15", "top20", "top30"] as TierFilter[]).map((tierOption) => (
                                <button
                                  key={tierOption}
                                  className={clsx(
                                    "rounded-xl px-3 py-2 text-left text-sm transition",
                                    isDarkMode
                                      ? "text-white hover:bg-white/10"
                                      : "text-slate-700 hover:bg-slate-100",
                                  )}
                                  onClick={() => onSetTierFilter(column.id, tierOption)}
                                  type="button"
                                >
                                  {tierOption === "all" ? "All" : tierOption.replace("top", "Top ")}
                                </button>
                              ))}
                              {columnSeries.length > 0 ? (
                                <>
                                  <div className={clsx("my-1 h-px", isDarkMode ? "bg-white/10" : "bg-slate-200")} />
                                  <button
                                    className={clsx(
                                      "rounded-xl px-3 py-2 text-left text-sm transition",
                                      currentSeriesFilter.length === 0
                                        ? isDarkMode
                                          ? "bg-white/10 text-white"
                                          : "bg-slate-100 text-slate-900"
                                        : isDarkMode
                                          ? "text-white hover:bg-white/10"
                                          : "text-slate-700 hover:bg-slate-100",
                                    )}
                                    onClick={() => onSetSeriesFilter("")}
                                    type="button"
                                  >
                                    All series
                                  </button>
                                  {columnSeries.map((series) => (
                                    <button
                                      key={series}
                                      className={clsx(
                                        "rounded-xl px-3 py-2 text-left text-sm transition",
                                        currentSeriesFilter === series
                                          ? isDarkMode
                                            ? "bg-white/10 text-white"
                                            : "bg-slate-100 text-slate-900"
                                          : isDarkMode
                                            ? "text-white hover:bg-white/10"
                                            : "text-slate-700 hover:bg-slate-100",
                                      )}
                                      onClick={() => onSetSeriesFilter(series)}
                                      type="button"
                                    >
                                      <span className="flex items-center justify-between gap-3">
                                      <span className="truncate">{getSeriesFilterDisplayLabel(series)}</span>
                                        {currentSeriesFilter === series ? (
                                          <span
                                            className={clsx(
                                              "rounded-full p-1 transition",
                                              isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-100",
                                            )}
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              onSetSeriesFilter("");
                                            }}
                                            aria-label={`Clear ${series} filter`}
                                            role="button"
                                          >
                                            <X className="h-3.5 w-3.5" />
                                          </span>
                                        ) : null}
                                      </span>
                                    </button>
                                  ))}
                                </>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="relative">
                        <button
                          className={clsx(
                            "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm transition",
                            isDarkMode
                              ? "text-white hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={onToggleMirrorMenu}
                          type="button"
                        >
                          <span className="inline-flex items-center gap-2">
                            <Link2 className="h-4 w-4" />
                            Mirror
                          </span>
                          <span className="text-xs opacity-70">{isMirrorMenuOpen ? "▾" : "▸"}</span>
                        </button>
                        {isMirrorMenuOpen ? (
                          <div
                            className={clsx(
                              "mt-1 flex flex-col rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                              isDarkMode
                                ? "border-white/10 bg-slate-900"
                                : "border-slate-200 bg-white",
                            )}
                          >
                            <div
                              className={clsx(
                                "relative flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode ? "text-white hover:bg-white/10" : "text-slate-700 hover:bg-slate-100",
                              )}
                            >
                              <span className="inline-flex items-center gap-2">
                                <Link2 className="h-4 w-4" />
                                Mirror
                              </span>
                              <ToggleSwitch
                                ariaLabel={`Toggle mirror for ${column.title}`}
                                enabled={Boolean(column.mirrorsEntireBoard)}
                                isDarkMode={isDarkMode}
                                onClick={() => {
                                  if (column.mirrorsEntireBoard) {
                                    onToggleBoardMirrorColumn(column.id);
                                    setShowMirrorEnableConfirm(false);
                                    return;
                                  }
                                  setShowMirrorEnableConfirm((current) => !current);
                                }}
                              />
                              {showMirrorEnableConfirm ? (
                                <div
                                  className={clsx(
                                    "absolute left-0 right-0 top-full z-20 mt-2 rounded-2xl border p-3 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                                    isDarkMode ? "border-white/10 bg-slate-900" : "border-slate-200 bg-white",
                                  )}
                                >
                                  <p className={clsx("text-xs leading-5", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                                    Enabling Mirror will create a copy of all cards from the other columns directly within this mirror column.
                                  </p>
                                  <div className="mt-3 flex gap-2">
                                    <button
                                      className={clsx(
                                        "inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition",
                                        isDarkMode ? "bg-white text-slate-950 hover:bg-slate-200" : "bg-slate-950 text-white hover:bg-slate-800",
                                      )}
                                    onClick={() => {
                                      onToggleBoardMirrorColumn(column.id);
                                      setShowMirrorEnableConfirm(false);
                                    }}
                                    type="button"
                                  >
                                      Proceed
                                    </button>
                                    <button
                                      className={clsx(
                                        "rounded-xl border px-3 py-2 text-xs font-semibold transition",
                                        isDarkMode
                                          ? "border-white/10 bg-slate-950 text-slate-200 hover:border-white/40"
                                          : "border-slate-200 bg-white text-slate-700 hover:border-slate-950",
                                      )}
                                      onClick={() => setShowMirrorEnableConfirm(false)}
                                      type="button"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                            {!column.mirrorsEntireBoard ? (
                              <div
                                className={clsx(
                                  "flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition",
                                  isDarkMode
                                    ? "text-white hover:bg-white/10"
                                    : "text-slate-700 hover:bg-slate-100",
                                )}
                              >
                                <span>Allow Cloning</span>
                                <ToggleSwitch
                                  ariaLabel={`Toggle cloning for ${column.title}`}
                                  enabled={!column.excludeFromBoardMirrors}
                                  isDarkMode={isDarkMode}
                                  onClick={() => onToggleExcludeFromBoardMirrors(column.id)}
                                />
                              </div>
                            ) : null}
                            <button
                              className={clsx(
                                "rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={() => onLinkMirrorMatches(column.id)}
                              type="button"
                            >
                              Link Duplicates
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <div className="relative">
                        <button
                          className={clsx(
                            "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm transition",
                            isDarkMode
                              ? "text-white hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-100",
                          )}
                          onClick={onToggleMaintenanceMenu}
                          type="button"
                        >
                          <span className="inline-flex items-center gap-2">
                            <WandSparkles className="h-4 w-4" />
                            Maintenance
                          </span>
                          <span className="text-xs opacity-70">{isMaintenanceMenuOpen ? "▾" : "▸"}</span>
                        </button>
                        {isMaintenanceMenuOpen ? (
                          <div
                            className={clsx(
                              "mt-1 flex flex-col rounded-2xl border p-2 shadow-[0_18px_40px_rgba(15,23,42,0.24)]",
                              isDarkMode
                                ? "border-white/10 bg-slate-900"
                                : "border-slate-200 bg-white",
                            )}
                          >
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onOpenMoveAll}
                              type="button"
                            >
                              <MoveVertical className="h-4 w-4" />
                              Move All
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onOpenDuplicateCleanup}
                              type="button"
                            >
                              <Trash2 className="h-4 w-4" />
                              Delete Duplicates
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onOpenTitleTidy}
                              type="button"
                            >
                              <Sparkles className="h-4 w-4" />
                              Tidy Titles
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onOpenSeriesScrape}
                              type="button"
                            >
                              <WandSparkles className="h-4 w-4" />
                              Series Scraper
                            </button>
                            <button
                              className={clsx(
                                "flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                                isDarkMode
                                  ? "text-white hover:bg-white/10"
                                  : "text-slate-700 hover:bg-slate-100",
                              )}
                              onClick={onOpenThumbnailScrape}
                              type="button"
                            >
                              <ImagePlus className="h-4 w-4" />
                              Thumbnail Scraper
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <button
                        className={clsx(
                          "mt-1 flex items-center gap-2 rounded-xl border-t px-3 py-2 pt-3 text-sm transition hover:bg-rose-400/10",
                          isDarkMode
                            ? "border-white/10 text-rose-300"
                            : "border-slate-200 text-rose-500",
                        )}
                        onClick={() => onDeleteColumn(column.id)}
                        type="button"
                      >
                        <Trash2 className="h-4 w-4" />
                        Delete column
                      </button>
                    </div>
                  ) : null}
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      </div>

      {isColumnSearchOpen || isColumnSearching ? (
        <div className="relative mt-2 pr-1">
          <Search className={clsx("pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2", isDarkMode ? "text-slate-400" : "text-slate-500")} />
          <input
            aria-label={`Search in ${column.title}`}
            autoFocus={isColumnSearchOpen}
            className={clsx(
              "w-full rounded-xl border py-2 pl-9 pr-9 text-sm outline-none transition",
              isDarkMode
                ? "border-white/10 bg-slate-950/60 text-white placeholder:text-slate-500 focus:border-white/40"
                : "border-slate-200 bg-white text-slate-950 placeholder:text-slate-400 focus:border-slate-950",
            )}
            onChange={(event) => onColumnSearchTermChange(column.id, event.target.value)}
            placeholder={`Search ${column.title}`}
            type="text"
            value={columnSearchTerm}
          />
          {isColumnSearching ? (
            <button
              aria-label={`Clear search in ${column.title}`}
              className={clsx(
                "absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full transition",
                isDarkMode ? "text-slate-400 hover:bg-white/10 hover:text-white" : "text-slate-500 hover:bg-slate-100 hover:text-slate-950",
              )}
              onClick={() => onColumnSearchTermChange(column.id, "")}
              type="button"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        ref={columnScrollRef}
        className={clsx(
          "scrollbar-hidden mt-2 flex flex-1 flex-col gap-1.5 pr-1 sm:mt-3 sm:gap-3",
          isMobileViewport && !columnCanScroll ? "overflow-y-hidden" : "overflow-y-auto",
        )}
        data-column-scroll-id={column.id}
        onScroll={() => {
          if (isCardDragging) {
            onDragScrollActivity();
          }
        }}
        onTouchMove={(event) => {
          const node = columnScrollRef.current;
          const touch = event.touches[0] ?? event.changedTouches[0];

          if (!isMobileViewport || !node || !touch || !event.cancelable) {
            return;
          }

          if (isCardDragging) {
            event.preventDefault();
            return;
          }

          const previousX = columnTouchXRef.current ?? touch.clientX;
          const previousY = columnTouchYRef.current ?? touch.clientY;
          const deltaX = touch.clientX - previousX;
          const deltaY = touch.clientY - previousY;
          columnTouchXRef.current = touch.clientX;
          columnTouchYRef.current = touch.clientY;

          const atTop = node.scrollTop <= 1;
          const atBottom =
            node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
          const isMostlyVerticalGesture = Math.abs(deltaY) > Math.abs(deltaX) + 2;

          if (
            (isMostlyVerticalGesture && !columnCanScroll) ||
            (isMostlyVerticalGesture && atTop && deltaY > 0) ||
            (isMostlyVerticalGesture && atBottom && deltaY < 0)
          ) {
            event.preventDefault();
          }
        }}
        onTouchStart={(event) => {
          const touch = event.touches[0] ?? event.changedTouches[0];
          columnTouchXRef.current = touch?.clientX ?? null;
          columnTouchYRef.current = touch?.clientY ?? null;
        }}
        onTouchEnd={() => {
          columnTouchXRef.current = null;
          columnTouchYRef.current = null;
        }}
        onTouchCancel={() => {
          columnTouchXRef.current = null;
          columnTouchYRef.current = null;
        }}
        style={{
          touchAction: isCardDragging ? "none" : "auto",
          overscrollBehaviorY: "contain",
          overflowAnchor: "auto",
          overflowY: isCardDragging ? "hidden" : undefined,
          WebkitOverflowScrolling: isCardDragging ? "auto" : columnCanScroll ? "touch" : "auto",
        }}
      >
        {filtering || isTierFiltering || showUpNext || isColumnSearching ? (
          showUpNext ? (
            upNextEntries.length === 0 ? (
              <p className={clsx("px-3 py-4 text-sm", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                Nothing flagged Up Next yet. Open any card and turn on its Up Next switch.
              </p>
            ) : (
              upNextEntries.map(({ card, homeColumnTitle, homeRank }, index) => (
                <div key={card.entryId} className={clsx("flex flex-col", collapseCards ? "gap-0" : "gap-1.5 sm:gap-3")}>
                  <CardTile
                    card={card}
                    collapseCards={collapseCards}
                    isDarkMode={isDarkMode}
                    showSeries={showSeriesOnCards}
                    showArtwork={showArtworkOnCards}
                    showTierHighlights={showTierHighlights}
                    frontFieldDefinitions={frontFieldDefinitions}
                    rankBadge={homeRank ? { value: homeRank } : null}
                    secondaryRankBadge={{
                      label: homeColumnTitle === column.title ? "Up Next" : homeColumnTitle,
                      value: index + 1,
                    }}
                    clickToEdit
                    mobileArtworkVariant={isMobileViewport ? "board" : undefined}
                    onEdit={() => onEditCard(card)}
                  />
                </div>
              ))
            )
          ) : isColumnSearching && searchedCards.length === 0 ? (
            <p className={clsx("px-3 py-4 text-sm", isDarkMode ? "text-slate-400" : "text-slate-500")}>
              No matches in this column.
            </p>
          ) : searchedCards.map((card, index) => (
            <div key={card.entryId} className={clsx("flex flex-col", collapseCards ? "gap-0" : "gap-1.5 sm:gap-3")}>
              <CardTile
                card={card}
                collapseCards={collapseCards}
                isDarkMode={isDarkMode}
                showSeries={showSeriesOnCards}
                showArtwork={showArtworkOnCards}
                showTierHighlights={showTierHighlights}
                frontFieldDefinitions={frontFieldDefinitions}
                rankBadge={
                  isRankedColumn(column)
                    ? {
                        value:
                          fullCards.findIndex((columnCard) => columnCard.entryId === card.entryId) + 1,
                      }
                    : null
                }
                secondaryRankBadge={
                  filtering && isRankedColumn(column)
                    ? {
                        label: "Filter",
                        value: index + 1,
                      }
                    : null
                }
                clickToEdit
                mobileArtworkVariant={isMobileViewport ? "board" : undefined}
                onEdit={() => onEditCard(card)}
              />
            </div>
          ))
        ) : (
          <>
            <AddCardRow
              columnId={column.id}
              isDarkMode={isDarkMode}
              isDragMode={isCardDragging}
              isGapSuppressed={isDragGapSuppressed}
              collapseCards={collapseCards}
              visualTargetOnly
              forceActive={
                activeBoardInsertTarget?.columnId === column.id &&
                activeBoardInsertTarget.insertIndex === 0
              }
              insertIndex={0}
              alwaysVisible={visibleCardCount === 0}
              hideAction={
                suppressAddCardAffordances ||
                (!isCardDragging &&
                  (visibleCardCount === 0 ||
                    isMenuOpen ||
                    isSortMenuOpen ||
                    isFilterMenuOpen ||
                    isMirrorMenuOpen ||
                    isMaintenanceMenuOpen))
              }
              isMobileViewport={isMobileViewport}
              mobileArmed={
                revealedMobileAddCardTarget?.columnId === column.id &&
                revealedMobileAddCardTarget.insertIndex === 0
              }
              interactive={!disableAddAffordances && !suppressAddCardAffordances}
              onArm={() => onRevealMobileAddCardTarget({ columnId: column.id, insertIndex: 0 })}
              onClick={() => onAddCard(column.id, 0)}
            />
            {tierFilteredCards.map((card, cardIndex) => {
              const isDragSource = cardIndex === draggedCardIndex;
              const index = draggedCardIndex >= 0 && cardIndex > draggedCardIndex ? cardIndex - 1 : cardIndex;
              return (
                <div
                  key={card.entryId}
                  className={clsx(
                    "flex flex-col",
                    collapseCards ? "gap-0" : "gap-1.5 sm:gap-3",
                    // Keep the captured pointer's node mounted while the overlay moves.
                    isDragSource && "pointer-events-none absolute opacity-0",
                  )}
                  aria-hidden={isDragSource || undefined}
                >
                  <DraggableCard
                    card={card}
                    columnId={column.id}
                    sourceIndex={index}
                    collapseCards={collapseCards}
                    isDarkMode={isDarkMode}
                    showSeries={showSeriesOnCards}
                    showArtwork={showArtworkOnCards}
                    showTierHighlights={showTierHighlights}
                    frontFieldDefinitions={frontFieldDefinitions}
                    rankBadge={
                      isRankedColumn(column)
                        ? {
                            value: index + 1,
                          }
                        : null
                    }
                    onEdit={() => onEditCard(card)}
                    onStartDrag={onStartBoardCardDrag}
                    suppressClickUntil={suppressBoardCardClickUntil}
                    mobileArtworkVariant={isMobileViewport ? "board" : undefined}
                  />
                  {!isDragSource ? (
                    <AddCardRow
                      columnId={column.id}
                      isDarkMode={isDarkMode}
                      isDragMode={isCardDragging}
                      isGapSuppressed={isDragGapSuppressed}
                      collapseCards={collapseCards}
                      visualTargetOnly
                      forceActive={
                        activeBoardInsertTarget?.columnId === column.id &&
                        activeBoardInsertTarget.insertIndex === index + 1
                      }
                      insertIndex={index + 1}
                      alwaysVisible={index === visibleCardCount - 1}
                      hideAction={
                        suppressAddCardAffordances ||
                        (!isCardDragging &&
                          (isMenuOpen ||
                            isSortMenuOpen ||
                            isFilterMenuOpen ||
                            isMirrorMenuOpen ||
                            isMaintenanceMenuOpen))
                      }
                      isMobileViewport={isMobileViewport}
                      mobileArmed={
                        revealedMobileAddCardTarget?.columnId === column.id &&
                        revealedMobileAddCardTarget.insertIndex === index + 1
                      }
                      interactive={!disableAddAffordances && !suppressAddCardAffordances}
                      onArm={() => onRevealMobileAddCardTarget({ columnId: column.id, insertIndex: index + 1 })}
                      onClick={() => onAddCard(column.id, index + 1)}
                    />
                  ) : null}
                </div>
              );
            })}
          </>
        )}

        {visibleCardCount === 0 ? (
          <button
            className={clsx(
              "group flex flex-1 items-center justify-center rounded-[26px] border border-dashed p-6 text-center text-sm leading-6 transition",
              isDarkMode
                ? "border-white/15 bg-white/[0.03] text-slate-400 hover:border-white/30 hover:bg-white/[0.05]"
                : "border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300 hover:bg-white",
            )}
            disabled={disableAddAffordances}
            onClick={() => onAddCard(column.id, 0)}
            type="button"
            aria-label={`Add ${addLabel}`}
          >
            {!disableAddAffordances ? (
              <span
                className={clsx(
                  "flex h-12 w-12 items-center justify-center rounded-full border transition",
                  isDarkMode
                    ? "border-white/15 bg-slate-950 text-white group-hover:border-white/35 group-hover:bg-slate-900"
                    : "border-slate-300 bg-white text-slate-700 group-hover:border-slate-500 group-hover:bg-slate-50",
                )}
              >
                <Plus className="h-6 w-6" />
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function TierListRow({
  column,
  cards,
  addLabel,
  collapseCards,
  showSeriesOnCards,
  showArtworkOnCards,
  isDarkMode,
  isMobileViewport,
  frontFieldDefinitions,
  isEditingColumn,
  isFreshColumnEdit,
  editingColumnDraft,
  isUnsortedRow,
  onColumnDraftChange,
  onCancelColumnEdit,
  onSaveColumnEdit,
  onOpenRowOptions,
  onEditCard,
  onOpenAddChooser,
  onDragScrollActivity,
  isAnyCardDragging,
  isDragGapSuppressed,
  isActiveDragTarget,
  cardAspectRatio,
  rowOverflow,
}: {
  column: TierListRowDefinition;
  cards: CardEntry[];
  addLabel: string;
  collapseCards: boolean;
  showSeriesOnCards: boolean;
  showArtworkOnCards: boolean;
  isDarkMode: boolean;
  isMobileViewport: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  isEditingColumn: boolean;
  isFreshColumnEdit: boolean;
  editingColumnDraft: ColumnEditorDraft | null;
  isUnsortedRow: boolean;
  onColumnDraftChange: React.Dispatch<React.SetStateAction<ColumnEditorDraft | null>>;
  onCancelColumnEdit: () => void;
  onSaveColumnEdit: () => void;
  onOpenRowOptions: (anchorRect: DOMRect) => void;
  onEditCard: (card: CardEntry) => void;
  onOpenAddChooser: (rowId: string, insertIndex: number) => void;
  onDragScrollActivity: () => void;
  isAnyCardDragging: boolean;
  isDragGapSuppressed: boolean;
  isActiveDragTarget: boolean;
  cardAspectRatio: "portrait" | "square" | "landscape";
  rowOverflow: "wrap" | "scroll";
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
  });
  const trimmedColumnTitle = column.title.trim();
  const useVerticalLabel = trimmedColumnTitle.length > 1 && !/\s/.test(trimmedColumnTitle);
  const [isRowRailHovered, setIsRowRailHovered] = useState(false);
  const rowLaneRef = useRef<HTMLDivElement | null>(null);
  const rowRailRef = useRef<HTMLDivElement | null>(null);
  const rowRailTouchRevealPendingRef = useRef(false);
  const [stableRowHeight, setStableRowHeight] = useState<number | null>(null);
  const [dragWrapLockedHeight, setDragWrapLockedHeight] = useState<number | null>(null);
  const shouldLockDragWrapHeight =
    !isUnsortedRow && rowOverflow === "wrap" && isAnyCardDragging && isActiveDragTarget;

  useEffect(() => {
    if (isUnsortedRow) {
      return;
    }

    const node = rowLaneRef.current;

    if (!node) {
      return;
    }

    const updateHeight = () => {
      if (isAnyCardDragging) {
        return;
      }

      const nextHeight = node.offsetHeight;
      setStableRowHeight((current) => (current === nextHeight ? current : nextHeight));
    };

    updateHeight();
    const resizeObserver = new ResizeObserver(updateHeight);
    resizeObserver.observe(node);

    return () => {
      resizeObserver.disconnect();
    };
  }, [isAnyCardDragging, isMobileViewport, isUnsortedRow]);

  useEffect(() => {
    if (!isMobileViewport || !isRowRailHovered) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!rowRailRef.current?.contains(event.target as Node)) {
        setIsRowRailHovered(false);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [isMobileViewport, isRowRailHovered]);

  useEffect(() => {
    if (!shouldLockDragWrapHeight) {
      return;
    }

    const node = rowLaneRef.current;

    if (!node) {
      return;
    }

    const updateLockedHeight = () => {
      const nextHeight = node.offsetHeight;
      const baselineHeight = stableRowHeight ?? nextHeight;
      setDragWrapLockedHeight((current) => {
        const nextLockedHeight = Math.max(current ?? 0, baselineHeight, nextHeight);
        return current === nextLockedHeight ? current : nextLockedHeight;
      });
    };

    updateLockedHeight();
    const resizeObserver = new ResizeObserver(updateLockedHeight);
    resizeObserver.observe(node);

    return () => {
      resizeObserver.disconnect();
    };
  }, [shouldLockDragWrapHeight, stableRowHeight]);

  useEffect(() => {
    if (shouldLockDragWrapHeight || dragWrapLockedHeight === null) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      setDragWrapLockedHeight(null);
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [dragWrapLockedHeight, shouldLockDragWrapHeight]);

  const effectiveDragRowHeight =
    !isUnsortedRow && isAnyCardDragging
      ? Math.max(stableRowHeight ?? 0, dragWrapLockedHeight ?? 0)
      : 0;

  return (
    <div className={clsx("rounded-(--sorta-radius-28) p-[1px]", column.accent)}>
      <div className="grid grid-cols-[44px_minmax(0,1fr)] items-stretch">
      <div className={clsx("rounded-l-[28px] rounded-r-none bg-gradient-to-b p-[1px]", column.accent)}>
        <div
          ref={rowRailRef}
          tabIndex={0}
          className={clsx(
            "group/rowrail relative flex h-full min-h-[152px] items-center justify-center rounded-l-[27px] rounded-r-none px-1.5 py-3 text-center outline-none sm:min-h-[176px] sm:px-2 sm:py-4",
            isDarkMode ? "bg-slate-950/96 text-white" : "bg-white/92 text-slate-950",
          )}
          onPointerDown={(event) => {
            if (event.pointerType === "touch") {
              rowRailTouchRevealPendingRef.current = !isRowRailHovered;
            }
          }}
          onClick={() => {
            if (rowRailTouchRevealPendingRef.current) {
              rowRailTouchRevealPendingRef.current = false;
              setIsRowRailHovered(true);
            }
          }}
          onPointerEnter={() => setIsRowRailHovered(true)}
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") {
              setIsRowRailHovered(false);
            }
          }}
          onFocus={() => setIsRowRailHovered(true)}
          onBlur={() => setIsRowRailHovered(false)}
        >
          <div className="flex h-full w-full items-center justify-center">
            {isEditingColumn && editingColumnDraft ? (
              <div className="relative flex h-full w-full flex-col items-center justify-center gap-2">
                <input
                  autoFocus
                  className={clsx(
                    "absolute left-1/2 top-1/2 h-10 w-[136px] -translate-x-1/2 -translate-y-1/2 -rotate-90 rounded-2xl border px-3 py-2 text-center text-sm outline-none transition",
                    isDarkMode
                      ? "border-white/10 bg-slate-950 text-white focus:border-white/40"
                      : "border-slate-200 bg-white text-slate-950 focus:border-slate-950",
                  )}
                  value={editingColumnDraft.title}
                  onFocus={(event) => {
                    if (isFreshColumnEdit) {
                      event.currentTarget.select();
                    }
                  }}
                  onChange={(event) =>
                    onColumnDraftChange((current) =>
                      current ? { ...current, title: event.target.value } : current,
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onSaveColumnEdit();
                    }

                    if (event.key === "Escape") {
                      event.preventDefault();
                      onCancelColumnEdit();
                    }
                  }}
                />
                <div className="absolute left-full top-1/2 z-10 ml-2 flex -translate-y-1/2 flex-col gap-1.5">
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-full px-2 py-1 text-[10px] font-semibold",
                      isDarkMode ? "bg-white text-slate-950" : "bg-slate-950 text-white",
                    )}
                    onClick={onSaveColumnEdit}
                    type="button"
                  >
                    Save
                  </button>
                  <button
                    className={clsx(
                      "inline-flex items-center gap-2 rounded-full px-2 py-1 text-[10px] font-semibold",
                      isDarkMode ? "bg-white/10 text-white" : "bg-slate-100 text-slate-700",
                    )}
                    onClick={onCancelColumnEdit}
                    type="button"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <span
                className={clsx(
                  "font-black tracking-tight",
                  useVerticalLabel ? "text-lg sm:text-xl" : trimmedColumnTitle.length === 1 ? "text-[1.7rem] leading-none sm:text-2xl" : "text-sm leading-tight sm:text-base",
                )}
                style={
                  useVerticalLabel
                    ? { writingMode: "vertical-rl", transform: "rotate(180deg)" }
                    : undefined
                }
              >
                {column.title}
              </span>
            )}
          </div>
          {!isEditingColumn ? (
            <div
              className={clsx(
                "absolute left-1/2 top-4 -translate-x-1/2 transition-opacity",
                isRowRailHovered ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none",
              )}
            >
              <div className="relative">
                <button
                  aria-label={`Row options for ${column.title}`}
                  className={clsx(
                    "inline-flex h-10 w-10 items-center justify-center rounded-full border transition",
                    isDarkMode
                      ? "border-white/15 bg-white/10 text-white hover:border-white/35 hover:bg-white/15"
                      : "border-slate-300 bg-white text-slate-700 hover:border-slate-500 hover:bg-slate-50",
                  )}
                  onClick={(event) => onOpenRowOptions(event.currentTarget.getBoundingClientRect())}
                  onPointerEnter={() => setIsRowRailHovered(true)}
                  onPointerDown={() => setIsRowRailHovered(true)}
                  type="button"
                >
                  <MoreHorizontal className="h-5 w-5" />
                </button>
                <HoverTooltip isDarkMode={isDarkMode} label="Row Options" />
              </div>
            </div>
          ) : null}
          <div
            className={clsx(
              "absolute bottom-4 left-1/2 -translate-x-1/2 transition-opacity",
              isRowRailHovered ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none",
            )}
          >
            <div className="relative">
              <button
                aria-label={`Add ${addLabel} to ${column.title}`}
                className={clsx(
                  "inline-flex h-10 w-10 items-center justify-center rounded-full border transition",
                  isDarkMode
                    ? "border-white/15 bg-white/10 text-white hover:border-white/35 hover:bg-white/15"
                    : "border-slate-300 bg-white text-slate-700 hover:border-slate-500 hover:bg-slate-50",
                )}
                onClick={() => onOpenAddChooser(column.id, cards.length)}
                onPointerEnter={() => setIsRowRailHovered(true)}
                onPointerDown={() => setIsRowRailHovered(true)}
                type="button"
              >
                <Plus className="h-6 w-6" />
              </button>
              <HoverTooltip isDarkMode={isDarkMode} label={`Add ${addLabel}`} />
            </div>
          </div>
        </div>
      </div>

      <div
        ref={setNodeRef}
        data-column-id={column.id}
        className={clsx(
          "min-w-0 rounded-r-[28px] rounded-l-none border p-3 shadow-(--sorta-shadow-board)",
          isDarkMode ? "border-slate-800 bg-slate-950/95 text-white" : "border-slate-200 bg-(--sorta-paper) text-slate-950",
          isOver && (isDarkMode ? "border-white/80" : "border-slate-950"),
        )}
      >
        <SortableContext
          items={cards.map((card) => card.entryId)}
          strategy={isUnsortedRow ? horizontalListSortingStrategy : rectSortingStrategy}
        >
          <div
            ref={rowLaneRef}
            className={clsx(
              "min-h-[152px] content-start justify-start pb-1 sm:min-h-[176px]",
              isUnsortedRow
                ? "scrollbar-hidden flex items-center gap-0 overflow-x-auto"
                : rowOverflow === "scroll"
                  ? "scrollbar-hidden flex items-start gap-0 overflow-x-auto overflow-y-hidden"
                  : isMobileViewport
                    ? "flex flex-wrap items-center gap-x-0 gap-y-0 overflow-visible"
                    : "flex flex-wrap items-start gap-x-0 gap-y-0 overflow-visible",
            )}
            data-column-scroll-id={column.id}
            onScroll={onDragScrollActivity}
            onClick={(event) => {
              const target = event.target as HTMLElement | null;

              if (
                isAnyCardDragging ||
                target?.closest("[data-card-entry-id]") ||
                target?.closest("button") ||
                target?.closest("[data-tier-insert-slot='true']")
              ) {
                return;
              }

              onOpenAddChooser(column.id, cards.length);
            }}
            style={
              !isUnsortedRow && isAnyCardDragging && effectiveDragRowHeight > 0
                ? { minHeight: effectiveDragRowHeight }
                : undefined
            }
          >
            {cards.length === 0 ? (
              <button
                className={clsx(
                  "flex min-h-[176px] w-full items-center justify-center rounded-[26px] border border-dashed p-6 text-center text-sm leading-6 transition",
                  isDarkMode
                    ? "border-white/15 bg-white/[0.03] text-slate-400 hover:border-white/30 hover:bg-white/[0.05]"
                    : "border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300 hover:bg-white",
                )}
                onClick={() => onOpenAddChooser(column.id, 0)}
                type="button"
              >
                <span className="inline-flex items-center gap-2 rounded-full px-4 py-2 font-semibold">
                  <Plus className="h-4 w-4" />
                  {`Add ${addLabel}`}
                </span>
              </button>
            ) : (
              <>
                {cards.map((card, index) => (
                  <Fragment key={card.entryId}>
                    <TierListInsertSlot
                      columnId={column.id}
                      insertIndex={index}
                      isDarkMode={isDarkMode}
                      isDragging={isAnyCardDragging}
                      isGapSuppressed={isAnyCardDragging && isDragGapSuppressed}
                      cardAspectRatio={isMobileViewport ? "portrait" : cardAspectRatio}
                      isMobileViewport={isMobileViewport}
                    />
                    <SortableCard
                      card={card}
                      collapseCards={collapseCards}
                      isDarkMode={isDarkMode}
                      showSeries={showSeriesOnCards}
                      showArtwork={showArtworkOnCards}
                      showTierHighlights={false}
                      frontFieldDefinitions={frontFieldDefinitions}
                      forceSquare={!isMobileViewport && cardAspectRatio === "square"}
                      rankBadge={null}
                      onEdit={() => onEditCard(card)}
                      mobileArtworkVariant={getTierListArtworkVariant(cardAspectRatio, isMobileViewport)}
                      compactImageOnly={false}
                      hideTextOverlay={false}
                      cardAspectRatio={isMobileViewport ? "portrait" : cardAspectRatio}
                      clickToEdit
                      containerClassName={getTierListCardContainerClass(cardAspectRatio, isMobileViewport)}
                      preserveSpaceWhenDragging
                      freezeLayoutWhileDragging={isAnyCardDragging}
                    />
                  </Fragment>
                ))}
                <TierListInsertSlot
                  columnId={column.id}
                  insertIndex={cards.length}
                  isDarkMode={isDarkMode}
                  isDragging={isAnyCardDragging}
                  isGapSuppressed={isAnyCardDragging && isDragGapSuppressed}
                  cardAspectRatio={isMobileViewport ? "portrait" : cardAspectRatio}
                  isMobileViewport={isMobileViewport}
                />
              </>
            )}
          </div>
        </SortableContext>
      </div>
      </div>
    </div>
  );
}

function TierListAddRowDivider({
  isDarkMode,
  isMobileViewport,
  mobileArmed = false,
  onArm,
  onClick,
}: {
  isDarkMode: boolean;
  isMobileViewport: boolean;
  mobileArmed?: boolean;
  onArm?: () => void;
  onClick: () => void;
}) {
  const [isHovered, setIsHovered] = useState(false);
  const handleClick = () => {
    if (isMobileViewport && !mobileArmed) {
      onArm?.();
      return;
    }

    onClick();
  };

  return (
    <div
      className="relative z-[220] -my-[10px] grid grid-cols-[44px_minmax(0,1fr)] items-center overflow-visible py-[10px]"
      onPointerEnter={() => setIsHovered(true)}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") {
          setIsHovered(false);
        }
      }}
    >
      <div
        className="group relative z-[230] flex items-center justify-center overflow-visible"
        data-mobile-inline-add-root="true"
        tabIndex={0}
        onClick={() => {
          if (isMobileViewport && !mobileArmed) {
            onArm?.();
          }
        }}
      >
        <div className="group relative overflow-visible">
          <button
            aria-label="Add row"
            className={clsx(
              "relative z-[240] inline-flex h-9 w-9 items-center justify-center rounded-full border transition",
              isDarkMode
                ? "border-white/15 bg-slate-950/90 text-white hover:border-white/35 hover:bg-slate-900"
                : "border-slate-300 bg-white text-slate-700 hover:border-slate-500 hover:bg-slate-50",
              isMobileViewport
                ? mobileArmed
                  ? "opacity-100 pointer-events-auto"
                  : "opacity-0 pointer-events-none"
                : isHovered
                  ? "opacity-100 pointer-events-auto"
                  : "opacity-0 pointer-events-none group-focus-within:opacity-100 group-focus-within:pointer-events-auto",
            )}
            onClick={handleClick}
            type="button"
          >
            <Plus className="h-5 w-5" />
          </button>
          {!isMobileViewport || mobileArmed ? (
            <HoverTooltip
              forceVisible={!isMobileViewport && isHovered}
              isDarkMode={isDarkMode}
              label={isMobileViewport ? "Add Row" : "Add Row"}
              placement="right"
            />
          ) : null}
        </div>
      </div>
      <div />
    </div>
  );
}

function TierListInsertSlot({
  columnId,
  insertIndex,
  isDarkMode,
  isDragging,
  isGapSuppressed,
  cardAspectRatio,
  isMobileViewport,
}: {
  columnId: string;
  insertIndex: number;
  isDarkMode: boolean;
  isDragging: boolean;
  isGapSuppressed: boolean;
  cardAspectRatio: "portrait" | "square" | "landscape";
  isMobileViewport: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: makeInsertDropId(columnId, insertIndex),
  });

  const placeholderWidthClass = isMobileViewport
    ? "w-[102px]"
    : cardAspectRatio === "landscape"
      ? "w-[316px]"
      : cardAspectRatio === "portrait"
        ? "w-[134px]"
        : "w-[196px]";
  const hitAreaWidthClass = isMobileViewport
    ? "w-[52px]"
    : cardAspectRatio === "landscape"
      ? "w-[88px]"
      : cardAspectRatio === "portrait"
        ? "w-[56px]"
        : "w-[72px]";
  const heightClass = isMobileViewport
    ? "h-[126px]"
    : cardAspectRatio === "landscape"
      ? "h-[176px]"
      : cardAspectRatio === "portrait"
        ? "h-[186px]"
        : "h-[186px]";
  const showPlaceholder = isDragging && !isGapSuppressed && isOver;

  return (
    <div
      className={clsx(
        "relative shrink-0 overflow-visible transition-[width] duration-200 ease-out",
        showPlaceholder ? placeholderWidthClass : "w-0",
        heightClass,
      )}
    >
      <div
        ref={setNodeRef}
        data-tier-insert-slot="true"
        data-insert-drop-id={makeInsertDropId(columnId, insertIndex)}
        className={clsx(
          "absolute inset-y-0 left-1/2 -translate-x-1/2 rounded-(--sorta-radius-24) border transition-[background-color,border-color,box-shadow,width] duration-150 ease-out",
          heightClass,
          showPlaceholder ? placeholderWidthClass : hitAreaWidthClass,
          showPlaceholder
            ? isDarkMode
              ? "border-sky-300/70 bg-sky-300/15 shadow-[0_0_0_1px_rgba(125,211,252,0.18)]"
              : "border-sky-400/80 bg-sky-100/90 shadow-[0_0_0_1px_rgba(56,189,248,0.16)]"
            : "border-transparent bg-transparent",
        )}
        style={{ pointerEvents: isDragging ? "auto" : "none" }}
      />
    </div>
  );
}

function AddCardRow({
  columnId,
  isDarkMode,
  isDragMode = false,
  isGapSuppressed = false,
  collapseCards = false,
  forceActive = false,
  visualTargetOnly = false,
  insertIndex,
  alwaysVisible = false,
  hideAction = false,
  isMobileViewport = false,
  mobileArmed = false,
  interactive = true,
  onArm,
  onClick,
}: {
  columnId: string;
  isDarkMode: boolean;
  isDragMode?: boolean;
  isGapSuppressed?: boolean;
  collapseCards?: boolean;
  forceActive?: boolean;
  visualTargetOnly?: boolean;
  insertIndex: number;
  alwaysVisible?: boolean;
  hideAction?: boolean;
  isMobileViewport?: boolean;
  mobileArmed?: boolean;
  interactive?: boolean;
  onArm?: () => void;
  onClick: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: makeInsertDropId(columnId, insertIndex),
  });
  const dragHitAreaClass = isDragMode
    ? isOver
      ? "inset-y-0"
      : insertIndex === 0
        ? "-top-4 -bottom-8"
        : "-inset-y-8"
    : "inset-y-0";

  const handleClick = () => {
    if (isMobileViewport && !isDragMode && !mobileArmed) {
      onArm?.();
      return;
    }

    onClick();
  };
  const showExpandedDropTarget =
    isDragMode &&
    !isGapSuppressed &&
    (visualTargetOnly ? forceActive : isOver || forceActive);
  const showTrelloStylePlaceholder = showExpandedDropTarget;
  const placeholderHeightClass = collapseCards ? "h-[52px]" : isMobileViewport ? "h-[148px]" : "h-[172px]";
  const placeholderInsetClass = collapseCards
    ? "inset-x-2 inset-y-0.5 rounded-[14px]"
    : isMobileViewport
      ? // Match the narrower mobile board card (81.5% wide, centered).
        "inset-y-1 inset-x-[9.25%] rounded-(--sorta-radius-24)"
      : "inset-x-2 inset-y-1 rounded-(--sorta-radius-24)";
  const restingRowHeightClass = collapseCards ? "h-0" : "h-4";
  const alwaysVisibleRowHeightClass = collapseCards ? "h-0" : "h-8";
  const desktopRestingClass = alwaysVisible
    ? `${alwaysVisibleRowHeightClass} opacity-0`
    : `${restingRowHeightClass} opacity-0`;

  const hideRowAction =
    isDragMode || hideAction || !interactive || (isMobileViewport && !mobileArmed);
  const rowContent = hideRowAction ? null : (
    <span
      className={clsx(
        "group/edit relative flex h-10 w-10 items-center justify-center rounded-full border shadow-[0_12px_28px_rgba(15,23,42,0.22)] ring-4 transition",
        interactive
          ? isDarkMode
            ? "border-white/20 bg-slate-900 text-white ring-slate-950/80 group-hover:border-white/40 group-hover:bg-slate-800 group-focus:border-white/40 group-focus:bg-slate-800"
            : "border-white bg-white text-slate-950 ring-white/70 group-hover:border-slate-300 group-hover:bg-slate-50 group-focus:border-slate-300 group-focus:bg-slate-50"
          : "border-transparent bg-transparent text-transparent",
      )}
    >
      <Plus className="h-5 w-5" />
      <HoverTooltip
        disabled={isDragMode}
        isDarkMode={isDarkMode}
        label={isMobileViewport && !isDragMode && !mobileArmed ? "Show Add Card" : "Add Card"}
        scope="edit"
      />
    </span>
  );
  const desktopSpacingPlaceholder =
    !isMobileViewport && (
      <span
        aria-hidden="true"
        className="pointer-events-none h-10 w-10 rounded-full opacity-0"
      />
    );

  if (!interactive) {
    return (
      <div
        data-mobile-inline-add-root="true"
        className={clsx(
          "group relative z-[15] flex w-full shrink-0 items-center justify-center gap-3 overflow-visible transition-[height,opacity] duration-300 [transition-timing-function:cubic-bezier(0.22,1,0.36,1)]",
          isDarkMode ? "text-slate-300" : "text-slate-400",
          isDragMode
            ? isGapSuppressed
              ? "pointer-events-none h-0 opacity-0"
              : showTrelloStylePlaceholder
                ? `${placeholderHeightClass} opacity-100`
                : "h-0 opacity-100"
            : alwaysVisible
              ? `${alwaysVisibleRowHeightClass} opacity-100`
              : restingRowHeightClass,
        )}
        aria-hidden="true"
      >
        <div
          ref={setNodeRef}
          data-insert-drop-id={makeInsertDropId(columnId, insertIndex)}
          className={clsx("pointer-events-none absolute inset-x-0", dragHitAreaClass)}
        />
        {showTrelloStylePlaceholder ? (
          <div
            aria-hidden="true"
            className={clsx(
              "pointer-events-none absolute border",
              placeholderInsetClass,
              isDarkMode
                ? "border-white/10 bg-white/[0.03]"
                : "border-slate-300/80 bg-slate-100/80",
            )}
          />
        ) : null}
        {/*
        Divider-only drag cue kept here in comments in case we want to revert away from the
        Trello-style placeholder slot again after testing this direction.
        {showExpandedDropTarget ? (
          <div
            aria-hidden="true"
            className={clsx(
              "pointer-events-none absolute inset-x-4 top-1/2 h-0 -translate-y-1/2 border-t-2 border-dashed",
              isDarkMode
                ? "border-slate-400/65"
                : "border-slate-400/70",
            )}
          />
        ) : null}
        */}
        {rowContent ?? desktopSpacingPlaceholder}
      </div>
    );
  }

  return (
    <button
      data-mobile-inline-add-root="true"
      className={clsx(
        "group relative z-[15] flex w-full shrink-0 appearance-none items-center justify-center gap-3 overflow-visible transition-[height,opacity] duration-300 [transition-timing-function:cubic-bezier(0.22,1,0.36,1)] hover:opacity-100 focus:opacity-100 focus:outline-none",
        isDarkMode ? "text-slate-300" : "text-slate-400",
        isDragMode
          ? isGapSuppressed
            ? "pointer-events-none h-0 opacity-0"
            : showTrelloStylePlaceholder
              ? `${placeholderHeightClass} opacity-100`
              : "h-0 opacity-100"
          : alwaysVisible
            ? isMobileViewport
              ? `${alwaysVisibleRowHeightClass} opacity-100`
              : `${alwaysVisibleRowHeightClass} opacity-0`
            : isMobileViewport
              ? `${restingRowHeightClass} opacity-100`
              : desktopRestingClass,
        isOver && "opacity-100",
      )}
      onClick={handleClick}
      type="button"
      aria-label="Add game here"
    >
      <div
        ref={setNodeRef}
        data-insert-drop-id={makeInsertDropId(columnId, insertIndex)}
        className={clsx("pointer-events-none absolute inset-x-0", dragHitAreaClass)}
      />
      {showTrelloStylePlaceholder ? (
        <div
          aria-hidden="true"
          className={clsx(
            "pointer-events-none absolute border",
            placeholderInsetClass,
            isDarkMode
              ? "border-white/10 bg-white/[0.03]"
              : "border-slate-300/80 bg-slate-100/80",
          )}
        />
      ) : null}
      {/*
      Divider-only drag cue kept here in comments in case we want to revert away from the
      Trello-style placeholder slot again after testing this direction.
      {showExpandedDropTarget ? (
        <div
          aria-hidden="true"
          className={clsx(
            "pointer-events-none absolute inset-x-4 top-1/2 h-0 -translate-y-1/2 border-t-2 border-dashed",
            isDarkMode
              ? "border-slate-400/65"
              : "border-slate-400/70",
          )}
        />
      ) : null}
      */}
      {rowContent}
    </button>
  );
}

function SortableCard({
  card,
  collapseCards,
  isDarkMode,
  showSeries,
  showArtwork,
  showTierHighlights,
  frontFieldDefinitions,
  rankBadge,
  secondaryRankBadge,
  onEdit,
  forceSquare = false,
  compactImageOnly = false,
  hideTextOverlay = false,
  cardAspectRatio = "landscape",
  mobileArtworkVariant,
  containerClassName,
  clickToEdit = false,
  collapseSizeWhenDragging = false,
  preserveSpaceWhenDragging = true,
  freezeLayoutWhileDragging = false,
}: {
  card: CardEntry;
  collapseCards: boolean;
  isDarkMode: boolean;
  showSeries: boolean;
  showArtwork: boolean;
  showTierHighlights: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  rankBadge: RankBadge | null;
  secondaryRankBadge?: RankBadge | null;
  onEdit: () => void;
  forceSquare?: boolean;
  compactImageOnly?: boolean;
  hideTextOverlay?: boolean;
  cardAspectRatio?: "portrait" | "square" | "landscape";
  mobileArtworkVariant?: "board" | "tier-list";
  containerClassName?: string;
  clickToEdit?: boolean;
  collapseSizeWhenDragging?: boolean;
  preserveSpaceWhenDragging?: boolean;
  freezeLayoutWhileDragging?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({
      id: card.entryId,
      animateLayoutChanges: (args) => {
        if (args.isDragging) {
          return false;
        }

        return defaultAnimateLayoutChanges(args);
      },
    });

  return (
      <div
        ref={setNodeRef}
        className={clsx(
          "relative",
          containerClassName,
        isDragging &&
          (collapseSizeWhenDragging
            ? "z-20 h-0 w-0 overflow-hidden opacity-0 pointer-events-none"
            : preserveSpaceWhenDragging
              ? "z-20 opacity-0 pointer-events-none"
              : "z-20 h-0 overflow-hidden opacity-0 pointer-events-none"),
      )}
      style={{
        transform:
          freezeLayoutWhileDragging && !isDragging
            ? undefined
            : CSS.Transform.toString(transform),
        transition:
          freezeLayoutWhileDragging && !isDragging
            ? undefined
            : isDragging
            ? undefined
            : (transition ?? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"),
        willChange: "transform",
      }}
      >
        <CardTile
        card={card}
        collapseCards={collapseCards}
        isDarkMode={isDarkMode}
        showSeries={showSeries}
        showArtwork={showArtwork}
        showTierHighlights={showTierHighlights}
        frontFieldDefinitions={frontFieldDefinitions}
        rankBadge={rankBadge}
        secondaryRankBadge={secondaryRankBadge}
        isDragging={isDragging}
        forceSquare={forceSquare}
        compactImageOnly={compactImageOnly}
        hideTextOverlay={hideTextOverlay}
        cardAspectRatio={cardAspectRatio}
        mobileArtworkVariant={mobileArtworkVariant}
        clickToEdit={clickToEdit}
        dragProps={{ ...attributes, ...listeners }}
          onEdit={onEdit}
        />
      </div>
  );
}

function DraggableCard({
  card,
  columnId,
  sourceIndex,
  collapseCards,
  isDarkMode,
  showSeries,
  showArtwork,
  showTierHighlights,
  frontFieldDefinitions,
  rankBadge,
  secondaryRankBadge,
  onEdit,
  onStartDrag,
  suppressClickUntil,
  forceSquare = false,
  compactImageOnly = false,
  hideTextOverlay = false,
  cardAspectRatio = "landscape",
  mobileArtworkVariant,
  clickToEdit = false,
}: {
  card: CardEntry;
  columnId: string;
  sourceIndex: number;
  collapseCards: boolean;
  isDarkMode: boolean;
  showSeries: boolean;
  showArtwork: boolean;
  showTierHighlights: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  rankBadge: RankBadge | null;
  secondaryRankBadge?: RankBadge | null;
  onEdit: () => void;
  onStartDrag: (
    entryId: string,
    columnId: string,
    sourceIndex: number,
    event: React.PointerEvent<HTMLElement>,
  ) => void;
  suppressClickUntil: number;
  forceSquare?: boolean;
  compactImageOnly?: boolean;
  hideTextOverlay?: boolean;
  cardAspectRatio?: "portrait" | "square" | "landscape";
  mobileArtworkVariant?: "board" | "tier-list";
  clickToEdit?: boolean;
}) {
  const isDragging = false;

  return (
    <div
      className={clsx(
        "relative",
        // Mobile board cards: 16:9 at ~81.5% of the column width keeps the
        // current ~147px height while making the card visibly narrower.
        mobileArtworkVariant === "board" && !collapseCards && "mx-auto w-[81.5%]",
      )}
      onClickCapture={(event) => {
        if (window.performance.now() < suppressClickUntil) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <CardTile
        card={card}
        collapseCards={collapseCards}
        isDarkMode={isDarkMode}
        showSeries={showSeries}
        showArtwork={showArtwork}
        showTierHighlights={showTierHighlights}
        frontFieldDefinitions={frontFieldDefinitions}
        rankBadge={rankBadge}
        secondaryRankBadge={secondaryRankBadge}
        isDragging={isDragging}
        forceSquare={forceSquare}
        compactImageOnly={compactImageOnly}
        hideTextOverlay={hideTextOverlay}
        cardAspectRatio={cardAspectRatio}
        mobileArtworkVariant={mobileArtworkVariant}
        clickToEdit={clickToEdit}
        dragProps={{
          onPointerDown: (event) => onStartDrag(card.entryId, columnId, sourceIndex, event),
        }}
        onEdit={onEdit}
      />
    </div>
  );
}

function CardTile({
  card,
  collapseCards,
  isDarkMode,
  showSeries,
  showArtwork,
  showTierHighlights,
  frontFieldDefinitions,
  rankBadge,
  secondaryRankBadge,
  dragProps,
  isDragging = false,
  onEdit,
  clickToEdit = false,
  forceSquare = false,
  compactImageOnly = false,
  hideTextOverlay = false,
  cardAspectRatio = "landscape",
  mobileArtworkVariant,
  showDragCursor = true,
  allowOuterButtonClick = false,
  fillQuizRowOnMobile = false,
}: {
  card: CardEntry;
  collapseCards: boolean;
  isDarkMode: boolean;
  showSeries: boolean;
  showArtwork: boolean;
  showTierHighlights: boolean;
  frontFieldDefinitions: BoardFieldDefinition[];
  rankBadge: RankBadge | null;
  secondaryRankBadge?: RankBadge | null;
  dragProps?: React.HTMLAttributes<HTMLElement>;
  isDragging?: boolean;
  onEdit?: () => void;
  clickToEdit?: boolean;
  forceSquare?: boolean;
  compactImageOnly?: boolean;
  hideTextOverlay?: boolean;
  cardAspectRatio?: "portrait" | "square" | "landscape";
  mobileArtworkVariant?: "board" | "tier-list";
  showDragCursor?: boolean;
  allowOuterButtonClick?: boolean;
  fillQuizRowOnMobile?: boolean;
}) {
  const tierKey = showTierHighlights ? getTierKey(rankBadge?.value ?? null) : null;
  const { displayTitle, displaySeries } = getDisplayCardText(card.title, card.series, showSeries);
  const selectedImageUrl =
    mobileArtworkVariant === "board"
      ? card.imageUrl?.trim() || ""
      : mobileArtworkVariant === "tier-list"
        ? card.mobileTierListImageUrl?.trim() || card.imageUrl?.trim() || ""
        : card.imageUrl?.trim() || "";
  const allowDriveArtwork = useContext(DriveArtworkContext);
  const imageSource = showArtwork ? getArtworkDisplayUrl(selectedImageUrl, allowDriveArtwork) : "";
  const [failedImageSource, setFailedImageSource] = useState("");
  const hasArtwork = Boolean(imageSource) && failedImageSource !== imageSource;
  const isPortraitOverlay = !compactImageOnly && !hideTextOverlay && cardAspectRatio === "portrait";
  const shouldPrioritizeImage =
    !isDragging && (rankBadge?.value ?? secondaryRankBadge?.value ?? Number.POSITIVE_INFINITY) <= 2;
  const frontChips = frontFieldDefinitions
    .filter((field) => field.showOnCardFront && field.visible && !field.builtInKey)
    .map((field) => ({
      id: field.id,
      label: field.label,
      showLabel: field.showLabelOnCardFront ?? true,
      value:
        field.type === "date"
          ? formatDateFieldValue(
              card.customFieldValues?.[field.id] ?? "",
              field.dateFormat ?? DEFAULT_DATE_FIELD_FORMAT,
            )
          : card.customFieldValues?.[field.id]?.trim() ?? "",
    }))
    .filter((field) => field.value.length > 0);
  const [showCollapsedActions, setShowCollapsedActions] = useState(false);
  const [showHoverActions, setShowHoverActions] = useState(false);
  const [loadedImageSource, setLoadedImageSource] = useState("");
  const cardRef = useRef<HTMLElement | null>(null);
  const touchRevealPendingRef = useRef(false);
  const wasDraggingRef = useRef(false);
  const tierBorderClass =
    tierKey === "top10"
      ? "border-amber-300/80"
      : tierKey === "top15"
        ? "border-cyan-300/80"
        : tierKey === "top20"
          ? "border-fuchsia-300/80"
          : tierKey === "top30"
            ? "border-emerald-300/80"
            : "border-white/10";
  const collapsedTierSurfaceClass =
    tierKey === "top10"
      ? "bg-amber-300 text-amber-950"
      : tierKey === "top15"
        ? "bg-cyan-300 text-cyan-950"
        : tierKey === "top20"
          ? "bg-fuchsia-300 text-fuchsia-950"
          : tierKey === "top30"
            ? "bg-emerald-300 text-emerald-950"
          : "bg-slate-50 text-slate-950";
  const collapsedRankClass =
    "bg-white text-slate-950";
  const collapsedTitleClass = "text-slate-950";
  const collapsedSeriesClass = "text-slate-700";
  const noArtworkSurfaceStyle = { backgroundColor: isDarkMode ? "#0f172a" : "#fff7f0" };

  useEffect(() => {
    if (!collapseCards || !showCollapsedActions) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!cardRef.current?.contains(event.target as Node)) {
        setShowCollapsedActions(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [collapseCards, showCollapsedActions]);

  useEffect(() => {
    if (collapseCards || !showHoverActions) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) {
        setShowHoverActions(false);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [collapseCards, showHoverActions]);

  useEffect(() => {
    if (isDragging) {
      wasDraggingRef.current = true;
      return;
    }

    if (wasDraggingRef.current) {
      wasDraggingRef.current = false;
      touchRevealPendingRef.current = false;
      const frame = window.requestAnimationFrame(() => {
        setShowHoverActions(false);
        setShowCollapsedActions(false);
      });

      return () => window.cancelAnimationFrame(frame);
    }
  }, [isDragging]);

  useEffect(() => {
    if (!imageSource) {
      return;
    }

    if (loadedImageSource === imageSource) {
      return;
    }

    const preloader = new Image();
    preloader.decoding = "async";
    preloader.src = imageSource;

    if (preloader.complete) {
      const frame = window.requestAnimationFrame(() => {
        setLoadedImageSource(imageSource);
      });

      return () => window.cancelAnimationFrame(frame);
    }

    const handleLoad = () => setLoadedImageSource(imageSource);
    const handleError = () => setLoadedImageSource(imageSource);

    preloader.addEventListener("load", handleLoad);
    preloader.addEventListener("error", handleError);

    return () => {
      preloader.removeEventListener("load", handleLoad);
      preloader.removeEventListener("error", handleError);
    };
  }, [imageSource, loadedImageSource]);

  return (
    <article
      ref={cardRef}
      data-card-entry-id={card.entryId}
      {...dragProps}
      className={clsx(
        "group relative h-full w-full shrink-0 overflow-visible border",
        showDragCursor && "cursor-grab active:cursor-grabbing",
        clickToEdit && !collapseCards && !showDragCursor && "cursor-pointer",
        collapseCards && collapsedTierSurfaceClass,
        !collapseCards && "bg-slate-900",
        collapseCards ? "border-slate-950" : tierBorderClass,
        isDragging && "shadow-[0_26px_50px_rgba(15,23,42,0.28)]",
        collapseCards ? "rounded-[14px]" : compactImageOnly ? "rounded-[14px]" : "rounded-(--sorta-radius-28)",
      )}
      onPointerDown={(event) => {
        dragProps?.onPointerDown?.(event);
        touchRevealPendingRef.current =
          !allowOuterButtonClick && !collapseCards && event.pointerType === "touch" && !showHoverActions;
      }}
      onClick={(event) => {
        if (allowOuterButtonClick) {
          return;
        }
        event.stopPropagation();
        if (collapseCards) {
          setShowCollapsedActions(true);
        } else if (touchRevealPendingRef.current) {
          touchRevealPendingRef.current = false;
          setShowHoverActions(true);
        } else if (clickToEdit && onEdit) {
          onEdit();
        }
      }}
      onPointerEnter={() => {
        if (!collapseCards) {
          setShowHoverActions(true);
        }
      }}
      onPointerLeave={(event) => {
        if (!collapseCards && event.pointerType !== "touch") {
          setShowHoverActions(false);
        }
      }}
      onFocus={() => {
        if (!collapseCards) {
          setShowHoverActions(true);
        }
      }}
      onBlur={() => {
        if (!collapseCards) {
          setShowHoverActions(false);
        }
      }}
      style={{
        contentVisibility: "auto",
        containIntrinsicSize: collapseCards ? "54px" : mobileArtworkVariant === "board" ? "150px" : "180px",
        touchAction: isDragging ? "none" : "manipulation",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }}
    >
        <div
          className={clsx(
            "relative h-full overflow-hidden bg-center",
            collapseCards ? collapsedTierSurfaceClass : "bg-slate-900",
            collapseCards
              ? "min-h-[52px]"
              : compactImageOnly
                ? "aspect-[2/3]"
                : forceSquare || cardAspectRatio === "square"
                  ? "aspect-square"
                  : cardAspectRatio === "portrait"
                    ? "aspect-[2/3]"
                    : mobileArtworkVariant === "board"
                      ? "aspect-video"
                      : "aspect-[1.9/1] sm:aspect-video",
            fillQuizRowOnMobile && "max-md:aspect-auto max-md:min-h-0",
            collapseCards ? "rounded-[14px]" : compactImageOnly ? "rounded-[14px]" : "rounded-(--sorta-radius-28)",
          )}
        style={
          collapseCards
            ? undefined
            : !hasArtwork
            ? noArtworkSurfaceStyle
            : { backgroundColor: "#0f172a" }
        }
      >
        {!collapseCards && hasArtwork ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              alt=""
              className={clsx(
                "absolute inset-0 h-full w-full object-cover transition duration-150",
                loadedImageSource === imageSource ? "scale-100 blur-0 opacity-100" : "scale-[1.02] blur-sm opacity-75",
              )}
              decoding={shouldPrioritizeImage ? "sync" : "async"}
              fetchPriority={shouldPrioritizeImage ? "high" : "auto"}
              loading={shouldPrioritizeImage ? "eager" : "lazy"}
              onLoad={() => setLoadedImageSource(imageSource)}
              onError={() => setFailedImageSource(imageSource)}
              src={imageSource}
            />
            <div
              className={clsx(
                "absolute inset-0 bg-slate-900/40 transition duration-150",
                loadedImageSource === imageSource ? "opacity-0" : "opacity-100",
              )}
            />
          </>
        ) : null}
        {!collapseCards && !compactImageOnly && !hideTextOverlay && hasArtwork ? (
          <div
            className={clsx(
              "absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950 via-slate-950/38 to-transparent",
              isPortraitOverlay ? "h-[74%]" : "h-[64%]",
            )}
          />
        ) : null}

        {!collapseCards && !compactImageOnly && !hideTextOverlay ? (
        <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2">
          {rankBadge ? (
            <div
              className={clsx(
                "rounded-full px-3 py-1 text-xs font-black",
                collapseCards
                  ? collapsedRankClass
                  : tierKey === "top10"
                  ? "bg-amber-300 text-amber-950"
                  : tierKey === "top15"
                    ? "bg-cyan-300 text-cyan-950"
                    : tierKey === "top20"
                      ? "bg-fuchsia-300 text-fuchsia-950"
                      : tierKey === "top30"
                        ? "bg-emerald-300 text-emerald-950"
                      : "bg-white text-slate-950",
              )}
            >
              {rankBadge.label ? `${rankBadge.label} ${rankBadge.value}` : `${rankBadge.value}`}
            </div>
          ) : null}
          {secondaryRankBadge ? (
            <div className="rounded-full bg-slate-950/75 px-3 py-1 text-xs font-black text-white backdrop-blur">
              {`${secondaryRankBadge.label} ${secondaryRankBadge.value}`}
            </div>
          ) : null}
          {card.upNext ? (
            <div aria-label="Up Next" className="rounded-full bg-violet-300 p-1.5 text-violet-950" title="Up Next">
              <Clock className="h-3.5 w-3.5" />
            </div>
          ) : null}
        </div>
        ) : null}

        {collapseCards ? (
          <div className="absolute inset-0 px-3 py-2">
            <div className="flex h-full items-center pr-11">
              <div className="grid min-w-0 flex-1 grid-cols-[2.75rem_minmax(0,1fr)] items-center">
                <div className="flex h-7 w-11 items-center justify-center">
                  {rankBadge ? (
                    <div className={clsx("flex h-7 w-7 items-center justify-center rounded-full text-[12px] font-black leading-none", collapsedRankClass)}>
                      {rankBadge.value}
                    </div>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 text-center">
                  {displaySeries ? (
                    <p className={clsx("mt-0.5 line-clamp-1 text-[10px] font-semibold leading-none", collapsedSeriesClass)}>
                      {displaySeries}
                    </p>
                  ) : null}
                  <h3
                    className={clsx(
                      "line-clamp-2 text-[13px] font-bold leading-[1.05]",
                      displaySeries ? "mt-1" : "",
                      collapsedTitleClass,
                    )}
                  >
                    {displayTitle}
                  </h3>
                </div>
              </div>
            </div>
          </div>
        ) : compactImageOnly || hideTextOverlay ? null : hasArtwork ? (
          <div className={clsx("absolute left-0 right-0 bottom-0", isPortraitOverlay ? "p-2.5" : "p-2.5 sm:p-4")}>
            {displaySeries ? (
              <p
                className={clsx(
                  "truncate font-semibold uppercase text-white",
                  isPortraitOverlay ? "mb-0.5 text-[9px] tracking-[0.14em]" : "mb-1 text-[11px] tracking-[0.18em]",
                )}
              >
                {displaySeries}
              </p>
            ) : null}
            <h3
              className={clsx(
                "font-bold text-white",
                fillQuizRowOnMobile && "max-md:line-clamp-2",
                isPortraitOverlay
                  ? "line-clamp-3 text-[13px] leading-[1.05]"
                  : forceSquare
                    ? "mt-0.5 text-base sm:text-lg"
                    : "text-lg sm:text-xl",
              )}
            >
              {displayTitle}
            </h3>
            {card.notes && !isPortraitOverlay ? (
              <p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-200">{card.notes}</p>
            ) : null}
          </div>
        ) : (
          <div className="absolute inset-0 p-4">
            <div className="relative min-h-full">
              <div className="absolute inset-0 flex items-center justify-center text-center">
                <div className="max-w-full px-2">
                  <h3 className={clsx("line-clamp-3 text-2xl font-bold", isDarkMode ? "text-white" : "text-slate-950")}>
                    {displayTitle}
                  </h3>
                </div>
              </div>
              {displaySeries || card.notes ? (
                <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    {displaySeries ? (
                      <p className={clsx("truncate text-xs font-semibold uppercase tracking-[0.18em]", isDarkMode ? "text-white" : "text-slate-700")}>
                        {displaySeries}
                      </p>
                    ) : null}
                  </div>
                  {card.notes ? (
                    <p className={clsx("line-clamp-2 max-w-[45%] text-right text-sm leading-5", isDarkMode ? "text-slate-300" : "text-slate-600")}>
                      {card.notes}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {!collapseCards && !compactImageOnly && (frontChips.length > 0 || card.mirroredFromEntryId) ? (
          <div className="absolute right-3 top-3 z-10 flex max-w-[58%] flex-row-reverse items-center gap-2 overflow-hidden">
            {card.mirroredFromEntryId ? (
              <div
                className="shrink-0 rounded-full bg-slate-950/75 p-2 text-white backdrop-blur"
                aria-label="Mirrored card"
                title="Mirrored card"
              >
                <Link2 className="h-4 w-4" />
              </div>
            ) : null}
            {frontChips.map((field) => (
              <span
                key={field.id}
                className="max-w-[9rem] shrink truncate rounded-full bg-slate-950/78 px-2.5 py-1 text-[11px] font-semibold text-slate-200 backdrop-blur"
                title={field.showLabel ? `${field.label}: ${field.value}` : field.value}
              >
                {field.showLabel ? `${field.label}: ${field.value}` : field.value}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className={clsx(
        collapseCards
          ? "absolute inset-x-0 top-1/2 z-[650] flex -translate-y-1/2 items-center justify-center gap-3 opacity-0 transition duration-150"
          : "absolute right-3 z-[650] flex flex-col items-end gap-2 transition duration-150",
        collapseCards
          ? showCollapsedActions && "opacity-100"
          : showHoverActions
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none",
        !collapseCards &&
          (frontChips.length > 0 || card.mirroredFromEntryId
            ? "top-14"
            : "top-3"),
      )}>
        {onEdit ? (
          <div className="group/edit relative z-[700]">
            <button
              className="rounded-full bg-slate-950/85 p-2 text-white backdrop-blur transition hover:bg-slate-950"
              onClick={(event) => {
                event.stopPropagation();
                onEdit();
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                setShowHoverActions(true);
              }}
              onPointerEnter={() => setShowHoverActions(true)}
              onFocus={() => setShowHoverActions(true)}
              type="button"
              aria-label={`Edit ${card.title}`}
            >
              <Edit3 className="h-4 w-4" />
            </button>
            <HoverTooltip isDarkMode={true} label="Edit" scope="edit" placement="bottom" />
          </div>
        ) : null}
      </div>
    </article>
  );
}
