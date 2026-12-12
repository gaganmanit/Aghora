import { can, DMS_CATEGORY_LABEL, DMS_FOLDER_SUGGESTIONS, type DmsCategory, type Role } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Archive, ArchiveRestore, ChevronRight, Clock, FileUp, Files, FolderOpen, History, Pencil, ShieldAlert, Tag, TimerOff } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { useSearchParam } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  cn,
  DataTable,
  DetailList,
  Drawer,
  Field,
  formatDate,
  Input,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  StatCard,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { AccessPicker, CATEGORY_ICON, ExpiryBadge, FileIcon, placeLabel, Preview, ROLE_LABEL, UploadDialog } from './parts';
import { DMS_KEY, fileSize, type DmsDoc, type DmsTree, type DmsVersion, type Place } from './types';

type Detail = DmsDoc & { versions: DmsVersion[] };

function TreeButton({ active, depth = 0, label, count, icon: Icon, onClick }: { active: boolean; depth?: number; label: string; count?: number; icon?: typeof FolderOpen; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      onClick={onClick}
      className={cn(
        'flex min-h-9 w-full items-center gap-2 rounded-md pr-2 text-left text-sm transition-colors',
        active ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-700 hover:bg-slate-100',
        depth === 0 ? 'pl-2' : depth === 1 ? 'pl-7' : 'pl-11',
      )}
    >
      {Icon && <Icon className={cn('size-4 shrink-0', active ? 'text-blue-600' : 'text-slate-400')} aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className={cn('text-micro font-semibold tabular-nums', active ? 'text-blue-700' : 'text-slate-400')}>{count}</span>}
    </button>
  );
}

function FolderTree({ tree, place, onPick }: { tree: DmsTree; place: Place; onPick: (p: Place) => void }) {
  const same = (p: Place) => p.category === place.category && p.entityId === place.entityId && p.folder === place.folder;
  return (
    <nav aria-label="Folders" className="space-y-0.5">
      <TreeButton active={!place.category} label="All documents" count={tree.total} icon={Files} onClick={() => onPick({})} />
      {tree.categories.map((c) => {
        const open = place.category === c.category;
        return (
          <div key={c.category}>
            <TreeButton active={same({ category: c.category })} label={c.label} count={c.count} icon={CATEGORY_ICON[c.category]} onClick={() => onPick({ category: c.category })} />
            {open &&
              c.entities.map((e) => (
                <div key={e.id}>
                  <TreeButton depth={1} active={same({ category: c.category, entityId: e.id })} label={e.code ? `${e.code} ${e.name}` : e.name} count={e.count} onClick={() => onPick({ category: c.category, entityId: e.id })} />
                  {place.entityId === e.id &&
                    e.folders.map((f) => (
                      <TreeButton key={f.name} depth={2} active={same({ category: c.category, entityId: e.id, folder: f.name })} label={f.name} count={f.count} onClick={() => onPick({ category: c.category, entityId: e.id, folder: f.name })} />
                    ))}
                </div>
              ))}
            {open &&
              c.folders.map((f) => (
                <TreeButton key={f.name} depth={1} active={same({ category: c.category, folder: f.name })} label={f.name} count={f.count} onClick={() => onPick({ category: c.category, folder: f.name })} />
              ))}
          </div>
        );
      })}
    </nav>
  );
}

function EditForm({ doc, onDone }: { doc: Detail; onDone: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const [title, setTitle] = useState(doc.title);
  const [folder, setFolder] = useState(doc.folder ?? '');
  const [tags, setTags] = useState(doc.tags.join(', '));
  const [expiry, setExpiry] = useState(doc.expiryDate ?? '');
  const [description, setDescription] = useState(doc.description ?? '');
  const [roles, setRoles] = useState<Role[]>(doc.allowedRoles.filter((r) => r !== 'owner'));
  const manage = !!me && can(me.role, 'dms.manage');
  const run = useMutation({
    mutationFn: () =>
      api(`/api/dms/documents/${doc.id}`, {
        method: 'PATCH',
        body: {
          title: title.trim(),
          folder: folder.trim() || null,
          tags: tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
          expiryDate: expiry || null,
          description: description.trim() || null,
          ...(manage ? { allowedRoles: roles } : {}),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: DMS_KEY });
      toast.success('Details saved');
      onDone();
    },
  });
  return (
    <div className="space-y-4 rounded-xl border border-slate-200 p-4">
      <Field label="Title">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sub-folder">
          <Input list="dms-edit-folders" value={folder} onChange={(e) => setFolder(e.target.value)} />
          <datalist id="dms-edit-folders">
            {DMS_FOLDER_SUGGESTIONS[doc.category].map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </Field>
        <Field label="Expiry date">
          <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
        </Field>
      </div>
      <Field label="Tags" hint="Comma separated">
        <Input value={tags} onChange={(e) => setTags(e.target.value)} />
      </Field>
      <Field label="Description">
        <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {manage && <AccessPicker value={roles} onChange={setRoles} />}
      <ErrorBanner error={run.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={!title.trim()} loading={run.isPending} onClick={() => run.mutate()}>
          Save
        </Button>
      </div>
    </div>
  );
}

function NewVersion({ doc }: { doc: Detail }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const run = useMutation({
    mutationFn: () => {
      const form = new FormData();
      if (note.trim()) form.append('note', note.trim());
      form.append('file', file!);
      return api<DmsVersion>(`/api/dms/documents/${doc.id}/versions`, { method: 'POST', body: form });
    },
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: DMS_KEY });
      setFile(null);
      setNote('');
      toast.success(`Version ${v.version} added`);
    },
  });
  return (
    <div className="space-y-3 rounded-xl border border-dashed border-slate-300 p-4">
      <p className="text-sm font-medium text-slate-900">Upload a new version</p>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-600">
        <FileUp className="size-4 text-slate-400" aria-hidden="true" />
        <span className="truncate">{file ? file.name : 'Choose the renewed or revised file'}</span>
        <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="sr-only" aria-label="New version file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed (optional)" aria-label="Version note" />
      <ErrorBanner error={run.error} />
      <Button size="sm" icon={FileUp} disabled={!file} loading={run.isPending} onClick={() => run.mutate()}>
        Add version {doc.currentVersion + 1}
      </Button>
    </div>
  );
}

function DocumentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [versionId, setVersionId] = useState<string | null>(null);
  const q = useQuery({ queryKey: [...DMS_KEY, 'doc', id], queryFn: () => api<Detail>(`/api/dms/documents/${id}`) });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api(`/api/dms/documents/${id}`, { method: 'PATCH', body: { archived } }),
    onSuccess: async (_r, archived) => {
      await qc.invalidateQueries({ queryKey: DMS_KEY });
      toast.success(archived ? 'Moved to the archive' : 'Restored');
    },
  });
  const d = q.data;
  const shown = d?.versions.find((v) => v.id === versionId) ?? d?.versions[0];
  return (
    <Drawer
      title={d?.title ?? 'Document'}
      description={d ? placeLabel(d) : undefined}
      onClose={onClose}
      width="lg"
      footer={
        d?.canEdit ? (
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" icon={d.archivedAt ? ArchiveRestore : Archive} loading={archive.isPending} onClick={() => archive.mutate(!d.archivedAt)}>
              {d.archivedAt ? 'Restore' : 'Archive'}
            </Button>
            {!editing && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit details
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <ErrorBanner error={q.error ?? archive.error} />
      {q.isPending && <Skeleton className="h-60 w-full" />}
      {d && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="slate" size="sm">
              Version {d.currentVersion}
            </Badge>
            <ExpiryBadge days={d.daysToExpiry} date={d.expiryDate} />
            {d.archivedAt && (
              <Badge tone="slate" size="sm" dot>
                Archived
              </Badge>
            )}
            {d.tags.map((t) => (
              <Badge key={t} tone="blue" size="sm">
                <Tag className="size-3" aria-hidden="true" /> {t}
              </Badge>
            ))}
          </div>
          {shown && <Preview key={shown.id} versionId={shown.id} mime={shown.mime} filename={shown.filename} />}
          {editing ? (
            <EditForm doc={d} onDone={() => setEditing(false)} />
          ) : (
            <DetailList
              columns={2}
              items={[
                { label: 'Folder', value: placeLabel(d) },
                { label: 'Expiry', value: d.expiryDate ? formatDate(d.expiryDate) : 'None' },
                { label: 'Added by', value: `${d.createdByName}, ${formatDate(d.createdAt)}` },
                { label: 'Who can open it', value: d.allowedRoles.length === 0 ? 'Office (owner, managers, accountants)' : ['Owner', ...d.allowedRoles.filter((r) => r !== 'owner').map((r) => ROLE_LABEL[r])].join(', ') },
                d.description ? { label: 'Description', value: d.description, wide: true } : null,
              ]}
            />
          )}
          <section aria-labelledby="dms-versions">
            <h3 id="dms-versions" className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900">
              <History className="size-4 text-slate-400" aria-hidden="true" /> Versions
            </h3>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {d.versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => setVersionId(v.id)}
                    className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50', shown?.id === v.id && 'bg-blue-50/50')}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-micro font-semibold text-slate-600">v{v.version}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-slate-900">{v.filename}</span>
                      <span className="block text-label text-slate-500">
                        {v.uploadedByName} · {formatDate(v.at)} · {fileSize(v.size)}
                        {v.note && ` · ${v.note}`}
                      </span>
                    </span>
                    {shown?.id === v.id && <span className="text-micro font-semibold text-blue-700">Showing</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {d.canEdit && !d.archivedAt && <NewVersion doc={d} />}
        </div>
      )}
    </Drawer>
  );
}

type Expiry = '' | 'soon' | 'expired';

/** M12 document store: folder tree, search, tags, expiry, versions and access by role. */
export function DocumentsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const openId = useSearchParam('doc');
  const [place, setPlace] = useState<Place>({});
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [expiry, setExpiry] = useState<Expiry>('');
  const [archived, setArchived] = useState(false);
  const [uploading, setUploading] = useState(false);
  const tree = useQuery({ queryKey: [...DMS_KEY, 'tree'], queryFn: () => api<DmsTree>('/api/dms/tree') });
  const params = new URLSearchParams();
  if (place.category) params.set('category', place.category);
  if (place.entityId) params.set(place.category === 'project' || place.category === 'jv_land' ? 'projectId' : 'partyId', place.entityId);
  if (place.folder !== undefined) params.set('folder', place.folder);
  if (tag) params.set('tag', tag);
  if (expiry) params.set('expiringDays', expiry === 'expired' ? '0' : '30');
  if (archived) params.set('archived', '1');
  const list = useQuery({ queryKey: [...DMS_KEY, 'list', params.toString()], queryFn: () => api<DmsDoc[]>(`/api/dms/documents?${params.toString()}`) });
  const canUpload = !!me && can(me.role, 'dms.upload');
  const open = (id: string | null) => void navigate({ to: '/documents', search: (id ? { doc: id } : {}) as never, replace: !id });

  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter(
    (d) =>
      (expiry !== 'expired' || (d.daysToExpiry ?? 1) < 0) &&
      (!needle || `${d.title} ${d.description ?? ''} ${d.tags.join(' ')} ${d.filename ?? ''} ${d.partyName ?? ''} ${d.projectCode ?? ''} ${d.folder ?? ''}`.toLowerCase().includes(needle)),
  );
  const t = tree.data;
  const cat = place.category ? t?.categories.find((c) => c.category === place.category) : undefined;
  const heading = cat ? [cat.label, cat.entities.find((e) => e.id === place.entityId)?.name, place.folder].filter(Boolean).join(' › ') : archived ? 'Archive' : 'All documents';

  const columns: Column<DmsDoc>[] = [
    {
      header: 'Document',
      cell: (d) => (
        <div className="flex w-[17rem] items-center gap-3 xl:w-[22rem]">
          <FileIcon mime={d.mime} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-slate-900" title={d.title}>
              {d.title}
            </p>
            <p className="truncate text-label text-slate-500">
              {d.filename} · {fileSize(d.size)}
              {d.currentVersion > 1 && ` · v${d.currentVersion}`}
            </p>
            {d.tags.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {d.tags.slice(0, 3).map((x) => (
                  <Badge key={x} tone="blue" size="sm">
                    {x}
                  </Badge>
                ))}
                {d.tags.length > 3 && <span className="text-micro text-slate-400">+{d.tags.length - 3}</span>}
              </div>
            )}
          </div>
        </div>
      ),
    },
    { header: 'Folder', hideOnSmall: true, cell: (d) => <span className="block max-w-[11rem] truncate text-slate-600 xl:max-w-[15rem]" title={placeLabel(d)}>{placeLabel(d)}</span> },
    {
      header: 'Expiry',
      cell: (d) =>
        d.expiryDate ? (
          <div className="flex flex-col items-start gap-1">
            <span className="whitespace-nowrap text-slate-600 tabular-nums">{formatDate(d.expiryDate)}</span>
            <ExpiryBadge days={d.daysToExpiry} date={d.expiryDate} />
          </div>
        ) : (
          <span className="text-slate-400">—</span>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Documents"
        description="Drawings, approvals, agreements, KYC and statutory papers in one place, with versions and expiry reminders."
        actions={
          canUpload && (
            <Button icon={FileUp} onClick={() => setUploading(true)}>
              Upload
            </Button>
          )
        }
      />
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:gap-4">
          <StatCard className="col-span-2 sm:col-span-1" label="Documents" value={t?.total ?? 0} sub={t ? `${t.categories.filter((c) => c.count > 0).length} folders in use` : undefined} icon={Files} tone="blue" loading={tree.isPending} />
          <button type="button" className="h-full text-left" onClick={() => setExpiry(expiry === 'soon' ? '' : 'soon')} aria-pressed={expiry === 'soon'}>
            <StatCard label="Expiring in 30 days" value={t?.expiringSoon ?? 0} sub="Renew and upload a new version" icon={Clock} tone="amber" loading={tree.isPending} className={cn('h-full', expiry === 'soon' && 'ring-2 ring-amber-400')} />
          </button>
          <button type="button" className="h-full text-left" onClick={() => setExpiry(expiry === 'expired' ? '' : 'expired')} aria-pressed={expiry === 'expired'}>
            <StatCard label="Expired" value={t?.expired ?? 0} sub="Out of date now" icon={TimerOff} tone="red" loading={tree.isPending} className={cn('h-full', expiry === 'expired' && 'ring-2 ring-red-400')} />
          </button>
        </div>
        <ErrorBanner error={tree.error ?? list.error} />
        <div className="grid items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="hidden rounded-xl border border-slate-200 bg-white p-2 shadow-card lg:block">
            {t ? (
              <FolderTree tree={t} place={place} onPick={(p) => { setPlace(p); setArchived(false); }} />
            ) : (
              <div className="space-y-2 p-2">
                {Array.from({ length: 7 }, (_, i) => (
                  <Skeleton key={i} className="h-6 w-full" />
                ))}
              </div>
            )}
            <div className="mt-2 border-t border-slate-100 pt-2">
              <TreeButton active={archived} label="Archive" icon={Archive} onClick={() => { setArchived(!archived); setPlace({}); }} />
            </div>
          </aside>
          <div className="min-w-0 space-y-3">
            <div className="flex items-center gap-1.5 text-sm text-slate-500">
              <FolderOpen className="size-4" aria-hidden="true" />
              <span className="font-medium text-slate-900">{heading}</span>
              {place.category && (
                <button type="button" className="ml-1 text-blue-600 hover:underline" onClick={() => setPlace({})}>
                  Clear
                </button>
              )}
            </div>
            <DataTable
              label="Documents"
              columns={columns}
              rows={rows}
              rowKey={(d) => d.id}
              loading={list.isPending}
              pageSize={25}
              onRowClick={(d) => open(d.id)}
              rowLabel={(d) => `Open ${d.title}`}
              toolbar={
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Select aria-label="Folder" wrapperClassName="w-full sm:w-48 lg:hidden" value={place.category ?? ''} onChange={(e) => setPlace(e.target.value ? { category: e.target.value as DmsCategory } : {})}>
                    <option value="">All folders</option>
                    {(t?.categories ?? []).map((c) => (
                      <option key={c.category} value={c.category}>
                        {DMS_CATEGORY_LABEL[c.category]} ({c.count})
                      </option>
                    ))}
                  </Select>
                  <SearchInput value={q} onChange={setQ} placeholder="Search title, tag, file, party…" className="min-w-0 flex-1" />
                  <Select aria-label="Tag" wrapperClassName="w-full sm:w-40" value={tag} onChange={(e) => setTag(e.target.value)}>
                    <option value="">All tags</option>
                    {(t?.tags ?? []).map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </Select>
                </div>
              }
              empty={{
                icon: expiry ? ShieldAlert : FolderOpen,
                title: expiry ? 'Nothing expiring' : 'No documents here yet',
                description: expiry ? 'No document in this view expires within 30 days.' : 'Upload drawings, approvals, agreements or KYC papers into this folder.',
                action: canUpload && !expiry ? (
                  <Button icon={FileUp} onClick={() => setUploading(true)}>
                    Upload
                  </Button>
                ) : undefined,
              }}
              mobileCard={(d) => (
                <div className="flex items-start gap-3">
                  <FileIcon mime={d.mime} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900">{d.title}</p>
                    <p className="truncate text-label text-slate-500">{placeLabel(d)}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <ExpiryBadge days={d.daysToExpiry} date={d.expiryDate} />
                      {d.tags.slice(0, 2).map((x) => (
                        <Badge key={x} tone="blue" size="sm">
                          {x}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <ChevronRight className="mt-2 size-4 shrink-0 text-slate-300" aria-hidden="true" />
                </div>
              )}
            />
          </div>
        </div>
      </div>
      {uploading && (
        <UploadDialog
          place={place}
          onClose={() => setUploading(false)}
          onSaved={(id) => {
            setUploading(false);
            open(id);
          }}
        />
      )}
      {openId && <DocumentDrawer key={openId} id={openId} onClose={() => open(null)} />}
    </div>
  );
}
