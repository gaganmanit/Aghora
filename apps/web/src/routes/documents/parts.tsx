import { can, dmsDocumentCreateSchema, DMS_CATEGORIES, DMS_CATEGORY_LABEL, DMS_FOLDER_SUGGESTIONS, DMS_PARTY_CATEGORY, ROLES, type DmsCategory, type Role, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { Building2, Eye, ExternalLink, FileImage, FileText, FileUp, HardHat, Handshake, MapPinned, Scale, Store, Users } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api, apiBlob, ApiError, fetchMe, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Checkbox, cn, Dialog, Field, formatIstDate, Input, Select, Spinner, Textarea, toast } from '../../components/ui';
import { DMS_KEY, type DmsDoc, type DmsSiteStatus, type DmsVersion, type Place } from './types';
import type { Party, Project } from '../masters/types';
import { assertDocumentUploadIdentity, documentFileIdentity, forgetDocumentUpload, readDocumentUpload, rememberDocumentFile, rememberedDocumentFile, storeDocumentUpload, type DocumentUploadIdentity, type PendingDocumentUpload } from './documentUploadRecovery';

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
export function UploadDialog(props: { place: Place; onClose: () => void; onSaved: (id: string) => void; onPending?: () => void }) {
  const me = useMe().data;
  if (!me) return <Spinner />;
  return <UploadEditor {...props} me={me} />;
}

function UploadEditor({ place, me, onClose, onSaved, onPending }: { place: Place; me: SessionUser; onClose: () => void; onSaved: (id: string) => void; onPending?: () => void }) {
  const qc = useQueryClient();
  const [actorId] = useState(me.id);
  const currentActor = useRef(me.id), mounted = useRef(true), actionLock = useRef(false), postStarted = useRef(false);
  currentActor.current = me.id;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [recovery, setRecovery] = useState<{ pending: PendingDocumentUpload | null; error: unknown }>(() => {
    try { return { pending: readDocumentUpload(actorId), error: null }; }
    catch (error) { return { pending: null, error }; }
  });
  const pending = recovery.pending;
  const supervisor = me.role === 'supervisor';
  const projectRead = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects'), retry: false, refetchOnWindowFocus: 'always' });
  const projects = (projectRead.data ?? []).filter(p => !supervisor || me.projectIds.includes(p.id));
  // Supervisors file under their projects only, and may not list parties.
  const partyList = useQuery({ queryKey: ['parties', 'all', actorId], queryFn: () => api<Party[]>('/api/parties'), enabled: !supervisor, retry: false, refetchOnWindowFocus: 'always' });
  const parties = partyList.data ?? [];
  const listId = useId();
  const [file, setFile] = useState<File | null>(() => rememberedDocumentFile(pending));
  const [category, setCategory] = useState<DmsCategory>(pending?.meta.category ?? (supervisor ? 'project' : place.category ?? 'project'));
  const [entityId, setEntityId] = useState(pending?.meta.projectId ?? pending?.meta.partyId ?? place.entityId ?? '');
  const [title, setTitle] = useState(pending?.meta.title ?? '');
  const [folder, setFolder] = useState(pending?.meta.folder ?? place.folder ?? '');
  const [tags, setTags] = useState(pending?.meta.tags.join(', ') ?? '');
  const [expiry, setExpiry] = useState(pending?.meta.expiryDate ?? '');
  const [description, setDescription] = useState(pending?.meta.description ?? '');
  const [roles, setRoles] = useState<Role[]>(pending?.meta.allowedRoles ?? []);
  const partyType = DMS_PARTY_CATEGORY[category];
  const needsProject = category === 'project';
  const [checkedAccess, setCheckedAccess] = useState(!pending);
  const [privateRequest, setPrivateRequest] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [localError, setLocalError] = useState<unknown>(null);
  const [checkingFile, setCheckingFile] = useState(false);
  const sameActor = me.id === actorId;
  const showError = (error: unknown) => {
    setNotFound(false);
    if (error instanceof ApiError && ([401, 403, 404].includes(error.status) || error.code === 'DOCUMENT_OPERATOR_CHANGED')) setPrivateRequest(true);
  };
  const restore = (record: PendingDocumentUpload) => {
    setRecovery({ pending: record, error: null }); setFile(rememberedDocumentFile(record));
    setCategory(record.meta.category); setEntityId(record.meta.projectId ?? record.meta.partyId ?? ''); setTitle(record.meta.title);
    setFolder(record.meta.folder ?? ''); setTags(record.meta.tags.join(', ')); setExpiry(record.meta.expiryDate ?? '');
    setDescription(record.meta.description ?? ''); setRoles(record.meta.allowedRoles); setCheckedAccess(false); onPending?.();
  };
  const ensureActor = () => {
    if (!mounted.current || currentActor.current !== actorId) throw new ApiError(409, 'DOCUMENT_OPERATOR_CHANGED', RECOVERY.otherLogin('document upload'));
  };
  const checkAccess = async (meta: PendingDocumentUpload['meta']) => {
    ensureActor();
    const fresh = await fetchMe(); ensureActor();
    if (fresh.id !== actorId || !can(fresh.role, 'dms.upload')) throw new ApiError(409, 'DOCUMENT_OPERATOR_CHANGED', RECOVERY.loginOrAccessChanged('document upload'));
    qc.setQueryData(['me'], fresh);
    if (fresh.role === 'supervisor' && (meta.category !== 'project' || !meta.projectId || !fresh.projectIds.includes(meta.projectId))) {
      throw new ApiError(403, 'DOCUMENT_PROJECT_UNAVAILABLE', RECOVERY.siteUnavailable('document upload'));
    }
    if (meta.projectId) {
      const permitted = await api<Project[]>('/api/projects'); ensureActor(); qc.setQueryData(['projects'], permitted);
      if (!permitted.some(p => p.id === meta.projectId)) throw new ApiError(403, 'DOCUMENT_PROJECT_UNAVAILABLE', RECOVERY.siteUnavailable('document upload'));
    }
    if (meta.partyId) {
      const permitted = await api<Party[]>('/api/parties'); ensureActor(); qc.setQueryData(['parties', 'all', actorId], permitted);
      if (!permitted.some(p => p.id === meta.partyId && p.type === DMS_PARTY_CATEGORY[meta.category])) throw new ApiError(403, 'DOCUMENT_PARTY_UNAVAILABLE', 'You no longer have access to the party for this document upload. Your entries are still here. Ask the office to check your access.');
    }
  };
  const confirm = async (identity: DocumentUploadIdentity, record: PendingDocumentUpload) => {
    assertDocumentUploadIdentity(identity, record);
    forgetDocumentUpload(record); onPending?.();
    if (mounted.current) { setRecovery({ pending: null, error: null }); setFile(null); }
    // The request proves identity. Current metadata and versions are read afresh by the drawer.
    await qc.invalidateQueries({ queryKey: DMS_KEY });
    if (mounted.current && currentActor.current === actorId) { toast.success('Document confirmed'); onSaved(identity.id); }
  };
  const run = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (attempt: { file: File; meta: PendingDocumentUpload['meta']; requestId: string; record?: PendingDocumentUpload }) => {
      postStarted.current = false;
      const existing = readDocumentUpload(actorId);
      if (existing && existing.requestId !== attempt.requestId) {
        restore(existing); throw new ApiError(409, 'DOCUMENT_UPLOAD_PENDING', RECOVERY.earlierFirst('document upload'));
      }
      const record: PendingDocumentUpload = attempt.record ?? { version: 1, actorId, requestId: attempt.requestId, meta: attempt.meta, file: await documentFileIdentity(attempt.file) };
      ensureActor(); storeDocumentUpload(record, attempt.file);
      setRecovery({ pending: record, error: null }); onPending?.();
      await checkAccess(record.meta); setCheckedAccess(true); setPrivateRequest(false); setNotFound(false);
      const form = new FormData();
      form.append('meta', JSON.stringify(record.meta)); form.append('requestId', record.requestId); form.append('expectedOperatorId', actorId); form.append('file', attempt.file);
      ensureActor(); postStarted.current = true;
      const identity = await api<DocumentUploadIdentity>('/api/dms/documents', { method: 'POST', body: form });
      await confirm(identity, record);
    },
    onError: (error, attempt) => {
      showError(error);
      if (postStarted.current && error instanceof ApiError && [400, 413, 415, 422].includes(error.status)) {
        try {
          const record = readDocumentUpload(actorId);
          if (record?.requestId === attempt.requestId) { forgetDocumentUpload(record); setRecovery({ pending: null, error: null }); onPending?.(); }
        } catch { /* Preserve uncertain recovery if local storage cannot be cleared. */ }
      }
    },
    onSettled: () => { actionLock.current = false; postStarted.current = false; },
  });
  const check = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async () => {
      if (!pending) return;
      setNotFound(false); await checkAccess(pending.meta);
      let identity: DocumentUploadIdentity;
      try { identity = await api<DocumentUploadIdentity>(`/api/dms/documents/requests/${pending.requestId}?${new URLSearchParams({ expectedOperatorId: actorId })}`); }
      catch (error) {
        if (error instanceof ApiError && error.status === 404 && error.code === 'DOCUMENT_REQUEST_NOT_FOUND') {
          setCheckedAccess(true); setPrivateRequest(false); setNotFound(true); return;
        }
        throw error;
      }
      await confirm(identity, pending);
    },
    onError: showError,
    onSettled: () => { actionLock.current = false; },
  });
  const busy = run.isPending || check.isPending || checkingFile;
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The upload button stays visible below the scrollable form on a phone.
    // Bring the result back into view even after the user filled the last field.
    if (pending && !busy) confirmation.current?.scrollIntoView?.({ block: 'start' });
  }, [pending, busy, notFound]);
  const frozen = !!pending || busy;
  const masterError = (entityId && (needsProject || category === 'jv_land') ? projectRead.error : null) ?? (partyType ? partyList.error : null);
  const missingProject = !!entityId && (needsProject || category === 'jv_land') && projectRead.isSuccess && !projects.some(p => p.id === entityId);
  const missingParty = !!entityId && !!partyType && partyList.isSuccess && !parties.some(p => p.id === entityId);
  const denied = masterError instanceof ApiError && [401, 403, 404].includes(masterError.status);
  const permittedActor = sameActor && can(me.role, 'dms.upload') && (!pending || !supervisor || (category === 'project' && me.projectIds.includes(entityId)));
  useEffect(() => {
    if (pending && (denied || missingProject || missingParty || !permittedActor)) setPrivateRequest(true);
  }, [pending, denied, missingProject, missingParty, permittedActor]);
  const reveal = permittedActor && !denied && !privateRequest && (!pending || checkedAccess) && !missingProject && !missingParty;
  const ready = sameActor && !!file && (!needsProject || !!entityId) && (!partyType || !!entityId) && !masterError && !missingProject && !missingParty && !recovery.error;
  const begin = () => {
    if (actionLock.current || frozen || !ready || !file) return;
    const parsed = dmsDocumentCreateSchema.safeParse({
      title: title.trim() || file.name.replace(/\.[a-z0-9]+$/i, ''), category,
      projectId: needsProject || category === 'jv_land' ? entityId || null : null, partyId: partyType ? entityId || null : null,
      folder: folder.trim() || null, description: description.trim() || null,
      tags: tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean), expiryDate: expiry || null, allowedRoles: roles,
    });
    if (!parsed.success) { setLocalError(new ApiError(422, 'VALIDATION', parsed.error.issues[0]?.message ?? 'Check the document details')); return; }
    actionLock.current = true; setLocalError(null); check.reset();
    run.mutate({ file, meta: parsed.data, requestId: crypto.randomUUID() });
  };
  const checkSaved = () => {
    if (actionLock.current || !pending || !sameActor) return;
    actionLock.current = true; setLocalError(null); run.reset(); check.mutate();
  };
  const retryUpload = () => {
    if (actionLock.current || !pending || !file || !notFound || !reveal || masterError) return;
    actionLock.current = true; setLocalError(null); check.reset();
    run.mutate({ file, meta: pending.meta, requestId: pending.requestId, record: pending });
  };
  const selectFile = async (next: File | null) => {
    if (actionLock.current || !sameActor) return;
    if (!pending) { setFile(next); setLocalError(null); return; }
    if (file || !next) return;
    actionLock.current = true; setCheckingFile(true); setLocalError(null);
    try {
      const actual = await documentFileIdentity(next); ensureActor();
      if (actual.filename !== pending.file.filename || actual.size !== pending.file.size || actual.sha256 !== pending.file.sha256) {
        throw new ApiError(409, 'DOCUMENT_FILE_CHANGED', 'This file does not match the original upload. Select the original file to retry.');
      }
      rememberDocumentFile(pending, next); setFile(next);
    } catch (error) { setLocalError(error); }
    finally { actionLock.current = false; setCheckingFile(false); }
  };
  const resultError = localError ?? check.error ?? run.error ?? recovery.error ?? masterError;
  const showErrorBanner = !pending || resultError instanceof ApiError || !!localError || !!recovery.error;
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
          {!pending && <Button icon={FileUp} disabled={!ready || busy} loading={run.isPending} onClick={begin}>Upload</Button>}
        </>
      }
    >
      <div className="space-y-4">
        {pending && (
          <div ref={confirmation} className="scroll-mt-3 space-y-3">
            <div role="status">
              <Callout tone="warning" title="Was the document saved?">
                {notFound ? RECOVERY.notFound('document') + ' To send it again, tap Retry this upload.'
                  : check.isError ? RECOVERY.notChecked('document')
                  : RECOVERY.unsure('document')}
              </Callout>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" className="max-w-full whitespace-normal" disabled={busy || !sameActor} loading={check.isPending} onClick={checkSaved}>Check saved document</Button>
              {notFound && <Button disabled={!file || busy || !reveal || !!masterError} loading={run.isPending} onClick={retryUpload}>Retry this upload</Button>}
            </div>
          </div>
        )}
        {!sameActor && <Callout tone="warning" title="You signed in as someone else"><p className="recovery">{RECOVERY.otherLogin('document upload')}</p></Callout>}
        {showErrorBanner && <ErrorBanner error={resultError} shownBelow={!sameActor ? ['DOCUMENT_OPERATOR_CHANGED'] : undefined} />}
        {!!recovery.error && <Button variant="secondary" onClick={() => { try { const record = readDocumentUpload(actorId); if (record) restore(record); else setRecovery({ pending: null, error: null }); } catch (error) { setRecovery(previous => ({ ...previous, error })); } }}>Try again</Button>}
        {!reveal && sameActor && <p className="text-sm text-slate-600">{RECOVERY.checkingAccess('document upload')}</p>}
        {reveal && <>
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-4 hover:border-blue-400 hover:bg-blue-50/40">
          <FileUp className="size-7 shrink-0 text-slate-400" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-slate-900">{file ? file.name : pending ? pending.file.filename : 'Choose a file or take a photo'}</span>
            <span className="text-label text-slate-500">{file ? (file.size < 1024 ? `${file.size} bytes` : `${(file.size / 1024).toFixed(0)} KB`) : 'PDF, JPEG, PNG or WebP'}</span>
          </span>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="sr-only" aria-label={pending && !file ? 'Reselect original file' : 'File'} disabled={busy || !!pending && !!file} onChange={e => void selectFile(e.target.files?.[0] ?? null)} />
        </label>
        <Field label="Title" hint="Leave blank to use the file name">
          <Input value={title} disabled={frozen} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Building permission, Ward 12" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Folder" required>
            <Select value={category} disabled={supervisor || frozen} onChange={(e) => { setCategory(e.target.value as DmsCategory); setEntityId(''); setFolder(''); }}>
              {DMS_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {DMS_CATEGORY_LABEL[c]}
                </option>
              ))}
            </Select>
          </Field>
          {(needsProject || category === 'jv_land') && (
            <Field label="Project" required={needsProject} hint={category === 'jv_land' ? 'Optional' : undefined}>
              <Select value={entityId} disabled={frozen} onChange={(e) => setEntityId(e.target.value)}>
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
              <Select value={entityId} disabled={frozen} onChange={(e) => setEntityId(e.target.value)}>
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
            <Input list={listId} value={folder} disabled={frozen} maxLength={80} onChange={(e) => setFolder(e.target.value)} placeholder={DMS_FOLDER_SUGGESTIONS[category][0]} />
            <datalist id={listId}>
              {DMS_FOLDER_SUGGESTIONS[category].map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </Field>
          <Field label="Expiry date" hint="Reminders 30 and 7 days before, and on the day">
            <Input type="date" value={expiry} disabled={frozen} onChange={(e) => setExpiry(e.target.value)} />
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated, e.g. rera, approval">
          <Input value={tags} disabled={frozen} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <Field label="Description" hint="Optional">
          <Textarea rows={2} value={description} disabled={frozen} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {!supervisor && <AccessPicker value={roles} onChange={setRoles} disabled={frozen} />}
        </>}
      </div>
    </Dialog>
  );
}


/**
 * Pass 8, 4.5: a project drawing "sent to site". An owner or manager turns it on; each new version
 * then reaches the project's supervisors and managers, who press Seen on site. The office sees who
 * has, and who has not after a day.
 */
export function SitePanel({
  doc,
  onSaved,
}: {
  doc: DmsDoc & Partial<DmsSiteStatus> & { versions: DmsVersion[] };
  /**
   * Called with the revision this switch replaced and the revision its save made, once the fresh
   * document is read, so open forms move on with it only if no one else changed it in between.
   */
  onSaved?: (replaced: string, saved: string) => void;
}) {
  const qc = useQueryClient();
  const me = useMe().data;
  const current = doc.versions.find((v) => v.version === doc.currentVersion) ?? doc.versions[0];
  const refresh = () => qc.invalidateQueries({ queryKey: DMS_KEY });
  const toggle = useMutation({
    mutationFn: (sendToSite: boolean) =>
      api<DmsDoc>(`/api/dms/documents/${doc.id}`, { method: 'PATCH', headers: { 'if-match': JSON.stringify(doc.updatedAt) }, body: { sendToSite } }),
    onSuccess: async (saved, _on, ctx) => {
      await refresh();
      onSaved?.(ctx.replaced, saved.updatedAt);
    },
    onMutate: () => ({ replaced: doc.updatedAt }),
  });
  const seen = useMutation({
    mutationFn: (versionId: string) => api<{ seenAt: string }>(`/api/dms/versions/${versionId}/seen`, { method: 'POST' }),
    onSuccess: refresh,
  });
  if (doc.category !== 'project' || !me) return null;
  const sending = !!doc.sendToSite;
  const canSwitch = doc.canEdit && !doc.archivedAt && (me.role === 'owner' || me.role === 'manager');
  const asked = sending && !doc.seenByMe && !!current && (me.role === 'supervisor' || me.role === 'manager');
  const seenBy = doc.seenBy ?? [];
  const late = doc.notSeenSince24h ?? [];
  return (
    <section aria-labelledby="dms-site" className="space-y-2 rounded-xl border border-slate-200 p-3">
      <h3 id="dms-site" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <HardHat className="size-4 text-slate-400" aria-hidden="true" /> On site
      </h3>
      <ErrorBanner error={toggle.error ?? seen.error} />
      <p className="text-sm text-slate-600">
        {sending ? 'New versions of this document go to the site. Site supervisors press Seen on site.' : 'New versions are not sent to the site.'}
      </p>
      {canSwitch && (
        <Checkbox
          label="Send new versions to the site"
          checked={sending}
          disabled={toggle.isPending}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
      )}
      {asked && (
        <Button variant="secondary" icon={Eye} loading={seen.isPending} aria-label={`Seen on site: version ${current!.version}`} onClick={() => seen.mutate(current!.id)}>
          Seen on site
        </Button>
      )}
      {sending && doc.seenByMe && current && <p className="text-sm text-emerald-700">You marked version {current.version} seen.</p>}
      {seenBy.length > 0 && (
        <div>
          <p className="text-label font-medium text-slate-500">Seen version {current?.version} on site</p>
          <ul className="text-sm text-slate-800">
            {seenBy.map((s) => (
              <li key={s.name + s.at}>
                <span>{s.name}</span> <span className="text-slate-500">· {formatIstDate(s.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {late.length > 0 && (
        <Callout tone="warning" role="status">
          Not seen after 24 hours: {late.join(', ')}
        </Callout>
      )}
    </section>
  );
}
