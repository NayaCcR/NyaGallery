import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ImageOff, Link2, Plus, Users } from "lucide-react";
import { Button, Input, SegmentedControl, SelectMenu, useToast } from "@nayaccr/ui";
import { MasonryGrid } from "@/components/gallery/masonry-grid";
import { EmptyHint, Page, PageHeading, Section } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api, hasPermission } from "@/lib/api";
import { hashHue, tagToneStyle } from "@/lib/tag-style";

export function EntitiesPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [typeFilter, setTypeFilter] = useState("all");
  const [newType, setNewType] = useState("artist");
  const [newEntityId, setNewEntityId] = useState("");
  const [newName, setNewName] = useState("");

  const listQuery = useQuery({
    queryKey: ["entities", typeFilter],
    queryFn: () => api.listEntities({ type: typeFilter === "all" ? undefined : typeFilter }),
  });

  const createMutation = useMutation({
    mutationFn: () => api.upsertEntity({ type: newType, entity_id: newEntityId.trim(), name: newName.trim() }),
    onSuccess: () => {
      setNewEntityId("");
      setNewName("");
      void qc.invalidateQueries({ queryKey: ["entities"] });
      toast({ variant: "success", title: t("实体已保存", "Entity saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const items = listQuery.data || [];
  const typeLabel = (type: string) =>
    ({ artist: t("画师", "Artist"), character: t("角色", "Character"), series: t("系列", "Series"), tag: t("标签", "Tag") })[type] || type;

  return (
    <Page width="default">
      <PageHeading
        icon={<Users className="h-5 w-5" />}
        title={t("实体", "Entities")}
        count={items.length}
        description={t("按画师、角色、系列聚合作品。", "Group works by artist, character and series.")}
        actions={
          <SegmentedControl
            ariaLabel={t("实体类型", "Entity type")}
            size="sm"
            value={typeFilter}
            onValueChange={setTypeFilter}
            options={[
              { value: "all", label: t("全部", "All") },
              { value: "artist", label: t("画师", "Artists") },
              { value: "character", label: t("角色", "Characters") },
              { value: "series", label: t("系列", "Series") },
            ]}
          />
        }
      />

      {hasPermission(user, "edit_tags") && (
        <Section icon={<Plus className="h-4 w-4" />} title={t("新建实体", "New entity")}>
          <div className="grid gap-2 sm:grid-cols-[140px_minmax(0,1fr)_minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <SelectMenu
                ariaLabel={t("实体类型", "Entity type")}
                fullWidth
                value={newType}
                onValueChange={setNewType}
                options={[
                  { value: "artist", label: t("画师", "Artist") },
                  { value: "character", label: t("角色", "Character") },
                  { value: "series", label: t("系列", "Series") },
                  { value: "tag", label: t("标签", "Tag") },
                ]}
              />
            </div>
            <Input value={newEntityId} onChange={(e) => setNewEntityId(e.target.value)} placeholder={t("标识，如 pixiv_112233", "ID, e.g. pixiv_112233")} />
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("显示名称", "Display name")} />
            <Button size="sm" className="h-9" onClick={() => createMutation.mutate()} disabled={!newEntityId.trim() || !newName.trim() || createMutation.isPending}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("保存", "Save")}
            </Button>
          </div>
        </Section>
      )}

      {listQuery.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton h-20 rounded-2xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyHint
          icon={<Users className="h-6 w-6" />}
          title={t("暂无实体", "No entities yet")}
          description={t("创建画师、角色或系列后，可以把相关作品关联到一起浏览。", "Create an artist, character or series to group related works.")}
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((e) => (
            <Link key={e.id} to="/entities/$id" params={{ id: e.id }} className="ng-surface ng-surface-hover flex items-center gap-3 p-4">
              <span className="ng-avatar h-11 w-11 text-base" style={{ ["--avatar-h" as string]: String(hashHue(e.name)) }}>
                {e.name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{e.name}</p>
                <div className="mt-1 flex items-center gap-1.5">
                  <span
                    style={tagToneStyle(e.type === "tag" ? "general" : e.type)}
                    className="ng-tag inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium"
                  >
                    <span className="ng-tag-dot" />
                    {typeLabel(e.type)}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">{e.entity_id}</span>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className="ng-num text-lg font-semibold leading-none">{e.asset_count}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">{t("作品", "works")}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </Page>
  );
}

export function EntityDetailPage({ entityId }: { entityId: string }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [linkInput, setLinkInput] = useState("");

  const entityQuery = useQuery({
    queryKey: ["entities", "detail", entityId],
    queryFn: () => api.getEntity(entityId),
  });
  const assetsQuery = useQuery({
    queryKey: ["entities", "assets", entityId],
    queryFn: () => api.entityAssets(entityId, 60, 0),
  });

  const linkMutation = useMutation({
    mutationFn: () =>
      api.linkEntityAssets(
        entityId,
        linkInput
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    onSuccess: (res) => {
      setLinkInput("");
      void qc.invalidateQueries({ queryKey: ["entities", "assets", entityId] });
      void qc.invalidateQueries({ queryKey: ["entities", "detail", entityId] });
      toast({ variant: "success", title: t(`已关联 ${res.linked} 件作品`, `Linked ${res.linked} work(s)`) });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const entity = entityQuery.data;
  const items = assetsQuery.data?.items || [];
  const fitMode = user?.preferences.view_fit ?? "fill";

  return (
    <Page width="wide">
      <Link
        to="/entities"
        className="inline-flex h-8 w-fit items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {t("全部实体", "All entities")}
      </Link>

      <header className="ng-surface flex flex-wrap items-center gap-4 p-5">
        <span
          className="ng-avatar h-16 w-16 text-2xl"
          style={{ ["--avatar-h" as string]: String(hashHue(entity?.name || entityId)) }}
        >
          {(entity?.name || "?").slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="ng-title truncate">{entity ? entity.name : t("实体详情", "Entity")}</h1>
          {entity && (
            <p className="mt-1 font-mono text-xs text-muted-foreground">
              {entity.type}:{entity.entity_id}
            </p>
          )}
        </div>
        {entity && (
          <div className="text-right">
            <p className="ng-num text-2xl font-semibold leading-none">{entity.asset_count}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("件作品", "works")}</p>
          </div>
        )}
      </header>

      {hasPermission(user, "edit_tags") && (
        <div className="ng-toolbar">
          <Link2 className="ml-2 h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            placeholder={t("粘贴作品 Key 关联到此实体（空格或逗号分隔）", "Paste asset keys to link (space or comma separated)")}
            className="h-9 min-w-0 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground/80"
          />
          <Button size="sm" onClick={() => linkMutation.mutate()} disabled={!linkInput.trim() || linkMutation.isPending}>
            {t("关联", "Link")}
          </Button>
        </div>
      )}

      {assetsQuery.isLoading ? (
        <div className="skeleton h-64 rounded-2xl" />
      ) : items.length === 0 ? (
        <EmptyHint icon={<ImageOff className="h-6 w-6" />} title={t("还没有关联作品", "No linked works yet")} />
      ) : (
        <MasonryGrid assets={items} fitMode={fitMode} collapseWorks={false} />
      )}
    </Page>
  );
}
