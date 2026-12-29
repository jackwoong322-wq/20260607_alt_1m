export type DashboardMeta = {
  data_version?: string
  generated_at?: string
  cache_status?: string
}

export type DashboardInitialResponse = DashboardMeta & {
  data: unknown
}

/** Fills the data markers of the legacy chart page. */
export function buildShell(html: string, manifestResponse: unknown, initialResponse: DashboardInitialResponse) {
  const { data, data_version, generated_at, cache_status } = initialResponse
  const values = {
    '"__LEGACY_CHART_DATA__"': data,
    '"__DASHBOARD_META__"': { data_version, generated_at, cache_status },
    '"__DASHBOARD_MANIFEST__"': manifestResponse,
  }

  const wrong = Object.keys(values).filter((marker) => html.split(marker).length !== 2)
  if (wrong.length > 0) {
    throw new Error(`Legacy shell must have exactly one place for: ${wrong.join(', ')}`)
  }

  // One pass over the page, so a marker inside the data is left alone.
  // Escape "<" so a name cannot close the script. The function keeps "$" sequences as they are.
  return html.replace(new RegExp(Object.keys(values).join('|'), 'g'), (marker) =>
    JSON.stringify(values[marker as keyof typeof values]).replace(/</g, '\\u003c'))
}
