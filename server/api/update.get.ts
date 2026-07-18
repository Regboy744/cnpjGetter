// Update status for the UI. Pass ?check=1 to also ask the mirror for the
// newest available month (network hit — only on explicit user action).
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const current = currentMonth()
  const status = updaterStatus()

  if (query.check !== '1') return { current, status }

  try {
    const newest = await newestMonth()
    return { current, newest, updateAvailable: newest !== current, status }
  } catch (err) {
    return { current, checkError: (err as Error).message, status }
  }
})
