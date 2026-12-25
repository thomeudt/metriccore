import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import HistoryView from "./HistoryView.jsx";

// DailyCard mocken, damit der Test nicht vom Card-Markup abhaengt
vi.mock("./DailyCard.jsx", () => ({
  default: ({ entry, onEdit, onDelete }) => (
    <div data-testid="daily-card">
      <span>{entry.data.date}</span>
      <button onClick={() => onEdit(entry)}>Bearbeiten</button>
      <button onClick={() => onDelete(entry)}>Löschen</button>
    </div>
  ),
}));

function makeEntry(id, date) {
  return { id, data: { date } };
}

describe("HistoryView", () => {
  it("lädt den heutigen Plan unabhängig von den Ist-Daten und öffnet ihn zur Erfassung", async () => {
    const date = "2026-12-20";
    const plan = { date, version: "DAY_PLAN v1", gym: { planned: true, session_type: "Lower B" } };
    const getJson = vi.fn().mockResolvedValue({ plan });
    const onStartFromSavedPlan = vi.fn();
    const props = { planDate: date, getJson, onStartFromSavedPlan, historyHasMore: false };
    const { rerender } = render(<HistoryView {...props} historyItems={[]} />);

    expect(await screen.findByText("Geplant")).toBeInTheDocument();
    expect(getJson).toHaveBeenCalledWith(`/daily-plans/${date}`);
    expect(screen.queryByTestId("daily-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ist-Daten erfassen" }));
    expect(onStartFromSavedPlan).toHaveBeenCalledWith(plan, undefined);

    const morningEntry = { id: 1, data: { date, sleep_h: 8, morning_check: { energy: "fit" } } };
    rerender(<HistoryView {...props} historyItems={[morningEntry]} />);
    expect(screen.getByText("Geplant")).toBeInTheDocument();
    expect(screen.getByTestId("daily-card")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ist-Daten erfassen" }));
    expect(onStartFromSavedPlan).toHaveBeenLastCalledWith(plan, morningEntry);
    fireEvent.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(onStartFromSavedPlan).toHaveBeenLastCalledWith(plan, morningEntry, true);
    const doneEntry = { id: 1, data: { date, gym: { done: true } } };
    rerender(<HistoryView {...props} historyItems={[doneEntry]} />);
    expect(screen.queryByText("Geplant")).toBeNull();
  });

  it("zeigt einen gespeicherten Ruhetag", async () => {
    const date = "2026-12-20";
    const plan = { date, version: "DAY_PLAN v1", gym: { planned: false }, ride: { planned: false } };
    render(<HistoryView planDate={date} getJson={vi.fn().mockResolvedValue({ plan })}
      historyItems={[]} onStartFromSavedPlan={vi.fn()} />);
    expect(await screen.findByText("Ruhetag")).toBeInTheDocument();
  });

  it("rendert Cards fuer Eintraege", () => {
    render(
      <HistoryView
        historyItems={[makeEntry(1, "2025-12-01"), makeEntry(2, "2025-12-02")]}
        historyLoading={false}
        historyError={null}
        historyHasMore={false}
        onLoadMore={() => {}}
        onEditEntry={() => {}}
        onDeleteEntry={() => {}}
      />
    );

    expect(screen.getByText("2025-12-01")).toBeInTheDocument();
    expect(screen.getByText("2025-12-02")).toBeInTheDocument();
  });

  it("zeigt 'Ältere Tage laden' nur wenn hasMore und nicht loading", () => {
    const onLoadMore = vi.fn();

    const { rerender } = render(
      <HistoryView
        historyItems={[makeEntry(1, "2025-12-01")]}
        historyLoading={false}
        historyError={null}
        historyHasMore={true}
        onLoadMore={onLoadMore}
        onEditEntry={() => {}}
        onDeleteEntry={() => {}}
      />
    );

    const btn = screen.getByRole("button", { name: /ältere tage laden/i });
    fireEvent.click(btn);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // loading -> button weg
    rerender(
      <HistoryView
        historyItems={[makeEntry(1, "2025-12-01")]}
        historyLoading={true}
        historyError={null}
        historyHasMore={true}
        onLoadMore={onLoadMore}
        onEditEntry={() => {}}
        onDeleteEntry={() => {}}
      />
    );

    expect(
      screen.queryByRole("button", { name: /ältere tage laden/i })
    ).toBeNull();
  });

  it("ruft onEditEntry und onDeleteEntry via Card-Buttons auf", () => {
    const onEditEntry = vi.fn();
    const onDeleteEntry = vi.fn();
    const entry = makeEntry(7, "2025-12-07");

    render(
      <HistoryView
        historyItems={[entry]}
        historyLoading={false}
        historyError={null}
        historyHasMore={false}
        onLoadMore={() => {}}
        onEditEntry={onEditEntry}
        onDeleteEntry={onDeleteEntry}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(onEditEntry).toHaveBeenCalledWith(entry);

    fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
    expect(onDeleteEntry).toHaveBeenCalledWith(entry);
  });
});
