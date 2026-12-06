import {
  isValidWingetPackageId,
  looksLikeWingetPackageId,
  parseWingetSearchOutput,
  parseWingetShowOutput,
  type WingetSearchResult,
} from '../../shared/winget-parser.ts';

interface WingetCliResult {
  code: number;
  stdout: string;
  stderr: string;
  aborted?: boolean;
  notFound?: boolean;
}

export type RunWingetFn = (
  args: readonly string[],
  opts?: { signal?: AbortSignal | null; timeoutMs?: number; preferElevated?: boolean }
) => Promise<WingetCliResult>;

export interface WingetSearchCoreOptions {
  limit?: number;
  signal?: AbortSignal | null;
}

export interface WingetSearchCoreResponse {
  success: boolean;
  results: WingetSearchResult[];
  hint?: string;
  error?: string;
  canceled?: boolean;
  [key: string]: unknown;
}

function mergeAndRankWingetSearchResults(
  lists: readonly (readonly WingetSearchResult[])[],
  query: string,
  limit: number
): WingetSearchResult[] {
  const queryLower = query.trim().toLowerCase();
  const deduped = new Map<string, WingetSearchResult>();

  for (const list of lists) {
    for (const item of list) {
      const pid = String(item?.packageId || item?.id || '').trim();
      if (!pid) continue;
      const key = pid.toLowerCase();
      const prev = deduped.get(key);
      if (!prev) {
        deduped.set(key, {
          packageManager: item.packageManager || 'winget',
          packageId: pid,
          id: pid,
          name: String(item.name || pid).trim(),
          version: String(item.version || '').trim(),
          source: String(item.source || 'winget').trim(),
        });
      } else {
        // Fehlende Felder (z. B. Name/Version aus `winget show`) ergaenzen
        deduped.set(key, {
          ...prev,
          name: prev.name && prev.name.toLowerCase() !== key ? prev.name : String(item.name || prev.name).trim(),
          version: prev.version || String(item.version || '').trim(),
          source: prev.source || String(item.source || 'winget').trim(),
        });
      }
    }
  }

  const exactMatches: WingetSearchResult[] = [];
  const prefixIdMatches: WingetSearchResult[] = [];
  const otherMatches: WingetSearchResult[] = [];
  const queryIsIdLike = looksLikeWingetPackageId(query) || (!/\s/.test(queryLower) && /[.+]/.test(queryLower));

  for (const item of deduped.values()) {
    const pidLower = item.packageId.toLowerCase();
    if (queryLower && pidLower === queryLower) {
      exactMatches.push(item);
    } else if (queryIsIdLike && queryLower && (pidLower.startsWith(queryLower) || pidLower.includes(queryLower))) {
      prefixIdMatches.push(item);
    } else {
      otherMatches.push(item);
    }
  }

  const ordered = [...exactMatches, ...prefixIdMatches, ...otherMatches];
  if (Number.isFinite(limit) && limit > 0) {
    return ordered.slice(0, limit);
  }
  return ordered;
}

/**
 * Elektron-freie, voll testbare Winget-Suchlogik mit gezieltem `--id`- und `show --id --exact`-Fallback,
 * sodass Paket-IDs mit Sonderzeichen (z. B. `Microsoft.VCRedist.2015+.x64`, `Notepad++.Notepad++`)
 * und lange/exakte IDs zuverlaessig gefunden und ganz oben eingereiht werden.
 */
export async function searchWingetPackages(
  query: string,
  { limit = 25, signal = null }: WingetSearchCoreOptions = {},
  { runWingetFn }: { runWingetFn: RunWingetFn }
): Promise<WingetSearchCoreResponse> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || cleanQuery.length < 2) {
    return { success: false, results: [], error: 'Bitte mindestens 2 Zeichen eingeben.' };
  }

  const primaryRes = await runWingetFn(
    ['search', '--query', cleanQuery, '--source', 'winget', '--accept-source-agreements'],
    { signal }
  );

  if (signal?.aborted || primaryRes.aborted) {
    return { success: false, results: [], canceled: true };
  }
  if (primaryRes.code === -1 && (primaryRes.notFound || !primaryRes.stdout)) {
    return { success: false, results: [], error: primaryRes.stderr || 'Winget ist auf diesem PC nicht verfügbar.' };
  }

  const collectedLists: WingetSearchResult[][] = [parseWingetSearchOutput(primaryRes.stdout, 0)];
  const queryLower = cleanQuery.toLowerCase();
  const hasExactHit = (): boolean =>
    collectedLists.some((list) => list.some((item) => item.packageId.toLowerCase() === queryLower));

  const queryIsExactIdCandidate = looksLikeWingetPackageId(cleanQuery);
  const queryHasIdTokenChars = !/\s/.test(cleanQuery) && /[.+]/.test(cleanQuery);

  // Fallback 1: Gezielte `--id`-Suche bei ID-aehnlichen Queries, Sonderzeichen (`.`/`+`) oder leerem Primaerergebnis
  if (
    !signal?.aborted &&
    !hasExactHit() &&
    (queryIsExactIdCandidate || queryHasIdTokenChars || collectedLists[0].length === 0)
  ) {
    const idSearchRes = await runWingetFn(
      ['search', '--id', cleanQuery, '--source', 'winget', '--accept-source-agreements'],
      { signal }
    );
    if (signal?.aborted || idSearchRes.aborted) {
      return { success: false, results: [], canceled: true };
    }
    if (idSearchRes.stdout) {
      collectedLists.push(parseWingetSearchOutput(idSearchRes.stdout, 0));
    }
  }

  // Fallback 2: Bei vollqualifizierter Paket-ID direkt `winget show --id <query> --exact` pruefen
  if (!signal?.aborted && !hasExactHit() && queryIsExactIdCandidate) {
    const showRes = await runWingetFn(
      ['show', '--id', cleanQuery, '--exact', '--source', 'winget', '--accept-source-agreements'],
      { signal }
    );
    if (signal?.aborted || showRes.aborted) {
      return { success: false, results: [], canceled: true };
    }
    if (showRes.code === 0 && showRes.stdout) {
      const parsedShow = parseWingetShowOutput(showRes.stdout, cleanQuery);
      const resolvedId = String(parsedShow.packageId || cleanQuery).trim();
      if (isValidWingetPackageId(resolvedId) && (parsedShow.name || parsedShow.version)) {
        collectedLists.unshift([
          {
            packageManager: 'winget',
            packageId: resolvedId,
            id: resolvedId,
            name: parsedShow.name || resolvedId,
            version: parsedShow.version || '',
            source: 'winget',
          },
        ]);
      }
    }
  }

  const results = mergeAndRankWingetSearchResults(collectedLists, cleanQuery, limit);
  return {
    success: true,
    results,
    hint: results.length === 0 ? primaryRes.stderr || 'Keine Winget-Treffer gefunden.' : '',
  };
}
