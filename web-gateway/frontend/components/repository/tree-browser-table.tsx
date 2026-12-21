"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, File as FileIcon, FileText, Folder } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CopyUrlButton, FileDownloadButton } from "@/components/repository/tree-file-actions";
import type { TreeSelection } from "@/components/repository/use-tree-selection";
import { pushOnPlainClick } from "@/components/workspace/my-data-kind-tabs";
import { treeHref } from "@/lib/repository/tree-browse";
import type { FileSource, ListedFile, TreeFolder } from "@/lib/repository/types";
import { formatBytes } from "@/lib/workspace/format";
import { formatUtcDate, formatUtcDateTime } from "@/lib/workspace/time";

const FOLDER_CLASS =
  "inline-flex items-center gap-2 text-left font-mono text-[13px] font-medium break-all text-primary outline-none hover:text-primary-hover hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50";

export type SortKey = "name" | "size" | "modified";
export type SortDir = "asc" | "desc";

/**
 * Folders first, then files, each group in `key` order. A folder has no size
 * or date, so under those keys the folders stay in name order (flipped with the
 * direction). Names compare numerically and without regard to case, so `f2`
 * comes before `f10`. Pure: the entries it is given are not touched.
 */
export function sortEntries(
  folders: TreeFolder[],
  files: ListedFile[],
  key: SortKey | null,
  dir: SortDir,
): { folders: TreeFolder[]; files: ListedFile[] } {
  if (key === null) return { folders, files };
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: string, b: string) =>
    a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
  const sortedFolders = [...folders].sort((a, b) => sign * byName(a.name, b.name));
  const sortedFiles = [...files].sort((a, b) => {
    const order =
      key === "size"
        ? a.size - b.size
        : key === "modified"
          ? Date.parse(a.lastModified) - Date.parse(b.lastModified) || 0
          : byName(a.name, b.name);
    return sign * order || byName(a.name, b.name);
  });
  return { folders: sortedFolders, files: sortedFiles };
}

function SortHead({
  label,
  column,
  sort,
  onSort,
  className,
  align = "left",
}: {
  label: string;
  column: SortKey;
  sort: { key: SortKey | null; dir: SortDir };
  onSort: (key: SortKey) => void;
  className?: string;
  align?: "left" | "right";
}) {
  const active = sort.key === column;
  const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(column)}
        className={`inline-flex items-center gap-1 rounded text-xs font-semibold outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-foreground" : ""}`}
      >
        {label}
        {active ? <Arrow className="size-3" aria-hidden="true" /> : <span className="size-3" aria-hidden="true" />}
      </button>
    </TableHead>
  );
}

/**
 * One folder's entries: folders first, then files, each in the order the
 * backend sent. On the files page a folder and a previewable file are links to
 * their own URL (`?path=`, `?file=`), so each opens in a new tab as well; a
 * plain click only pushes the URL and the page follows it. Given
 * `onOpenFolder` (a browser inside a dialog, which keeps its folder in state),
 * a folder is a button that calls it and a file is not opened for preview.
 *
 * Given `source`, a file's row has a download button: the file as it is, saved through the
 * download dialog (ADR 0043), a published one read from its S3 URL. A published file also has
 * Copy URL; a run's (ADR 0040) has no public URL. A published file also has Copy URL; a run's (ADR 0040) has no
 * public URL.
 *
 * Given `selection`, each row starts with a checkbox, and the header's ticks or
 * clears every row loaded so far (a dash when only some are ticked). An entry is
 * known to the selection by its name, a folder's ending with `/`.
 */
export function TreeBrowserTable({
  pathname,
  folder,
  folders: listedFolders,
  files: listedFiles,
  onOpenFolder,
  selection,
  source,
}: {
  pathname: string;
  /** The folder listed, as in `?path=`. */
  folder: string;
  folders: TreeFolder[];
  files: ListedFile[];
  onOpenFolder?: (path: string) => void;
  selection?: Pick<TreeSelection, "names" | "toggle" | "setAll" | "clear">;
  /** Whose files these are, for a file's own download. */
  source?: { kind: FileSource; id: string };
}) {
  const [sort, setSort] = useState<{ key: SortKey | null; dir: SortDir }>({ key: null, dir: "asc" });
  const onSort = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "modified" ? "desc" : "asc" }));
  const { folders, files } = sortEntries(listedFolders, listedFiles, sort.key, sort.dir);
  const everyName = [...folders.map((f) => `${f.name}/`), ...files.map((f) => f.name)];
  const ticked = selection ? everyName.filter((n) => selection.names.includes(n)).length : 0;
  const nameCell = selection ? "pl-1 max-sm:w-full max-sm:max-w-0 max-sm:whitespace-normal" : "pl-6 max-sm:w-full max-sm:max-w-0 max-sm:whitespace-normal";
  const tick = (name: string, label: string) =>
    selection && (
      <TableCell className="w-10 pl-6 pr-0">
        <Checkbox
          checked={selection.names.includes(name)}
          onCheckedChange={() => selection.toggle(name)}
          aria-label={`Select ${label}`}
        />
      </TableCell>
    );
  const sortValue = sort.key === null ? "" : `${sort.key}:${sort.dir}`;
  return (
    <>
      {/* Below sm the Size and Modified columns are hidden, so their sorts are offered here. */}
      <div className="flex items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground sm:hidden">
        <label htmlFor="tree-sort-select" className="font-semibold">
          Sort by
        </label>
        <select
          id="tree-sort-select"
          value={sortValue}
          onChange={(e) => {
            const [key, dir] = e.target.value.split(":") as [SortKey | undefined, SortDir | undefined];
            setSort(key && dir ? { key, dir } : { key: null, dir: "asc" });
          }}
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <option value="">Default order</option>
          <option value="name:asc">Name, A to Z</option>
          <option value="name:desc">Name, Z to A</option>
          <option value="size:asc">Size, smallest first</option>
          <option value="size:desc">Size, largest first</option>
          <option value="modified:desc">Modified, newest first</option>
          <option value="modified:asc">Modified, oldest first</option>
        </select>
      </div>
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {selection && (
            <TableHead className="w-10 pl-6 pr-0">
              <Checkbox
                checked={ticked === 0 ? false : ticked === everyName.length ? true : "indeterminate"}
                onCheckedChange={() => (ticked === everyName.length ? selection.clear() : selection.setAll(everyName))}
                aria-label="Select all"
              />
            </TableHead>
          )}
          <SortHead label="Name" column="name" sort={sort} onSort={onSort} className={nameCell} />
          <SortHead label="Size" column="size" sort={sort} onSort={onSort} align="right" className="w-28 text-right max-sm:hidden" />
          <SortHead label="Modified" column="modified" sort={sort} onSort={onSort} className="w-32 max-sm:hidden" />
          <TableHead className="w-24 text-right sm:pr-6 max-sm:w-px max-sm:pr-2">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {folders.map((f) => {
          const href = treeHref(pathname, f.path);
          return (
            <TableRow key={`d:${f.path}`} data-state={selection?.names.includes(`${f.name}/`) ? "selected" : undefined}>
              {tick(`${f.name}/`, `${f.name}/`)}
              <TableCell className={nameCell}>
                {onOpenFolder ? (
                  <button
                    type="button"
                    onClick={() => onOpenFolder(f.path)}
                    className={FOLDER_CLASS}
                  >
                    <Folder className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    {f.name}/
                  </button>
                ) : (
                  <a href={href} onClick={pushOnPlainClick(href)} className={FOLDER_CLASS}>
                    <Folder className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    {f.name}/
                  </a>
                )}
              </TableCell>
              <TableCell className="text-right text-muted-foreground max-sm:hidden">—</TableCell>
              <TableCell className="text-muted-foreground max-sm:hidden">—</TableCell>
              <TableCell className="sm:pr-6 max-sm:w-px max-sm:p-0" />
            </TableRow>
          );
        })}
        {files.map((f) => {
          const href = treeHref(pathname, folder, f.path);
          return (
            <TableRow key={`f:${f.path}`} data-state={selection?.names.includes(f.name) ? "selected" : undefined}>
              {tick(f.name, f.name)}
              <TableCell className={nameCell}>
                {f.previewable && !onOpenFolder ? (
                  <a
                    href={href}
                    data-tree-file={f.path}
                    onClick={pushOnPlainClick(href)}
                    className="inline-flex items-center gap-2 font-mono text-[13px] break-all text-foreground outline-none hover:text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    {f.name}
                  </a>
                ) : (
                  <span
                    title={f.previewable ? undefined : "No preview for this file. Use its download button."}
                    className="inline-flex items-center gap-2 font-mono text-[13px] break-all text-foreground"
                  >
                    <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    {f.name}
                  </span>
                )}
                <span className="mt-0.5 block pl-6 text-xs tabular-nums text-muted-foreground sm:hidden">
                  {formatBytes(f.size)} · {formatUtcDate(f.lastModified)}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground max-sm:hidden">
                {formatBytes(f.size)}
              </TableCell>
              <TableCell
                className="whitespace-nowrap text-muted-foreground max-sm:hidden"
                title={formatUtcDateTime(f.lastModified)}
              >
                {formatUtcDate(f.lastModified)}
              </TableCell>
              <TableCell className="sm:pr-6 max-sm:w-px max-sm:pr-2 max-sm:pl-0">
                <div className="flex justify-end gap-0.5">
                  {source && (
                    <FileDownloadButton kind={source.kind} id={source.id} folder={folder} name={f.name} size={f.size} url={f.url} />
                  )}
                  {f.url && <CopyUrlButton url={f.url} label={f.name} />}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
    </>
  );
}
