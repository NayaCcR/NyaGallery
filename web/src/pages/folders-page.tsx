import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, FolderHeart, Plus, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, useToast } from "@nayaccr/ui";
import { EmptyHint, Page, PageHeading, Section } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { TagChip } from "@/components/ui/tag-chip";
import { api, hasPermission } from "@/lib/api";
import type { VirtualFolder } from "@/lib/types";

export function FoldersPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [name, setName] = useState("");
  const [group, setGroup] = useState("custom");
  const [queryStr, setQueryStr] = useState("");
  const [description, setDescription] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["virtual-folders"],
    queryFn: () => api.listVirtualFolders(),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api.upsertVirtualFolder({ name: name.trim(), group: group.trim() || "custom", query: queryStr.trim(), description: description.trim() }),
    onSuccess: () => {
      setName("");
      setQueryStr("");
      setDescription("");
      void qc.invalidateQueries({ queryKey: ["virtual-folders"] });
      toast({ variant: "success", title: t("虚拟目录已保存", "Virtual folder saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteMutation = useMutation({
    mutationFn: (folderName: string) => api.deleteVirtualFolder(folderName),
    onSuccess: () => {
      setPendingDelete(null);
      void qc.invalidateQueries({ queryKey: ["virtual-folders"] });
      toast({ variant: "success", title: t("已删除虚拟目录", "Virtual folder deleted") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const folders = listQuery.data || [];
  const grouped = folders.reduce<Record<string, VirtualFolder[]>>((acc, vf) => {
    (acc[vf.group || "custom"] ||= []).push(vf);
    return acc;
  }, {});
  const canEdit = hasPermission(user, "edit_tags");

  return (
    <Page width="default">
      <PageHeading
        icon={<FolderHeart className="h-5 w-5" />}
        title={t("虚拟目录", "Folders")}
        count={folders.length}
        description={t("保存常用的标签查询，一键回到筛选视图，不移动任何文件。", "Saved tag queries for one-click browsing — files never move.")}
      />

      {canEdit && (
        <Section icon={<Plus className="h-4 w-4" />} title={t("新建目录", "New folder")} bodyClassName="space-y-2">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_160px]">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("名称，如 横屏壁纸", "Name, e.g. Wallpapers")} />
            <Input value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t("分组", "Group")} />
          </div>
          <Input value={queryStr} onChange={(e) => setQueryStr(e.target.value)} placeholder="meta:landscape -rating:r18" className="font-mono" />
          <div className="flex gap-2">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("说明（可选）", "Description (optional)")} />
            <Button size="sm" className="h-9 shrink-0" onClick={() => saveMutation.mutate()} disabled={!name.trim() || !queryStr.trim() || saveMutation.isPending}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("保存", "Save")}
            </Button>
          </div>
        </Section>
      )}

      {listQuery.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="skeleton h-28 rounded-2xl" />
          ))}
        </div>
      ) : folders.length === 0 ? (
        <EmptyHint
          icon={<FolderHeart className="h-6 w-6" />}
          title={t("还没有虚拟目录", "No folders yet")}
          description={t("把常用的标签组合保存下来，下次一键进入。", "Save a tag combination you use often for one-click access.")}
        />
      ) : (
        <div className="space-y-6">
          {Object.entries(grouped).map(([groupName, list]) => (
            <section key={groupName} className="space-y-2.5">
              <p className="ng-eyebrow px-1">{groupName}</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((vf) => (
                  <div key={vf.name} className="ng-surface ng-surface-hover group relative flex flex-col p-4">
                    <Link to="/" search={{ q: vf.query }} className="absolute inset-0 rounded-[inherit]" aria-label={vf.name} />
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                          <FolderHeart className="h-4 w-4" />
                        </span>
                        <p className="truncate font-semibold">{vf.name}</p>
                      </div>
                      {canEdit ? (
                        <button
                          type="button"
                          onClick={() => setPendingDelete(vf.name)}
                          className="ng-icon-btn relative z-10 h-7 w-7 opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                          title={t("删除", "Delete")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <ArrowRight className="h-4 w-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                      )}
                    </div>
                    {vf.description && <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{vf.description}</p>}
                    <div className="mt-3 flex flex-wrap gap-1">
                      {vf.query
                        .split(/\s+/)
                        .filter(Boolean)
                        .map((tok) => (
                          <TagChip key={tok} tag={tok} size="xs" />
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        variant="destructive"
        title={t("删除虚拟目录？", "Delete folder?")}
        description={t(`「${pendingDelete ?? ""}」只是一条保存的查询，删除不会影响任何作品。`, `"${pendingDelete ?? ""}" is only a saved query; no works are affected.`)}
        confirmLabel={t("删除", "Delete")}
        cancelLabel={t("取消", "Cancel")}
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (pendingDelete) deleteMutation.mutate(pendingDelete);
        }}
      />
    </Page>
  );
}
