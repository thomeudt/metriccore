export async function getTrainingDashboard(getJson, date) {
  const path = `/training/dashboard?date=${encodeURIComponent(date)}`;
  try {
    return await getJson(path);
  } catch (error) {
    if (error?.code !== "SESSION_V2_UPGRADE_REQUIRED") throw error;
    return getJson(`${path}&include_sessions_v2=1`);
  }
}
