import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ExercisePicker from "./ExercisePicker.jsx";

const catalog = { version: 1, exercises: [{
  id: "lat-pulldown", name: { de: "Latzug", en: "Lat Pulldown" }, aliases: [],
  primary_muscles: ["lats"], equipment: ["machine"], description: "Am Kabel ziehen.",
  variants: [{ id: "neutral-grip", name: { de: "Latzug neutral", en: "Neutral Grip" },
    aliases: [], mechanical_difference: "Neutralgriff", visualization_id: "lat-pulldown-neutral-grip" }],
}] };

it("selects a specific variant but preserves free-text custom names", async () => {
  const onAdd = vi.fn();
  const getJson = vi.fn().mockResolvedValue({ catalog, personal: [] });
  render(<ExercisePicker getJson={getJson} onAdd={onAdd} />);
  expect(getJson).toHaveBeenCalledWith("/exercises");
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "neutral" } });
  fireEvent.click(await screen.findByRole("button", { name: /Latzug neutral/ }));
  fireEvent.click(screen.getByText("Übungsdetails"));
  expect(screen.getByText("Neutralgriff")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(onAdd).toHaveBeenLastCalledWith({
    exercise: "Latzug neutral", exercise_id: "lat-pulldown", variant_id: "neutral-grip",
  });
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "Meine Spezialübung" } });
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(onAdd).toHaveBeenLastCalledWith({ exercise: "Meine Spezialübung" });
});

it("explicitly creates and updates personal settings without overwriting other data", async () => {
  const original = { id: "own", name: "Mein Latzug", exercise_id: "lat-pulldown",
    variant_id: "neutral-grip", equipment_settings: "Sitz 2", notes: "Gerät A", revision: 1 };
  const updated = { ...original, name: "Latzug Studio", equipment_settings: "Sitz 3", revision: 2 };
  const postJson = vi.fn().mockResolvedValue({ exercise: original });
  const putJson = vi.fn().mockResolvedValue({ exercise: updated });
  render(<ExercisePicker getJson={vi.fn().mockResolvedValue({ catalog, personal: [] })} postJson={postJson} putJson={putJson} onAdd={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "neutral" } });
  fireEvent.click(await screen.findByRole("button", { name: /Latzug neutral/ }));
  fireEvent.click(screen.getByText("Als persönliche Übung speichern"));
  fireEvent.change(screen.getByLabelText("Persönlicher Name"), { target: { value: "Mein Latzug" } });
  fireEvent.change(screen.getByLabelText("Geräteeinstellungen"), { target: { value: "Sitz 2" } });
  fireEvent.change(screen.getByLabelText("Notizen"), { target: { value: "Gerät A" } });
  fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(postJson).toHaveBeenCalledWith("/exercises/personal", {
    name: "Mein Latzug", exercise_id: "lat-pulldown", variant_id: "neutral-grip", equipment_settings: "Sitz 2", notes: "Gerät A",
  }));
  await screen.findByText("Persönliche Einstellungen");
  fireEvent.change(screen.getByLabelText("Persönlicher Name"), { target: { value: "Latzug Studio" } });
  fireEvent.change(screen.getByLabelText("Geräteeinstellungen"), { target: { value: "Sitz 3" } });
  fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(putJson).toHaveBeenCalledWith("/exercises/personal/own", {
    name: "Latzug Studio", exercise_id: "lat-pulldown", variant_id: "neutral-grip",
    equipment_settings: "Sitz 3", notes: "Gerät A", revision: 1,
  }));
});

it("keeps free-text logging available when the registry fails", async () => {
  const onAdd = vi.fn();
  render(<ExercisePicker getJson={vi.fn().mockRejectedValue(new Error("offline"))} onAdd={onAdd} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "Freie Übung" } });
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(onAdd).toHaveBeenCalledWith({ exercise: "Freie Übung" });
});

it("reports an invalid registry response without blocking free-text logging", async () => {
  const onAdd = vi.fn();
  render(<ExercisePicker getJson={vi.fn().mockResolvedValue({})} onAdd={onAdd} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Ungültige Serverantwort");
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "Freie Übung" } });
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(onAdd).toHaveBeenCalledWith({ exercise: "Freie Übung" });
});
