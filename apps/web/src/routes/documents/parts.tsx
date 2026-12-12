import { DMS_CATEGORIES, DMS_CATEGORY_LABEL, DMS_FOLDER_SUGGESTIONS, DMS_PARTY_CATEGORY, ROLES, type DmsCategory, type Role } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { Building2, ExternalLink, FileImage, FileText, FileUp, HardHat, Handshake, MapPinned, Scale, Store, Users } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { api, apiBlob } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Checkbox, cn, Dialog, Field, Input, Select, Spinner, Textarea, toast } from '../../components/ui';
import { useProjects } from '../../masterData';
import { DMS_KEY, type DmsDoc, type Place } from './types';
import type { Party } from '../masters/types';

export const CATEGORY_ICON: Record<DmsCategory, LucideIcon> = {
  project: HardHat,
  jv_land: MapPinned,
  client: Handshake,
  vendor: Store,
  contractor: Users,
  statutory: Scale,
  company: Building2,
};

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Manager', accountant: 'Accountant', supervisor: 'Site supervisor' };

export function FileIcon({ mime, className }: { mime: string | null; className?: string }) {
  const image = mime?.startsWith('image/');
  const Icon = image ? FileImage : FileText;
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', image ? 'bg-sky-50 text-sky-600' : 'bg-red-50 text-red-600', className)}>
      <Icon className="size-[18px]" aria-hidden="true" />
    </span>
  );
}

export function ExpiryBadge({ days, date }: { days: number | null; date: string | null }) {
  if (days === null || !date) return null;
  if (days < 0)
    return (
      <Badge tone="red" size="sm" dot>
        Expired {-days}d ago
      </Badge>
    );
  if (days === 0)
    return (
      <Badge tone="red" size="sm" dot>
        Expires today
      </Badge>
    );
  if (days <= 30)
    return (
      <Badge tone="amber" size="sm" dot>
        {days}d left
      </Badge>
    );
  return null;
}

/** The location of a document as words: "Projects › P-1 › Drawings". */
export function placeLabel(d: Pick<DmsDoc, 'category' | 'projectCode' | 'partyName' | 'folder'>) {
  return [DMS_CATEGORY_LABEL[d.category], d.projectCode ?? d.partyName, d.folder].filter(Boolean).join(' › ');
}

/** An object URL for a blob, revoked when it changes or the component unmounts. */
function useObjectUrl(blob: Blob | undefined) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** Inline preview: images are shown; a PDF opens in the browser's viewer in a new tab. */
export function Preview({ versionId, mime, filename }: { versionId: string; mime: string; filename: string }) {
  const image = mime.startsWith('image/');
  const blob = useQuery({ queryKey: [...DMS_KEY, 'file', versionId], queryFn: () => apiBlob(`/api/dms/versions/${versionId}/file`), enabled: image, staleTime: Infinity });
  const url = useObjectUrl(blob.data);
  const [error, setError] = useState<unknown>(null);
  const openPdf = async () => {
    setError(null);
    const tab = window.open('', '_blank');
    try {
      const u = URL.createObjectURL(await apiBlob(`/api/dms/versions/${versionId}/file`));
      if (tab) tab.location.href = u;
      else window.location.assign(u);
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
    } catch (e) {
      tab?.close();
      setError(e);
    }
  };
  if (image)
    return (
      <div className="flex min-h-48 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#fff_0%_50%)] bg-[length:16px_16px]">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" title="Open full size">
            <img src={url} alt={filename} className="max-h-[360px] w-auto object-contain" />
          </a>
        ) : blob.isError ? (
          <ErrorBanner error={blob.error} />
        ) : (
          <Spinner />
        )}
      </div>
    );
  return (
    <div className="flex items-center gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
      <FileIcon mime={mime} className="size-12" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-900">{filename}</p>
        <p className="text-label text-slate-500">PDF document</p>
        <ErrorBanner error={error} />
      </div>
      <Button variant="secondary" icon={ExternalLink} onClick={() => void openPdf()}>
        Open
      </Button>
    </div>
  );
}

/** Roles that may open a document (the owner always may; none ticked = office roles). */
export function AccessPicker({ value, onChange, disabled }: { value: Role[]; onChange: (r: Role[]) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1.5 text-sm font-medium text-slate-700">Who can open it</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {ROLES.filter((r) => r !== 'owner').map((r) => (
          <Checkbox key={r} label={ROLE_LABEL[r]} checked={value.includes(r)} onChange={(e) => onChange(e.target.checked ? [...value, r] : value.filter((x) => x !== r))} />
        ))}
      </div>
      <p className="mt-1.5 text-label text-slate-500">{value.length === 0 ? 'Nothing ticked: owner, managers and accountants (the office).' : 'The owner can always open it.'}</p>
    </fieldset>
  );
}

/** Upload a new document into the store (multipart: details as JSON, then the file). */
export function UploadDialog({ place, onClose, onSaved }: { place: Place; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const supervisor = me?.role === 'supervisor';
  const projects = (useProjects().data ?? []).filter((p) => !supervisor || me!.projectIds.includes(p.id));
  // Supervisors file under their projects only, and may not list parties.
  const partyList = useQuery({ queryKey: ['parties', 'all'], queryFn: () => api<Party[]>('/api/parties'), enabled: !!me && !supervisor });
  const parties = partyList.data ?? [];
  const listId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState<DmsCategory>(supervisor ? 'project' : (place.category ?? 'project'));
  const [entityId, setEntityId] = useState(place.entityId ?? '');
  const [title, setTitle] = useState('');
  const [folder, setFolder] = useState(place.folder ?? '');
  const [tags, setTags] = useState('');
  const [expiry, setExpiry] = useState('');
  const [description, setDescription] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const partyType = DMS_PARTY_CATEGORY[category];
  const needsProject = category === 'project';
  const run = useMutation({
    mutationFn: () => {
      const meta = {
        title: title.trim() || file!.name.replace(/\.[a-z0-9]+$/i, ''),
        category,
        projectId: needsProject || category === 'jv_land' ? entityId || null : null,
        partyId: partyType ? entityId || null : null,
        folder: folder.trim() || null,
        description: description.trim() || null,
        tags: tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
        expiryDate: expiry || null,
        allowedRoles: roles,
      };
      const form = new FormData();
      form.append('meta', JSON.stringify(meta));
      form.append('file', file!);
      return api<DmsDoc>('/api/dms/documents', { method: 'POST', body: form });
    },
    onSuccess: async (d) => {
      await qc.invalidateQueries({ queryKey: DMS_KEY });
      toast.success('Document filed', placeLabel({ category: d.category, projectCode: projects.find((p) => p.id === d.projectId)?.code ?? null, partyName: parties.find((p) => p.id === d.partyId)?.name ?? null, folder: d.folder }));
      onSaved(d.id);
    },
  });
  const ready = !!file && (!needsProject || !!entityId) && (!partyType || !!entityId);
  return (
    <Dialog
      title="Upload a document"
      icon={FileUp}
      size="lg"
      description="PDF or a photo (JPEG, PNG, WebP), up to 25 MB. Later copies are added as new versions of the same document."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={FileUp} disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>
            Upload
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-4 hover:border-blue-400 hover:bg-blue-50/40">
          <FileUp className="size-7 shrink-0 text-slate-400" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-slate-900">{file ? file.name : 'Choose a file or take a photo'}</span>
            <span className="text-label text-slate-500">{file ? `${(file.size / 1024).toFixed(0)} KB` : 'PDF, JPEG, PNG or WebP'}</span>
          </span>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="sr-only" aria-label="File" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <Field label="Title" hint="Leave blank to use the file name">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Building permission, Ward 12" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Folder" required>
            <Select value={category} disabled={supervisor} onChange={(e) => { setCategory(e.target.value as DmsCategory); setEntityId(''); setFolder(''); }}>
              {DMS_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {DMS_CATEGORY_LABEL[c]}
                </option>
              ))}
            </Select>
          </Field>
          {(needsProject || category === 'jv_land') && (
            <Field label="Project" required={needsProject} hint={category === 'jv_land' ? 'Optional' : undefined}>
              <Select value={entityId} onChange={(e) => setEntityId(e.target.value)}>
                <option value="">{needsProject ? 'Choose…' : 'None'}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {partyType && (
            <Field label={partyType === 'client' ? 'Client' : partyType === 'vendor' ? 'Vendor' : 'Contractor'} required>
              <Select value={entityId} onChange={(e) => setEntityId(e.target.value)}>
                <option value="">Choose…</option>
                {parties
                  .filter((p) => p.type === partyType)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
          <Field label="Sub-folder" hint="Pick one or type your own">
            <Input list={listId} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={DMS_FOLDER_SUGGESTIONS[category][0]} />
            <datalist id={listId}>
              {DMS_FOLDER_SUGGESTIONS[category].map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </Field>
          <Field label="Expiry date" hint="Reminders 30 and 7 days before, and on the day">
            <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated, e.g. rera, approval">
          <Input value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <Field label="Description" hint="Optional">
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {!supervisor && <AccessPicker value={roles} onChange={setRoles} />}
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

