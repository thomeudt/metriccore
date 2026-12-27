export async function getTrainingDashboard(getJson, date) {
  return getJson(`/training/dashboard?date=${encodeURIComponent(date)}&include_sessions_v2=1`);
}
