// src/AdminPrepPanel.test.jsx
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import AdminPrepPanel from "./AdminPrepPanel.jsx";

function makeProps(overrides = {}) {
  return {
    planJson: "",
    error: "",
    onPlanJsonChange: vi.fn(),
    onLoadPlan: vi.fn(),

    dayPlanTarget: "today",
    dayPlanDate: "2025-12-14",
    onDayPlanTargetChange: vi.fn(),

    importPreviewCount: 0,
    importMode: "merge",
    onImportModeChange: vi.fn(),
    onBackupFileChange: vi.fn(),
    onImportSubmit: vi.fn(),

    onDownloadJson: vi.fn(),
    onDownloadLatestJson: vi.fn(),

    ...overrides,
  };
}

describe("AdminPrepPanel", () => {
  it("only exposes experimental sessions when explicitly enabled", () => {
    const onOpenSessionV2 = vi.fn();
    const props = makeProps({ showSessionV2: false, onOpenSessionV2, onDownloadSessionData: vi.fn() });
    const { rerender } = render(<AdminPrepPanel {...props} />);
    expect(screen.queryByRole("button", { name: /experimentellen sitzungseditor öffnen/i })).not.toBeInTheDocument();
    rerender(<AdminPrepPanel {...props} showSessionV2 />);
    fireEvent.change(screen.getByLabelText("Datum für Sitzungstest"), { target: { value: "2026-03-10" } });
    fireEvent.click(screen.getByRole("button", { name: /experimentellen sitzungseditor öffnen/i }));
    expect(onOpenSessionV2).toHaveBeenCalledWith("2026-03-10");
    fireEvent.click(screen.getByRole("button", { name: /sitzungsdaten exportieren/i }));
    expect(props.onDownloadSessionData).toHaveBeenCalledTimes(1);
  });

  it("ruft Download-Handler auf", () => {
    const props = makeProps();
    render(<AdminPrepPanel {...props} />);

    fireEvent.click(
      screen.getByRole("button", { name: /alle einträge herunterladen/i })
    );
    expect(props.onDownloadJson).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /nur neuesten eintrag herunterladen/i })
    );
    expect(props.onDownloadLatestJson).toHaveBeenCalledTimes(1);
  });

  it("setzt planJson per onPlanJsonChange und laedt Plan per onLoadPlan", () => {
    const props = makeProps({ error: "boom" });
    render(<AdminPrepPanel {...props} />);

    const textarea = screen.getByPlaceholderText(/day_plan v1 json/i);
    fireEvent.change(textarea, { target: { value: '{"version":"DAY_PLAN v1"}' } });

    expect(props.onPlanJsonChange).toHaveBeenCalledTimes(1);
    expect(props.onPlanJsonChange).toHaveBeenCalledWith('{"version":"DAY_PLAN v1"}');

    fireEvent.click(screen.getByRole("button", { name: /plan laden/i }));
    expect(props.onLoadPlan).toHaveBeenCalledTimes(1);

    expect(screen.getByText(/boom/i)).toBeInTheDocument();
  });

  it("lädt gespeichertes JSON über den gewählten Tag", () => {
    const onFetchSavedDayPlan = vi.fn();
    render(<AdminPrepPanel {...makeProps({ onFetchSavedDayPlan })} />);
    fireEvent.click(screen.getByRole("button", { name: /gespeicherten tagesplan holen/i }));
    expect(onFetchSavedDayPlan).toHaveBeenCalledTimes(1);
  });

  it("wechselt dayPlanTarget via Radio und ruft onDayPlanTargetChange", () => {
    const props = makeProps({ dayPlanTarget: "today" });
    render(<AdminPrepPanel {...props} />);

    fireEvent.click(screen.getByLabelText(/morgen/i));
    expect(props.onDayPlanTargetChange).toHaveBeenCalledWith("tomorrow");
  });

  it("zeigt das gewählte Datum", () => {
    const props = makeProps({ dayPlanDate: "2025-12-15" });
    render(<AdminPrepPanel {...props} />);

    expect(screen.getByText(/datum:\s*2025-12-15/i)).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /plan vom coach/i })).not.toBeInTheDocument();
  });

  it("deaktiviert die Auswahl während ein gespeicherter Plan geladen wird", () => {
    const props = makeProps({ isSavedPlanLoading: true });
    render(<AdminPrepPanel {...props} />);

    expect(screen.getByLabelText(/heute/i)).toBeDisabled();
    expect(screen.getByLabelText(/morgen/i)).toBeDisabled();

    const btn = screen.getByRole("button", { name: /tagesplan wird geladen/i });
    expect(btn).toBeDisabled();
  });

  it("Import-Button ist disabled wenn importPreviewCount 0, enabled sonst und ruft onImportSubmit", () => {
    const onImportSubmit = vi.fn();

    const props0 = makeProps({ importPreviewCount: 0, onImportSubmit });
    const { rerender } = render(<AdminPrepPanel {...props0} />);

    const btn0 = screen.getByRole("button", { name: /import starten/i });
    expect(btn0).toBeDisabled();

    const props1 = makeProps({ importPreviewCount: 3, onImportSubmit });
    rerender(<AdminPrepPanel {...props1} />);

    const btn1 = screen.getByRole("button", { name: /import starten/i });
    expect(btn1).not.toBeDisabled();

    fireEvent.click(btn1);
    expect(onImportSubmit).toHaveBeenCalledTimes(1);
  });

  it("aendert Import-Mode und ruft onImportModeChange", () => {
    const onImportModeChange = vi.fn();
    const props = makeProps({ importMode: "merge", onImportModeChange });
    render(<AdminPrepPanel {...props} />);

    // Label ist aktuell nicht verknuepft, daher via role
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "replace" } });

    expect(onImportModeChange).toHaveBeenCalledWith("replace");
  });

  it("ruft onBackupFileChange wenn Datei ausgewaehlt wird", () => {
    const onBackupFileChange = vi.fn();
    const props = makeProps({ onBackupFileChange });
    const { container } = render(<AdminPrepPanel {...props} />);

    // Label ist aktuell nicht verknuepft -> stabil ueber selector greifen
    const input = container.querySelector(
      'input[type="file"][accept="application/json"]'
    );
    expect(input).toBeTruthy();

    const file = new File([JSON.stringify({ items: [] })], "backup.json", {
      type: "application/json",
    });

    fireEvent.change(input, { target: { files: [file] } });
    expect(onBackupFileChange).toHaveBeenCalledTimes(1);
  });
});
