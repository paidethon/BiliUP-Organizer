import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { FlagValue, SortValue } from "./Toolbar";

export type DisplayMode = "paged" | "all";
export type PageSizeValue = 50 | 100 | 200;
export type OrderValue = "asc" | "desc";

const MODE_KEY = "biliup.followings.displayMode";
const SIZE_KEY = "biliup.followings.pageSize";

const FLAGS: readonly string[] = ["", "stale", "unwatched", "never", "missing", "important"];
const SORTS: readonly string[] = ["followed", "name", "last_video", "last_watched"];
const SIZES: readonly string[] = ["50", "100", "200"];

export interface FollowingsView {
  q: string;
  groupId: string;
  flag: FlagValue;
  status: string;
  tagId: string;
  sort: SortValue;
  order: OrderValue;
  mode: DisplayMode;
  pageSize: PageSizeValue;
  page: number;
}

const DEFAULT_VIEW: FollowingsView = {
  q: "",
  groupId: "",
  flag: "",
  status: "",
  tagId: "",
  sort: "last_video",
  order: "desc",
  mode: "paged",
  pageSize: 50,
  page: 1,
};

function readStored(key: string, allowed: readonly string[], fallback: string): string {
  try {
    const value = window.localStorage.getItem(key);
    return value != null && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function fromSearchParams(params: URLSearchParams): FollowingsView {
  const urlMode = params.get("mode");
  const urlSize = params.get("size");
  const flag = params.get("flag") ?? "";
  const sort = params.get("sort") ?? "";
  const order = params.get("order") ?? "";
  const page = Number(params.get("page"));
  return {
    q: (params.get("q") ?? "").trim(),
    groupId: params.get("group") ?? params.get("group_id") ?? "",
    flag: FLAGS.includes(flag) ? (flag as FlagValue) : "",
    status: params.get("status") ?? "",
    tagId: params.get("tag") ?? params.get("tag_id") ?? "",
    sort: SORTS.includes(sort) ? (sort as SortValue) : DEFAULT_VIEW.sort,
    order: order === "asc" ? "asc" : order === "desc" ? "desc" : DEFAULT_VIEW.order,
    mode:
      urlMode === "all" || urlMode === "paged"
        ? urlMode
        : (readStored(MODE_KEY, ["paged", "all"], DEFAULT_VIEW.mode) as DisplayMode),
    pageSize:
      urlSize != null && SIZES.includes(urlSize)
        ? (Number(urlSize) as PageSizeValue)
        : (Number(readStored(SIZE_KEY, SIZES, String(DEFAULT_VIEW.pageSize))) as PageSizeValue),
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

function toSearchParams(view: FollowingsView): URLSearchParams {
  const next = new URLSearchParams();
  if (view.q) next.set("q", view.q);
  if (view.groupId) next.set("group", view.groupId);
  if (view.flag) next.set("flag", view.flag);
  if (view.status) next.set("status", view.status);
  if (view.tagId) next.set("tag", view.tagId);
  if (view.sort !== DEFAULT_VIEW.sort) next.set("sort", view.sort);
  if (view.order !== DEFAULT_VIEW.order) next.set("order", view.order);
  if (view.mode !== DEFAULT_VIEW.mode) next.set("mode", view.mode);
  if (view.pageSize !== DEFAULT_VIEW.pageSize) next.set("size", String(view.pageSize));
  if (view.page !== 1) next.set("page", String(view.page));
  return next;
}

export function useFollowingsUrl() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [qInput, setQInput] = useState(() => searchParams.get("q") ?? "");
  const [view, setView] = useState<FollowingsView>(() => fromSearchParams(searchParams));

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const nextQ = qInput.trim();
      setView((prev) => (prev.q === nextQ ? prev : { ...prev, q: nextQ, page: 1 }));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [qInput]);

  useEffect(() => {
    setSearchParams(toSearchParams(view), { replace: true });
    try {
      window.localStorage.setItem(MODE_KEY, view.mode);
      window.localStorage.setItem(SIZE_KEY, String(view.pageSize));
    } catch {
      // ignore storage errors
    }
  }, [view, setSearchParams]);

  const update = useCallback((partial: Partial<FollowingsView>) => {
    setView((prev) => {
      const next = { ...prev, ...partial };
      const filterChanged =
        next.q !== prev.q ||
        next.groupId !== prev.groupId ||
        next.flag !== prev.flag ||
        next.status !== prev.status ||
        next.tagId !== prev.tagId ||
        next.sort !== prev.sort ||
        next.order !== prev.order ||
        next.mode !== prev.mode;
      if (filterChanged) next.page = 1;
      return next;
    });
  }, []);

  const resetFilters = useCallback(() => {
    setQInput("");
    setView((prev) => ({
      ...prev,
      q: "",
      groupId: "",
      flag: "",
      status: "",
      tagId: "",
      page: 1,
    }));
  }, []);

  return {
    qInput,
    setQInput,
    view,
    resetFilters,
    setGroupId: useCallback((groupId: string) => update({ groupId }), [update]),
    setFlag: useCallback((flag: FlagValue) => update({ flag }), [update]),
    setStatus: useCallback((status: string) => update({ status }), [update]),
    setTagId: useCallback((tagId: string) => update({ tagId }), [update]),
    setSort: useCallback((sort: SortValue) => update({ sort }), [update]),
    setOrder: useCallback((order: OrderValue) => update({ order }), [update]),
    setMode: useCallback((mode: DisplayMode) => update({ mode }), [update]),
    setPageSize: useCallback((pageSize: PageSizeValue) => update({ pageSize }), [update]),
    setPage: useCallback((page: number) => setView((prev) => ({ ...prev, page })), []),
  };
}
