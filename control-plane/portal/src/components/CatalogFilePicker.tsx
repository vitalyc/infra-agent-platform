import { useCallback, useEffect, useState } from "react";
import { fetchS3FileRoots, fetchS3Files, type S3FileEntry, type S3FilePrefix, type S3FilesRoot } from "../api/client";
import { isRunnableCandidate } from "../lib/injectoCommandCatalog";

const selectClass = "w-full bg-muted/30 border border-border/50 rounded px-2 py-1 text-xs font-mono";
const btnGhost =
  "border border-border/60 rounded px-2 py-1 text-[11px] text-foreground/90 hover:bg-muted/40 disabled:opacity-40";

export type CatalogPick = {
  root: string;
  rootLabel: string;
  /** Object key or folder prefix, relative to the location. Folders end with /. */
  key: string;
};

type Props = {
  /** Lock browsing to one location (Run step). */
  rootId?: string;
  /** Do not navigate above this prefix. */
  basePrefix?: string;
  allowFolder?: boolean;
  runnableOnly?: boolean;
  onPickFile: (pick: CatalogPick) => void;
  onPickFolder?: (pick: CatalogPick) => void;
};

function parentPrefix(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  return i >= 0 ? `${trimmed.slice(0, i)}/` : "";
}

function underBase(prefix: string, base: string): boolean {
  if (!base) return true;
  return prefix === base || prefix.startsWith(base);
}

export function CatalogFilePicker(props: Props) {
  const basePrefix = props.basePrefix || "";
  const [roots, setRoots] = useState<S3FilesRoot[]>([]);
  const [root, setRoot] = useState(props.rootId || "");
  const [prefix, setPrefix] = useState(basePrefix);
  const [folders, setFolders] = useState<S3FilePrefix[]>([]);
  const [files, setFiles] = useState<S3FileEntry[]>([]);
  const [continuation, setContinuation] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetchS3FileRoots()
      .then((r) => {
        if (cancelled) return;
        const list = (r.roots || []).filter((item) => item.id !== "logs");
        setRoots(list);
        setRoot((prev) => {
          if (props.rootId && list.some((item) => item.id === props.rootId)) return props.rootId;
          if (prev && list.some((item) => item.id === prev)) return prev;
          const preferred = list.find((item) => item.id === r.default_root) || list[0];
          return preferred?.id || "";
        });
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [props.rootId]);

  const load = useCallback(
    async (nextRoot: string, nextPrefix: string, token: string | null, append: boolean) => {
      if (!nextRoot) return;
      setLoading(true);
      setError("");
      try {
        const listing = await fetchS3Files(nextRoot, nextPrefix, token);
        setFolders((prev) => (append ? prev.concat(listing.prefixes || []) : listing.prefixes || []));
        setFiles((prev) => (append ? prev.concat(listing.objects || []) : listing.objects || []));
        setContinuation(listing.truncated && listing.continuation_token ? listing.continuation_token : null);
      } catch (e) {
        if (!append) {
          setFolders([]);
          setFiles([]);
        }
        setContinuation(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!root) return;
    setPrefix(basePrefix);
    void load(root, basePrefix, null, false);
  }, [root, basePrefix, load]);

  const rootLabel = roots.find((item) => item.id === root)?.label || root;
  const crumbs = prefix
    ? prefix
        .replace(/\/+$/, "")
        .split("/")
        .filter(Boolean)
    : [];
  const baseDepth = basePrefix ? basePrefix.replace(/\/+$/, "").split("/").filter(Boolean).length : 0;

  function openPrefix(next: string) {
    if (!underBase(next, basePrefix)) return;
    setPrefix(next);
    void load(root, next, null, false);
  }

  return (
    <div className="space-y-1.5 border border-border/50 rounded p-2">
      {props.rootId ? (
        <div className="text-[10px] text-muted-foreground font-mono">{rootLabel}</div>
      ) : (
        <select
          className={selectClass}
          value={root}
          onChange={(e) => setRoot(e.target.value)}
        >
          {roots.length ? null : <option value="">No catalog locations</option>}
          {roots.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      )}
      <div className="text-[11px] font-mono text-muted-foreground break-all">
        <button type="button" className="underline" onClick={() => openPrefix(basePrefix)} disabled={!prefix || prefix === basePrefix}>
          {basePrefix || "/"}
        </button>
        {crumbs.slice(baseDepth).map((part, index) => {
          const next = `${crumbs.slice(0, baseDepth + index + 1).join("/")}/`;
          const last = index === crumbs.length - baseDepth - 1;
          return (
            <span key={next}>
              {" / "}
              {last ? (
                part
              ) : (
                <button type="button" className="underline" onClick={() => openPrefix(next)}>
                  {part}
                </button>
              )}
            </span>
          );
        })}
      </div>
      {error ? <div className="text-[11px] text-red-400 font-mono">{error}</div> : null}
      <div className="max-h-52 overflow-auto border border-border/40 rounded">
        {loading && !folders.length && !files.length ? (
          <div className="px-2 py-2 text-[11px] text-muted-foreground">Loading…</div>
        ) : null}
        {!loading && !folders.length && !files.length && !error ? (
          <div className="px-2 py-2 text-[11px] text-muted-foreground">Empty</div>
        ) : null}
        {prefix && underBase(parentPrefix(prefix), basePrefix) && prefix !== basePrefix ? (
          <button type="button" className="block w-full text-left px-2 py-1 text-[11px] font-mono hover:bg-muted/40" onClick={() => openPrefix(parentPrefix(prefix))}>
            ..
          </button>
        ) : null}
        {folders.map((folder) => (
          <button
            key={folder.prefix}
            type="button"
            className="block w-full text-left px-2 py-1 text-[11px] font-mono hover:bg-muted/40"
            onClick={() => openPrefix(folder.prefix)}
          >
            {folder.name}/
          </button>
        ))}
        {files.map((file) => {
          const runnable = isRunnableCandidate(file.name);
          const disabled = Boolean(props.runnableOnly && !runnable);
          return (
            <button
              key={file.key}
              type="button"
              disabled={disabled}
              className="block w-full text-left px-2 py-1 text-[11px] font-mono hover:bg-muted/40 disabled:opacity-40 disabled:hover:bg-transparent"
              onClick={() => props.onPickFile({ root, rootLabel, key: file.key })}
            >
              {file.name}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {props.allowFolder && prefix ? (
          <button
            type="button"
            className={btnGhost}
            onClick={() => props.onPickFolder?.({ root, rootLabel, key: prefix })}
          >
            Use this folder
          </button>
        ) : null}
        {continuation ? (
          <button type="button" className={btnGhost} disabled={loading} onClick={() => void load(root, prefix, continuation, true)}>
            {loading ? "Loading…" : "More"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
