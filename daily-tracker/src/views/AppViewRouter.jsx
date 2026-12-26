// src/views/AppViewRouter.jsx
import React, { useState } from "react";
import DailyActualsForm from "./DailyActualsForm.jsx";
import AdminPrepPanel from "./AdminPrepPanel.jsx";
import HistoryView from "./HistoryView.jsx";
import HomeDashboard from "./HomeDashboard.jsx";
import PlanView from "./PlanView.jsx";
import { todayIso } from "../helpers/todayIso.js";
import CheckInView from "./CheckInView.jsx";
import IntegrationsSettings from "./IntegrationsSettings.jsx";
import DailyPlanEditor from "./DailyPlanEditor.jsx";
import SessionV2Editor from "./SessionV2Editor.jsx";
import SessionTimeline from "./SessionTimeline.jsx";


export default function AppViewRouter(props) {
  const [planVersion, setPlanVersion] = useState(0);
  const {
    view,

    // Admin
    planJson,
    error,
    onPlanJsonChange,
    onLoadPlan,
    onFetchSavedDayPlan,
    isSavedPlanLoading,
    dayPlanTarget,
    dayPlanDate,
    onDayPlanTargetChange,
    importPreviewCount,
    importMode,
    onImportModeChange,
    onBackupFileChange,
    onImportSubmit,
    onDownloadJson,
    onDownloadLatestJson,
    onDownloadSessionData,

    // Form
    dailyActuals,
    onNestedChange,
    onActualsChange,
    onCloseForm,
    onEstimateMacros,
    isEstimatingMacros,
    nutritionEstimateAvailable,
    formFocus,
    formSessionId,
    formFormat,
    onFormFocusChange,
    onStartEntry,
    saveState,
    saveError,
    onSetSaved,

    // Progress
    historyItems,
    historyLoading,
    historyError,
    historyHasMore,
    onLoadMore,
    onEditEntry,
    onStartFromSavedPlan,
    onDeleteEntry,

    // Training
    withApi,
    authHeaders,

    // Home
    getJson,
    postJson,
    putJson,
    deleteJson,
    user,
    googleEnabled,
    googleClientId,
    onLinkGoogle,

    // Check-in
    checkinDate,
    onOpenCheckin,
    onCloseCheckin,
    onOpenPlan,
    homeKey,
    editorDate,
    lastDailyPlanDate,
    homeDate,
    onOpenDailyPlan,
    onCloseDailyPlan,
    onDailyPlanDirtyChange,
    onDailyPlanBusyChange,
    onDailyPlanChanged,
    onOpenSessionV2,
    onOpenHistory,

  } = props;

  if (view === "sessions-v2") {
    return <SessionV2Editor planOnly date={editorDate} draftOwner={user?.userId} getJson={getJson} putJson={putJson} postJson={postJson}
      onOpenEntry={onStartEntry}
      nutritionEstimateAvailable={nutritionEstimateAvailable}
      onDirtyChange={onDailyPlanDirtyChange} onBusyChange={onDailyPlanBusyChange}
      onClose={() => onCloseDailyPlan(false)} />;
  }

  if (view === "plan-editor") {
    return <DailyPlanEditor
      date={editorDate} getJson={getJson} putJson={putJson} postJson={postJson} deleteJson={deleteJson}
      onDirtyChange={onDailyPlanDirtyChange} onBusyChange={onDailyPlanBusyChange}
      onClose={onCloseDailyPlan} onChanged={onDailyPlanChanged}
    />;
  }

  if (view === "admin") {
    return (
      <AdminPrepPanel
        planJson={planJson}
        error={error}
        onPlanJsonChange={onPlanJsonChange}
        onLoadPlan={onLoadPlan}
        onFetchSavedDayPlan={onFetchSavedDayPlan}
        isSavedPlanLoading={isSavedPlanLoading}
        dayPlanTarget={dayPlanTarget}
        dayPlanDate={dayPlanDate}
        onDayPlanTargetChange={onDayPlanTargetChange}
        importPreviewCount={importPreviewCount}
        importMode={importMode}
        onImportModeChange={onImportModeChange}
        onBackupFileChange={onBackupFileChange}
        onImportSubmit={onImportSubmit}
        onDownloadJson={onDownloadJson}
        onDownloadLatestJson={onDownloadLatestJson}
        onDownloadSessionData={onDownloadSessionData}
        showSessionV2={import.meta.env.VITE_SESSION_V2_EXPERIMENTAL === "true"}
        onOpenSessionV2={onOpenSessionV2}
      />
    );
  }

  if (view === "settings") {
    return (
      <IntegrationsSettings
        getJson={getJson}
        putJson={putJson}
        postJson={postJson}
        deleteJson={deleteJson}
        user={user}
        googleEnabled={googleEnabled}
        googleClientId={googleClientId}
        onLinkGoogle={onLinkGoogle}
      />
    );
  }

  if (view === "form") {
    if (formFormat === "session") {
      return <SessionV2Editor entryMode date={editorDate} draftOwner={user?.userId} focus={formFocus} onFocusChange={onFormFocusChange}
        initialSessionId={formSessionId}
        getJson={getJson} putJson={putJson} postJson={postJson} nutritionEstimateAvailable={nutritionEstimateAvailable}
        onOpenCheckin={onOpenCheckin} onDirtyChange={onDailyPlanDirtyChange} onBusyChange={onDailyPlanBusyChange}
        onClose={onCloseForm} />;
    }
    return (
      <DailyActualsForm
        dailyActuals={dailyActuals}
        onNestedChange={onNestedChange}
        onActualsChange={onActualsChange}
        onClose={onCloseForm}
        onEstimateMacros={onEstimateMacros}
        isEstimatingMacros={isEstimatingMacros}
        nutritionEstimateAvailable={nutritionEstimateAvailable}
        onOpenCheckin={onOpenCheckin}
        focus={formFocus}
        onFocusChange={onFormFocusChange}
        history={historyItems}
        saveState={saveState}
        saveError={saveError}
        onSetSaved={onSetSaved}
        getJson={getJson}
        postJson={postJson}
        putJson={putJson}
      />
    );
  }

  if (view === "plan") {
    return (
      <PlanView
        key={planVersion}
        getJson={getJson}
        date={todayIso()}
        withApi={withApi}
        authHeaders={authHeaders}
        onPlanChanged={() => setPlanVersion((v) => v + 1)}
        onOpenDailyPlan={onOpenDailyPlan}
        onOpenV2={onOpenSessionV2}
        onStartEntry={onStartEntry}
        onOpenHistory={onOpenHistory}
      />
    );
  }

  if (view === "progress") {
    if (historyError?.code === "SESSION_V2_UPGRADE_REQUIRED") {
      return <SessionTimeline getJson={getJson} onOpenV2={onStartEntry}
        onEditLegacy={onEditEntry} onDeleteLegacy={onDeleteEntry} />;
    }
    return (
      <HistoryView
        historyItems={historyItems}
        historyLoading={historyLoading}
        historyError={historyError}
        historyHasMore={historyHasMore}
        onLoadMore={onLoadMore}
        onEditEntry={onEditEntry}
        onStartFromSavedPlan={onStartFromSavedPlan}
        getJson={getJson}
        planDate={lastDailyPlanDate || todayIso()}
        onDeleteEntry={onDeleteEntry}
      />
    );
  }

  if (view === "checkin") {
    return (
      <CheckInView
        initialDate={checkinDate || todayIso()}
        onBack={onCloseCheckin}
        getJson={getJson}
        postJson={postJson}
        withApi={withApi}
        authHeaders={authHeaders}
      />
    );
  }


  if (view === "home") {
    return (
      <HomeDashboard
        key={homeKey}
        getJson={getJson}
        date={todayIso()}
        initialDate={homeDate}
        onOpenCheckin={onOpenCheckin}
        onStartEntry={onStartEntry}
        onOpenPlan={onOpenPlan}
        onOpenDailyPlan={onOpenDailyPlan}
        onOpenV2={onOpenSessionV2}
        onOpenHistory={onOpenHistory}
      />
    );
  }

  return null;
}
