function trackingRule(rules: ReadonlyMap<string, boolean>, path: string): boolean | undefined {
  let enabled: true | undefined;
  while (path) {
    const rule = rules.get(path);
    if (rule === false) return false;
    if (rule === true) enabled = true;
    const separator = path.lastIndexOf('/');
    if (separator < 0) break;
    path = path.slice(0, separator);
  }
  return enabled;
}

export function tracksPath(rules: ReadonlyMap<string, boolean>, path: string): boolean {
  return trackingRule(rules, path) === true;
}

export function excludedByFolder(rules: ReadonlyMap<string, boolean>, path: string): boolean {
  const separator = path.lastIndexOf('/');
  return separator >= 0 && trackingRule(rules, path.slice(0, separator)) === false;
}

export function setPathTracking(rules: ReadonlyMap<string, boolean>, path: string, enabled: boolean): Map<string, boolean> {
  const updated = new Map(rules);
  if (enabled) {
    updated.delete(path);
    if (!tracksPath(updated, path)) updated.set(path, true);
  } else updated.set(path, false);
  return updated;
}

export function trackingMarkerPaths(rules: ReadonlyMap<string, boolean>, filters: CaptureExclusions): Set<string> {
  const markers = new Set<string>();
  for (const [path, enabled] of rules) {
    if (!enabled || excludesPath(filters, path)) continue;
    const separator = path.lastIndexOf('/');
    if (separator >= 0 && trackingRule(rules, path.slice(0, separator)) !== undefined) continue;
    markers.add(path);
  }
  return markers;
}
export interface CaptureExclusions {
  paths: ReadonlySet<string>;
  prefixes: readonly string[];
}

export function excludesPath(filters: CaptureExclusions, path: string): boolean {
  if (filters.prefixes.some(prefix => path.startsWith(prefix) || path.includes('/' + prefix))) return true;
  if (!filters.paths.size) return false;
  while (path) {
    if (filters.paths.has(path)) return true;
    const separator = path.lastIndexOf('/');
    if (separator < 0) break;
    path = path.slice(0, separator);
  }
  return false;
}


export function pausedMarkerPaths(rules: ReadonlyMap<string, boolean>, filters: CaptureExclusions, notes: Iterable<string>): Set<string> {
  const paused = new Set<string>();
  for (const note of notes) {
    if (tracksPath(rules, note) && !excludesPath(filters, note)) continue;
    let marker = note;
    let path = '';
    for (const part of note.split('/')) {
      path = path ? path + '/' + part : part;
      if (rules.get(path) === false || excludesPath(filters, path)) {
        marker = path;
        break;
      }
    }
    paused.add(marker);
  }
  return paused;
}
