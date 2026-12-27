// src/hooks/useActualsHistory.js
import { useState, useCallback } from "react";
import { validateTimelinePage } from "../helpers/sessionTimeline.js";

export function useActualsHistory({ getJson, pageSize = 30 }) {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({
    limit: pageSize,
    offset: 0,
    total: 0,
    hasMore: true,
    nextOffset: 0,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadInitial = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = validateTimelinePage(await getJson(`/v2/sessions/timeline?kind=actual&limit=${pageSize}&offset=0`),
        "actual", 0, pageSize);

      if (!res || !Array.isArray(res.items)) {
        console.error("Unerwartete Antwort von /api/actuals:", res);
        throw new Error("Backend hat kein items-Array geliefert.");
      }

      setItems(res.items.filter((item) => item.source === "legacy").map((item) => ({
        id: item.legacy_id, date: item.date, data: item.data, revision: item.revision,
      })));
      setPagination(
        res.pagination || {
          limit: pageSize,
          offset: 0,
          total: res.items.length,
          hasMore: false,
          nextOffset: null,
        }
      );
    } catch (err) {
      console.error("Fehler in useActualsHistory.loadInitial:", err);
      setError(err);
    } finally {
      setIsLoading(false);
    }
  }, [getJson, pageSize]);

  const loadMore = useCallback(async () => {
    if (isLoading) return;
    if (!pagination.hasMore || pagination.nextOffset == null) return;

    setIsLoading(true);
    setError(null);
    try {
      const res = validateTimelinePage(await getJson(
        `/v2/sessions/timeline?kind=actual&limit=${pageSize}&offset=${pagination.nextOffset}`
      ), "actual", pagination.nextOffset, pageSize);

      if (!res || !Array.isArray(res.items)) {
        console.error("Unerwartete Antwort von /api/actuals (loadMore):", res);
        throw new Error("Backend hat kein items-Array geliefert.");
      }

      setItems((prev) => [...prev, ...res.items.filter((item) => item.source === "legacy").map((item) => ({
        id: item.legacy_id, date: item.date, data: item.data, revision: item.revision,
      }))]);
      setPagination(
        res.pagination || {
          ...pagination,
          hasMore: false,
          nextOffset: null,
        }
      );
    } catch (err) {
      console.error("Fehler in useActualsHistory.loadMore:", err);
      setError(err);
    } finally {
      setIsLoading(false);
    }
  }, [getJson, pageSize, pagination, isLoading]);

  const removeItem = useCallback((id) => {
    setItems((prev) => prev.filter((entry) => entry.id !== id));
    setPagination((prev) =>
      prev
        ? {
            ...prev,
            total: Math.max(0, prev.total - 1),
          }
        : prev
    );
  }, []);

  return {
    items,
    isLoading,
    error,
    hasMore: pagination.hasMore,
    pagination,
    loadInitial,
    loadMore,
    removeItem
  };
}
