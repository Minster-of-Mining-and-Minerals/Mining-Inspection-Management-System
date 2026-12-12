"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useBreadcrumbTitleEffect } from "@/hooks/useBreadcrumbTitleEffect";
import { toast } from "sonner";
import { ArrowLeft, ChevronDown, ChevronRight, Copy, Edit, FilePlus2, Landmark, PencilLine, Power, Share2, Trash2 } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import Loading01 from "@/features/template/component/Loading/Loading01";
import { usePermissions } from "@/hooks/usePermissions";
import {
  useCopyFormMutation,
  useCreateDraftMutation,
  useDeleteFormMutation,
  useDiscardDraftMutation,
  useGetFormByIdQuery,
  useGetFormVersionQuery,
  useGetVersionEditsQuery,
  useUpdateFormMutation,
  useUpdateFormSharesMutation,
} from "@/redux/api/formApi";
import { useSectorFilter } from "@/components/common/SectorFilter";
import { FormDetail as FormDetailType, FormVersionMeta, VERSION_STATUS_LABEL } from "@/redux/types/form";
import { formatDate } from "@/utils/date";
import { EditMode, FormEditor } from "./FormEditor";
import { FormPreview } from "./FormPreview";
import { AssignmentsPanel } from "./AssignmentsPanel";

type Tab = "questions" | "preview" | "assignments" | "versions";

export default function FormDetail() {
  const { formId } = useParams<{ formId: string }>();
  const router = useRouter();
  const { check } = usePermissions();
  const mayEdit = check({ allPermissions: ["FORMS:UPDATE"] });
  const mayPublish = check({ allPermissions: ["FORMS:PUBLISH"] });
  const canAssign = check({ allPermissions: ["FORMS:ASSIGN"] });
  const mayEditLive = check({ allPermissions: ["FORMS:EDIT_LIVE"] });
  const canCreate = check({ allPermissions: ["FORMS:CREATE"] });
  const mayDelete = check({ allPermissions: ["FORMS:DELETE"] });
  const { isCentral } = useSectorFilter();

  const { data: form, isLoading, isError } = useGetFormByIdQuery(formId, { skip: !formId });
  useBreadcrumbTitleEffect(form?.name, formId);
  const [createDraft, { isLoading: startingDraft }] = useCreateDraftMutation();
  const [discardDraft, { isLoading: discarding }] = useDiscardDraftMutation();
  const [updateForm, { isLoading: toggling }] = useUpdateFormMutation();
  const [tab, setTab] = useState<Tab>("questions");
  const [editing, setEditing] = useState<EditMode | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [viewVersion, setViewVersion] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (isLoading) return <Loading01 />;
  if (isError || !form) return <div className="p-8 text-center text-red-600">Checklist not found.</div>;

  // A ministry checklist is changed by the central admin only; sectors use it as it is or copy it
  const canEdit = mayEdit && form.can_change;
  const canPublish = mayPublish && form.can_change;
  const canEditLive = mayEditLive && form.can_change;
  // Sectors never see a Delete button on a ministry checklist (it isn't theirs)
  const showDelete = mayDelete && form.can_change;

  // ---------- the editor takes over the page ----------
  if (editing) {
    const source = editing === "draft" ? form.draft : form.published;
    if (!source) return <Loading01 />; // e.g. right after moving live changes into a new draft
    return (
      <FormEditor
        key={`${editing}-${source.version_id}`}
        form={form}
        mode={editing}
        canPublish={canPublish}
        onExit={() => setEditing(null)}
        onSwitchToDraft={() => setEditing("draft")}
      />
    );
  }

  const working = form.draft ?? form.published;
  const tabs: { key: Tab; label: string }[] = [
    { key: "questions", label: "Questions" },
    { key: "preview", label: "Preview" },
    { key: "assignments", label: `Applies to (${form.assignment_count})` },
    { key: "versions", label: `Versions (${form.versions.length})` },
  ];

  const startNewVersion = async () => {
    setChoosing(false);
    if (!form.draft) {
      try {
        await createDraft(form.form_id).unwrap();
      } catch (e: any) {
        return toast.error(e?.data?.message || "Could not start a new version.");
      }
    }
    setEditing("draft");
  };

  /** Edit button: admins choose; everyone else gets a new version. */
  const onEdit = () => {
    if (form.draft || !form.published) return setEditing("draft");
    if (canEditLive) return setChoosing(true);
    startNewVersion();
  };

  const discard = async () => {
    if (!window.confirm(`Discard draft version ${form.draft?.version_number}? Its changes will be lost.`)) return;
    try {
      await discardDraft(form.form_id).unwrap();
      toast.success("Draft discarded.");
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not discard the draft.");
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="outline" size="icon" onClick={() => router.push("/forms")} aria-label="Back to checklists">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-primary">{form.name}</h1>
          {form.name_am && (
            <p lang="am" className="text-slate-600">
              {form.name_am}
            </p>
          )}
          <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
            {form.code && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600">{form.code}</span>}
            {form.published ? (
              <span className="rounded-full bg-green-100 px-2 py-0.5 font-medium text-green-800">Current: version {form.published.version_number}</span>
            ) : (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">Not published yet</span>
            )}
            {form.draft && <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800">Draft version {form.draft.version_number}</span>}
            {!form.is_active && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-500">Inactive</span>}
          </div>
        </div>
        {(canEdit || showDelete) && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="gap-2"
              disabled={toggling}
              onClick={async () => {
                try {
                  await updateForm({ id: form.form_id, data: { is_active: !form.is_active } }).unwrap();
                  toast.success(form.is_active ? "Checklist deactivated: no new inspections will use it." : "Checklist activated.");
                } catch (e: any) {
                  toast.error(e?.data?.message || "Could not change the status.");
                }
              }}
            >
              <Power className="h-4 w-4" /> {form.is_active ? "Deactivate" : "Activate"}
            </Button>
            <Button variant="outline" className="gap-2" onClick={() => setEditingDetails(true)}>
              <Edit className="h-4 w-4" /> Name
            </Button>
            {showDelete && (
              <Button variant="outline" className="gap-2 border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => setDeleting(true)}>
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {form.is_ministry && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm">
          <Landmark className="h-5 w-5 shrink-0 text-indigo-700" />
          <div className="mr-auto min-w-0 text-indigo-950">
            {isCentral ? (
              <>
                <p className="font-semibold">Ministry checklist</p>
                <p className="text-indigo-900/80">
                  {form.shared_with.length
                    ? `Shared with ${form.shared_with.map((s) => s.name).join(", ")}. They can use it as it is or make their own copy; only the central admin changes it.`
                    : "Not shared with any sector yet."}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold">From the ministry</p>
                <p className="text-indigo-900/80">
                  Only the central admin changes it. Use it as it is (Applies to, then Schedules), or make your own copy to change it for your sector.
                </p>
              </>
            )}
          </div>
          {isCentral && mayEdit && (
            <Button variant="outline" className="gap-2 bg-white" onClick={() => setSharing(true)}>
              <Share2 className="h-4 w-4" /> Share with sectors
            </Button>
          )}
          {!isCentral && canCreate && form.published && (
            <Button variant="outline" className="gap-2 bg-white" onClick={() => setCopying(true)}>
              <Copy className="h-4 w-4" /> Make a copy
            </Button>
          )}
        </div>
      )}

      {form.copied_from && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-600">
          <Copy className="h-4 w-4 shrink-0 text-slate-500" />
          <span>
            Copied from{" "}
            {form.copied_from.can_open && form.copied_from.form_id ? (
              <Link href={`/forms/${form.copied_from.form_id}`} className="font-medium text-primary hover:underline">
                {form.copied_from.name}
              </Link>
            ) : (
              <strong>{form.copied_from.name}</strong>
            )}
            {form.copied_from.version_number && ` version ${form.copied_from.version_number}`}. Changes here stay in your sector.
          </span>
          {form.copied_from.update_available && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
              The ministry has published version {form.copied_from.latest_version_number}
            </span>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 overflow-x-auto border-b">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`-mb-px shrink-0 border-b-2 px-4 py-2 text-sm font-semibold ${tab === t.key ? "border-golden-bright text-primary" : "border-transparent text-slate-500 hover:text-primary"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "questions" && (
        <div className="space-y-4">
          {form.draft && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
              <p className="mr-auto text-amber-900">
                <strong>Draft version {form.draft.version_number}</strong> is being prepared ({form.draft.summary.questions} questions, last saved{" "}
                {formatDate(form.draft.updated_at)}).
                {form.published && ` Inspections keep using version ${form.published.version_number} until it is published.`}
              </p>
              {canEdit && (
                <>
                  {form.published && (
                    <Button variant="outline" className="gap-2" onClick={discard} disabled={discarding}>
                      <Trash2 className="h-4 w-4" /> Discard draft
                    </Button>
                  )}
                  <Button className="gap-2" onClick={() => setEditing("draft")}>
                    <Edit className="h-4 w-4" /> Continue editing
                  </Button>
                </>
              )}
            </div>
          )}

          {form.published ? (
            <>
              {!form.draft && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
                  <p className="mr-auto text-slate-600">
                    Version {form.published.version_number} is current
                    {(form.published.inspection_count ?? 0) > 0 && ` and has ${form.published.inspection_count} submitted inspection(s)`}.
                  </p>
                  {canEdit && (
                    <Button onClick={onEdit} disabled={startingDraft} className="gap-2">
                      <Edit className="h-4 w-4" /> {startingDraft ? "Starting…" : "Edit checklist"}
                    </Button>
                  )}
                </div>
              )}
              <FormPreview definition={form.published.definition} />
            </>
          ) : (
            !form.draft && <p className="py-10 text-center text-sm text-slate-500">No questions yet.</p>
          )}
        </div>
      )}

      {tab === "preview" &&
        (working ? (
          <>
            {form.draft && <p className="text-xs text-amber-700">Showing draft version {form.draft.version_number}.</p>}
            <FormPreview definition={working.definition} />
          </>
        ) : (
          <p className="py-10 text-center text-sm text-slate-500">Nothing to preview yet.</p>
        ))}

      {tab === "assignments" && <AssignmentsPanel formId={form.form_id} canAssign={canAssign} hasPublished={!!form.published} isMinistry={form.is_ministry} />}

      {tab === "versions" && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <ul className="divide-y">
            {form.versions.map((v) => (
              <VersionRow key={v.version_id} formId={form.form_id} version={v} onView={() => setViewVersion(v.version_id)} />
            ))}
          </ul>
        </section>
      )}

      {choosing && form.published && (
        <EditChoiceDialog
          form={form}
          busy={startingDraft}
          onNewVersion={startNewVersion}
          onLive={() => {
            setChoosing(false);
            setEditing("live");
          }}
          onClose={() => setChoosing(false)}
        />
      )}
      {viewVersion && <OldVersionDialog formId={form.form_id} versionId={viewVersion} onClose={() => setViewVersion(null)} />}
      {editingDetails && <FormDetailsDialog form={form} onClose={() => setEditingDetails(false)} />}
      {deleting && <DeleteDialog form={form} onClose={() => setDeleting(false)} onDeleted={() => router.push("/forms")} />}
      {sharing && <ShareDialog form={form} onClose={() => setSharing(false)} />}
      {copying && <CopyDialog form={form} onClose={() => setCopying(false)} onCopied={(id) => router.push(`/forms/${id}`)} />}
    </div>
  );
}

/** Delete a checklist nothing uses yet; otherwise explain why not and offer to deactivate it. */
function DeleteDialog({ form, onClose, onDeleted }: { form: FormDetailType; onClose: () => void; onDeleted: () => void }) {
  const [deleteForm, { isLoading }] = useDeleteFormMutation();
  const [updateForm, { isLoading: deactivating }] = useUpdateFormMutation();
  const { can_delete, reason } = form.delete_check;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const versions = form.versions.length;

  const remove = async () => {
    try {
      await deleteForm(form.form_id).unwrap();
      toast.success(`Checklist "${form.name}" deleted.`);
      onClose();
      onDeleted();
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not delete the checklist.");
    }
  };

  const deactivate = async () => {
    try {
      await updateForm({ id: form.form_id, data: { is_active: false } }).unwrap();
      toast.success("Checklist deactivated: no new inspections will use it.");
      onClose();
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not deactivate the checklist.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{can_delete ? `Delete "${form.name}"?` : "This checklist can't be deleted"}</DialogTitle>
          <DialogDescription>
            {can_delete
              ? `Its ${plural(versions, "version")}${form.assignment_count ? ` and ${plural(form.assignment_count, "\"Applies to\" rule")}` : ""} will be removed. This can't be undone.`
              : reason}
          </DialogDescription>
        </DialogHeader>
        {can_delete && form.is_ministry && (
          <p className="text-sm text-slate-600">Copies that sectors made from it stay; they just lose the &quot;Copied from&quot; link.</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading || deactivating}>
            {can_delete ? "Cancel" : "Close"}
          </Button>
          {can_delete ? (
            <Button onClick={remove} disabled={isLoading} className="gap-2 bg-red-600 text-white hover:bg-red-700">
              <Trash2 className="h-4 w-4" /> {isLoading ? "Deleting…" : "Delete checklist"}
            </Button>
          ) : (
            form.is_active &&
            form.delete_check.schedules + form.delete_check.inspections > 0 && (
              <Button onClick={deactivate} disabled={deactivating} className="gap-2">
                <Power className="h-4 w-4" /> {deactivating ? "Deactivating…" : "Deactivate instead"}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Central admin: the sectors that can use a ministry checklist. */
function ShareDialog({ form, onClose }: { form: FormDetailType; onClose: () => void }) {
  const [save, { isLoading }] = useUpdateFormSharesMutation();
  const { options } = useSectorFilter();
  const sectors = options.filter((o) => o.value !== "all");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(form.shared_with.map((s) => s.sector_node_id)));
  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const submit = async () => {
    try {
      await save({ id: form.form_id, sector_ids: [...chosen] }).unwrap();
      toast.success(chosen.size ? `Shared with ${chosen.size} sector${chosen.size === 1 ? "" : "s"}.` : "Not shared with any sector.");
      onClose();
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not save the sharing.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share with sectors</DialogTitle>
          <DialogDescription>
            Chosen sectors see this checklist and can use it as it is or make their own copy. A sector still using it (assignments, schedules or open
            inspections) can&apos;t be removed.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {sectors.map((s) => (
            <li key={s.value}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-slate-50">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={chosen.has(s.value)} onChange={() => toggle(s.value)} />
                {s.label}
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isLoading}>
            {isLoading ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A sector's own copy of a ministry checklist, from its current version. */
function CopyDialog({ form, onClose, onCopied }: { form: FormDetailType; onClose: () => void; onCopied: (id: string) => void }) {
  const [copyForm, { isLoading }] = useCopyFormMutation();
  const [name, setName] = useState(`${form.name} (copy)`);
  const [nameAm, setNameAm] = useState(form.name_am ?? "");
  const [code, setCode] = useState("");

  const submit = async () => {
    if (name.trim().length < 3) return toast.error("Give the copy a name.");
    try {
      const copy = await copyForm({ id: form.form_id, name: name.trim(), name_am: nameAm.trim() || null, code: code.trim() || null }).unwrap();
      toast.success("Copy made. It is your sector's own checklist: change it as you need.");
      onClose();
      onCopied(copy.form_id);
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not make the copy.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Make your own copy</DialogTitle>
          <DialogDescription>
            The copy starts with version {form.published?.version_number}&apos;s questions and belongs to your sector, so you can edit and publish it. The ministry
            checklist and inspections already done with it don&apos;t change.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cp-name">Name (English) *</Label>
            <Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cp-name-am">ስም (አማርኛ)</Label>
            <Input id="cp-name-am" lang="am" value={nameAm} onChange={(e) => setNameAm(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cp-code">Code</Label>
            <Input id="cp-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. GIE-FMC" className="max-w-48 font-mono" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isLoading}>
            {isLoading ? "Copying…" : "Make the copy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Admin only: change the form through a new version, or directly in the current one. */
function EditChoiceDialog({
  form,
  busy,
  onNewVersion,
  onLive,
  onClose,
}: {
  form: FormDetailType;
  busy: boolean;
  onNewVersion: () => void;
  onLive: () => void;
  onClose: () => void;
}) {
  const v = form.published!;
  const inspections = v.inspection_count ?? 0;
  const Option = ({ icon, title, text, onClick, recommended }: { icon: React.ReactNode; title: string; text: string; onClick: () => void; recommended?: boolean }) => (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`flex w-full items-start gap-3 rounded-xl border-2 p-4 text-left hover:border-primary ${recommended ? "border-primary/40" : "border-slate-200"}`}
    >
      <span className="mt-0.5 text-primary">{icon}</span>
      <span>
        <span className="block font-semibold text-slate-900">
          {title}
          {recommended && <span className="ml-2 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Recommended</span>}
        </span>
        <span className="mt-1 block text-sm text-slate-600">{text}</span>
      </span>
    </button>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>How do you want to edit?</DialogTitle>
          <DialogDescription>
            Version {v.version_number} is current{inspections > 0 ? ` and has ${inspections} submitted inspection(s)` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Option
            recommended
            icon={<FilePlus2 className="h-5 w-5" />}
            title={`New version (${v.version_number + 1})`}
            text={`Make changes in a draft, saved as you go. Inspections keep using version ${v.version_number} until you publish.`}
            onClick={onNewVersion}
          />
          <Option
            icon={<PencilLine className="h-5 w-5" />}
            title={`Edit version ${v.version_number} directly`}
            text={
              inspections > 0
                ? "For small fixes: wording, translations, hints, order and new optional questions. Removing questions or changing scores needs a new version."
                : "No inspections use it yet, so any change is allowed. Every edit is recorded in the version history."
            }
            onClick={onLive}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function VersionRow({ formId, version: v, onView }: { formId: string; version: FormVersionMeta; onView: () => void }) {
  const [open, setOpen] = useState(false);
  const edits = v.edit_count ?? 0;
  const { data: history, isFetching } = useGetVersionEditsQuery({ formId, versionId: v.version_id }, { skip: !open });
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-24 font-semibold text-slate-900">Version {v.version_number}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${v.status === "published" ? "bg-green-100 text-green-800" : v.status === "draft" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}
        >
          {VERSION_STATUS_LABEL[v.status]}
        </span>
        <span className="text-slate-500">
          {v.summary.sections} sections · {v.summary.questions} questions
        </span>
        <span className="text-slate-500">{v.published_at ? `published ${formatDate(v.published_at)}` : `edited ${formatDate(v.updated_at)}`}</span>
        {edits > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-primary hover:underline">
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {edits} direct edit{edits === 1 ? "" : "s"}
          </button>
        )}
        {v.status === "retired" && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onView}>
            View
          </Button>
        )}
      </div>
      {v.change_note && <p className="mt-1 pl-[6.75rem] text-xs text-slate-600">{v.change_note}</p>}
      {open && (
        <ul className="ml-[6.75rem] mt-2 space-y-1 border-l-2 border-violet-200 pl-3 text-xs text-slate-600">
          {isFetching && !history ? (
            <li>Loading…</li>
          ) : (
            history?.map((e) => (
              <li key={e.edit_id}>
                <span className="text-slate-400">{formatDate(e.created_at)}</span> · {e.editor?.full_name ?? "Unknown"}: {e.summary}
                {e.note && <span className="italic"> — {e.note}</span>}
              </li>
            ))
          )}
        </ul>
      )}
    </li>
  );
}

function OldVersionDialog({ formId, versionId, onClose }: { formId: string; versionId: string; onClose: () => void }) {
  const { data, isLoading } = useGetFormVersionQuery({ formId, versionId });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{data ? `Version ${data.version_number} (old)` : "Loading…"}</DialogTitle>
          <DialogDescription>Inspections done with this version show these questions.</DialogDescription>
        </DialogHeader>
        {isLoading || !data ? <Loading01 /> : <FormPreview definition={data.definition} />}
      </DialogContent>
    </Dialog>
  );
}

function FormDetailsDialog({ form, onClose }: { form: FormDetailType; onClose: () => void }) {
  const [updateForm, { isLoading }] = useUpdateFormMutation();
  const [name, setName] = useState(form.name);
  const [nameAm, setNameAm] = useState(form.name_am ?? "");
  const [code, setCode] = useState(form.code ?? "");
  const [description, setDescription] = useState(form.description ?? "");

  const save = async () => {
    if (name.trim().length < 3) return toast.error("Give the checklist a name.");
    try {
      await updateForm({ id: form.form_id, data: { name: name.trim(), name_am: nameAm.trim() || null, code: code.trim() || null, description: description.trim() || null } }).unwrap();
      toast.success("Saved.");
      onClose();
    } catch (e: any) {
      toast.error(e?.data?.message || "Could not save.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Checklist name and description</DialogTitle>
          <DialogDescription>These apply to all versions.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="fd-name">Name (English) *</Label>
            <Input id="fd-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fd-name-am">ስም (አማርኛ)</Label>
            <Input id="fd-name-am" lang="am" value={nameAm} onChange={(e) => setNameAm(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fd-code">Code</Label>
            <Input id="fd-code" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-48 font-mono" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fd-desc">Description</Label>
            <textarea
              id="fd-desc"
              rows={4}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={isLoading}>
            {isLoading ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
