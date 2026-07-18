// Kicks off the full pipeline (download -> load -> index) for the newest month.
export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => ({}))
  const current = currentMonth()

  const newest = await newestMonth()
  if (newest === current && !body?.force) {
    return { started: false, reason: 'already-current', current, newest }
  }

  const started = startUpdate(newest)
  return started
    ? { started: true, target: newest, current }
    : { started: false, reason: 'already-running', current, newest }
})
