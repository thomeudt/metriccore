import React, { useEffect, useState } from "react";

export default function PlanSelector({ withApi, authHeaders, onChanged }) {
    const [planOptions, setPlanOptions] = useState([]);
    const [selectedPlanId, setSelectedPlanId] = useState("");
    const [isLoadingPlan, setIsLoadingPlan] = useState(false);
    const [planStatusMsg, setPlanStatusMsg] = useState("");

    const loadPlanSelection = async () => {
        setIsLoadingPlan(true);
        setPlanStatusMsg("");

        try {
            // 1) Verfuegbare Plaene laden
            const resPlans = await fetch(withApi("/training/plans"), {
                headers: authHeaders(),
                credentials: "include",
            });
            if (!resPlans.ok) throw new Error(`HTTP /training/plans ${resPlans.status}`);
            const plansData = await resPlans.json();
            setPlanOptions(plansData.plans || []);

            // 2) aktuelle Auswahl laden
            const resSel = await fetch(withApi("/training/plan/selection"), {
                headers: authHeaders(),
                credentials: "include",
            });
            if (!resSel.ok) {
                // kein harter Fehler, nur Log
                console.warn("Keine Plan-Selection gefunden:", resSel.status);
            } else {
                const selData = await resSel.json();
                if (selData.plan_id) {
                    setSelectedPlanId(selData.plan_id);
                }
            }
        } catch (err) {
            console.error("Fehler beim Laden der Plan-Auswahl:", err);
            setPlanStatusMsg("Konnte Plan-Varianten nicht laden.");
        } finally {
            setIsLoadingPlan(false);
        }
    };

    // Plan-Auswahl beim Mount laden
    useEffect(() => {
        // Show the loading state immediately on mount.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        loadPlanSelection();
        // This selection is loaded once per mount, as before.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handlePlanChange = async (e) => {
        const newPlanId = e.target.value;
        setSelectedPlanId(newPlanId);
        setPlanStatusMsg("");

        if (!newPlanId) return;

        try {
            setIsLoadingPlan(true);
            const res = await fetch(withApi("/training/plan/selection"), {
                method: "POST",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders(),
                },
                body: JSON.stringify({ plan_id: newPlanId }),
            });

            if (!res.ok) {
                const text = await res.text();
                console.error("Fehler beim Setzen des Plans:", text);
                setPlanStatusMsg("Plan konnte nicht gespeichert werden.");
            } else {
                setPlanStatusMsg("Plan aktualisiert.");
                onChanged?.();
            }
        } catch (err) {
            console.error("Network/Fetch-Fehler bei Plan-Auswahl:", err);
            setPlanStatusMsg("Netzwerkfehler bei der Plan-Auswahl.");
        } finally {
            setIsLoadingPlan(false);
        }
    };

    return (
            <details className="more">
                <summary>Trainingsplan wechseln</summary>
                {isLoadingPlan && planOptions.length === 0 ? (
                    <p className="quiet">Pläne werden geladen …</p>
                ) : (
                    <div className="form-group">
                        <label htmlFor="training-plan">Aktiver Plan</label>
                        <select id="training-plan" value={selectedPlanId || ""} onChange={handlePlanChange} disabled={isLoadingPlan}>
                            <option value="">Plan auswählen</option>
                            {planOptions.map((p) => (
                                <option key={p.id} value={p.id}>{p.label}</option>
                            ))}
                        </select>
                    </div>
                )}
                {planStatusMsg && <p className="quiet" role="status">{planStatusMsg}</p>}
            </details>
    );
}
