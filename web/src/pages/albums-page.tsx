import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  FolderPlus,
  Images,
  Lock,
  Plus,
  Share2,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CopyButton,
  Input,
  SelectMenu,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from "@nayaccr/ui";
import { MasonryGrid } from "@/components/gallery/masonry-grid";
import { EmptyHint, Page, PageHeading, Section } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";

export function AlbumsPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [albumName, setAlbumName] = useState("");
  const [albumDesc, setAlbumDesc] = useState("");
  const [albumVis, setAlbumVis] = useState<"private" | "public">("private");

  const [groupName, setGroupName] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [inviteUser, setInviteUser] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");

  const albumsQuery = useQuery({
    queryKey: ["albums", "list"],
    queryFn: () => api.listAlbums(),
  });
  const groupsQuery = useQuery({
    queryKey: ["groups", "list"],
    queryFn: () => api.listGroups(),
    enabled: Boolean(user),
  });
  const invitesQuery = useQuery({
    queryKey: ["groups", "invites"],
    queryFn: () => api.listMyGroupInvites(),
    enabled: Boolean(user),
  });
  const groupDetailQuery = useQuery({
    queryKey: ["groups", "detail", selectedGroupId],
    queryFn: () => api.getGroup(selectedGroupId!),
    enabled: Boolean(user && selectedGroupId),
  });

  const createAlbumMutation = useMutation({
    mutationFn: () => api.createAlbum({ name: albumName.trim(), description: albumDesc.trim(), visibility: albumVis }),
    onSuccess: () => {
      setAlbumName("");
      setAlbumDesc("");
      void qc.invalidateQueries({ queryKey: ["albums"] });
      toast({ variant: "success", title: t("相册已创建", "Album created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const createGroupMutation = useMutation({
    mutationFn: () => api.createGroup(groupName.trim(), groupDesc.trim()),
    onSuccess: (g) => {
      setGroupName("");
      setGroupDesc("");
      setSelectedGroupId(g.id);
      void qc.invalidateQueries({ queryKey: ["groups"] });
      toast({ variant: "success", title: t("群组已创建", "Group created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const inviteMutation = useMutation({
    mutationFn: () => api.inviteGroupMember(selectedGroupId!, inviteUser.trim(), inviteRole),
    onSuccess: () => {
      setInviteUser("");
      void qc.invalidateQueries({ queryKey: ["groups", "detail", selectedGroupId] });
      toast({ variant: "success", title: t("已发送入群邀请", "Invite sent") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const respondInviteMutation = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) => api.respondGroupInvite(id, accept),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ["groups"] });
      void qc.invalidateQueries({ queryKey: ["albums"] });
      toast({ variant: "success", title: vars.accept ? t("已加入群组", "Joined group") : t("已拒绝邀请", "Invite declined") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const updateMemberMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: "admin" | "member" }) =>
      api.updateGroupMember(selectedGroupId!, userId, role),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["groups", "detail", selectedGroupId] }),
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const removeMemberMutation = useMutation({
    mutationFn: (userId: string) => api.removeGroupMember(selectedGroupId!, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["groups"] });
      void qc.invalidateQueries({ queryKey: ["groups", "detail", selectedGroupId] });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: string) => api.deleteGroup(id),
    onSuccess: () => {
      setSelectedGroupId(null);
      void qc.invalidateQueries({ queryKey: ["groups"] });
      toast({ variant: "success", title: t("群组已删除", "Group deleted") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const pendingInvites = invitesQuery.data || [];

  return (
    <Page width="default">
      <PageHeading
        icon={<Images className="h-5 w-5" />}
        title={t("共享相册与群组", "Albums & Share Groups")}
        description={t("创建作品合集、配置群组协作权限（只读 / 上传 / 编辑）或生成相册公开分享页。", "Organize artworks into shared albums with group ACLs or public share links.")}
      />

      <Tabs defaultValue="albums">
        <TabsList>
          <TabsTrigger value="albums">
            <Images className="mr-1.5 h-3.5 w-3.5" />
            {t(`共享相册 (${albumsQuery.data?.length ?? 0})`, `Albums (${albumsQuery.data?.length ?? 0})`)}
          </TabsTrigger>
          {user && (
            <TabsTrigger value="groups">
              <Users className="mr-1.5 h-3.5 w-3.5" />
              {t(`群组与邀请 (${(groupsQuery.data?.length ?? 0)})`, `Groups (${groupsQuery.data?.length ?? 0})`)}
              {pendingInvites.length > 0 && (
                <Badge variant="primary" className="ml-1.5 px-1.5 py-0 text-[10px]">
                  {pendingInvites.length}
                </Badge>
              )}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="albums" className="mt-4 space-y-4">
          {user && (
            <Section icon={<FolderPlus className="h-4 w-4" />} title={t("新建相册", "New Album")} bodyClassName="space-y-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <Input value={albumName} onChange={(e) => setAlbumName(e.target.value)} placeholder={t("相册名称", "Album name")} />
                <Input value={albumDesc} onChange={(e) => setAlbumDesc(e.target.value)} placeholder={t("简介（可选）", "Description")} />
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <SelectMenu
                      ariaLabel={t("可见性", "Visibility")}
                      fullWidth
                      value={albumVis}
                      onValueChange={(v) => setAlbumVis(v as "private" | "public")}
                      options={[
                        { value: "private", label: t("私密 / 仅群组", "Private / Groups") },
                        { value: "public", label: t("公开可见", "Public") },
                      ]}
                    />
                  </div>
                  <Button size="sm" onClick={() => createAlbumMutation.mutate()} disabled={!albumName.trim() || createAlbumMutation.isPending}>
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    {t("创建", "Create")}
                  </Button>
                </div>
              </div>
            </Section>
          )}

          {(albumsQuery.data || []).length === 0 ? (
            <EmptyHint icon={<Images className="h-6 w-6" />} title={t("还没有可访问的相册", "No albums yet")} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {(albumsQuery.data || []).map((al) => (
                <Link
                  key={al.id}
                  to="/albums/$id"
                  params={{ id: al.id }}
                  className="ng-surface ng-surface-hover group overflow-hidden"
                >
                  <div className="aspect-[16/10] w-full overflow-hidden bg-muted/60">
                    {al.cover_thumb_url ? (
                      <img
                        src={al.cover_thumb_url}
                        alt={al.name}
                        className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="grid h-full w-full place-items-center text-muted-foreground">
                        <Images className="h-8 w-8 opacity-40" />
                      </div>
                    )}
                  </div>
                  <div className="space-y-1 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="truncate text-sm font-semibold">{al.name}</h3>
                      <Badge variant={al.visibility === "public" ? "success" : "secondary"}>
                        {al.visibility === "public" ? t("公开", "Public") : al.permission}
                      </Badge>
                    </div>
                    {al.description && (
                      <p className="line-clamp-1 text-xs text-muted-foreground">{al.description}</p>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      {al.asset_count} {t("张作品", "items")} · {al.owner_name || "-"}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </TabsContent>

        {user && (
          <TabsContent value="groups" className="mt-4 space-y-4">
            {pendingInvites.length > 0 && (
              <Section icon={<UserPlus className="h-4 w-4" />} title={t("待处理的群组邀请", "Pending Invites")} bodyClassName="divide-y divide-border/60 py-1">
                {pendingInvites.map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                    <div>
                      <p className="font-medium">{inv.group_name}</p>
                      <p className="text-muted-foreground">
                        {t(`由 ${inv.inviter_username} 邀请加入（角色：${inv.role}）`, `Invited by ${inv.inviter_username} as ${inv.role}`)}
                      </p>
                    </div>
                    <div className="flex gap-1.5">
                      <Button size="sm" onClick={() => respondInviteMutation.mutate({ id: inv.id, accept: true })}>
                        <Check className="mr-1 h-3.5 w-3.5" />
                        {t("接受", "Accept")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => respondInviteMutation.mutate({ id: inv.id, accept: false })}>
                        <X className="mr-1 h-3.5 w-3.5" />
                        {t("拒绝", "Decline")}
                      </Button>
                    </div>
                  </div>
                ))}
              </Section>
            )}

            <Section icon={<Users className="h-4 w-4" />} title={t("新建协作群组", "Create Share Group")} bodyClassName="space-y-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <Input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder={t("群组名称", "Group name")} />
                <Input value={groupDesc} onChange={(e) => setGroupDesc(e.target.value)} placeholder={t("简介（可选）", "Description")} />
                <Button size="sm" onClick={() => createGroupMutation.mutate()} disabled={!groupName.trim() || createGroupMutation.isPending}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" />
                  {t("创建群组", "Create Group")}
                </Button>
              </div>
            </Section>

            <div className="grid gap-4 md:grid-cols-2">
              <Card className="border-border/80 bg-card/85">
                <CardContent className="divide-y divide-border/60 p-0">
                  {(groupsQuery.data || []).length === 0 ? (
                    <p className="p-6 text-center text-xs text-muted-foreground">{t("尚未加入任何群组", "No groups yet")}</p>
                  ) : (
                    (groupsQuery.data || []).map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setSelectedGroupId(g.id)}
                        className={`flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs transition-colors hover:bg-muted/40 ${
                          selectedGroupId === g.id ? "bg-primary/10" : ""
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold">{g.name}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {g.member_count} {t("位成员", "members")} · {g.my_role}
                          </p>
                        </div>
                        <Badge variant="outline">{g.my_role}</Badge>
                      </button>
                    ))
                  )}
                </CardContent>
              </Card>

              <Card className="border-border/80 bg-card/85">
                <CardContent className="space-y-3 p-4">
                  {!selectedGroupId || !groupDetailQuery.data ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">
                      {t("点击左侧群组查看成员与发送邀请", "Select a group to manage members")}
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold">{groupDetailQuery.data.group.name}</h3>
                          <p className="text-xs text-muted-foreground">{groupDetailQuery.data.group.description || "-"}</p>
                        </div>
                        {groupDetailQuery.data.group.my_role === "owner" && (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => deleteGroupMutation.mutate(groupDetailQuery.data!.group.id)}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            {t("解散", "Delete")}
                          </Button>
                        )}
                      </div>

                      {(groupDetailQuery.data.group.my_role === "owner" || groupDetailQuery.data.group.my_role === "admin") && (
                        <div className="flex flex-wrap gap-2 border-y border-border/60 py-2.5">
                          <Input
                            value={inviteUser}
                            onChange={(e) => setInviteUser(e.target.value)}
                            placeholder={t("输入站内用户名邀请", "Username to invite")}
                            className="min-w-[140px] flex-1"
                          />
                          <div className="w-28">
                            <SelectMenu
                              ariaLabel="Role"
                              fullWidth
                              size="sm"
                              value={inviteRole}
                              onValueChange={(v) => setInviteRole(v as "member" | "admin")}
                              options={[
                                { value: "member", label: "member" },
                                { value: "admin", label: "admin" },
                              ]}
                            />
                          </div>
                          <Button size="sm" onClick={() => inviteMutation.mutate()} disabled={!inviteUser.trim() || inviteMutation.isPending}>
                            <UserPlus className="mr-1 h-3.5 w-3.5" />
                            {t("邀请", "Invite")}
                          </Button>
                        </div>
                      )}

                      <div className="divide-y divide-border/50">
                        {groupDetailQuery.data.members.map((m) => {
                          const canManage =
                            (groupDetailQuery.data!.group.my_role === "owner" || groupDetailQuery.data!.group.my_role === "admin") &&
                            m.role !== "owner";
                          return (
                            <div key={m.user_id} className="flex items-center justify-between gap-2 py-2 text-xs">
                              <div>
                                <span className="font-medium">{m.display_name || m.username}</span>
                                <span className="ml-1.5 text-muted-foreground">@{m.username}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Badge variant={m.role === "owner" ? "primary" : "secondary"}>{m.role}</Badge>
                                {canManage && (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 px-1.5 text-[11px]"
                                      onClick={() =>
                                        updateMemberMutation.mutate({
                                          userId: m.user_id,
                                          role: m.role === "admin" ? "member" : "admin",
                                        })
                                      }
                                    >
                                      {m.role === "admin" ? t("降为成员", "Demote") : t("设为管理", "Promote")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 px-1.5 text-destructive"
                                      onClick={() => removeMemberMutation.mutate(m.user_id)}
                                    >
                                      <X className="h-3 w-3" />
                                    </Button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        )}
      </Tabs>
    </Page>
  );
}

export function AlbumDetailPage({ albumId }: { albumId: string }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [keysInput, setKeysInput] = useState("");
  const [aclGroupId, setAclGroupId] = useState("");
  const [aclPerm, setAclPerm] = useState<"view" | "upload" | "edit">("view");
  const [sharePass, setSharePass] = useState("");
  const [shareDays, setShareDays] = useState("7");
  const [createdShareUrl, setCreatedShareUrl] = useState("");

  const detailQuery = useQuery({
    queryKey: ["albums", "detail", albumId],
    queryFn: () => api.getAlbum(albumId),
  });
  const groupsQuery = useQuery({
    queryKey: ["groups", "list"],
    queryFn: () => api.listGroups(),
    enabled: Boolean(user),
  });

  const addAssetsMutation = useMutation({
    mutationFn: () =>
      api.addAlbumAssets(
        albumId,
        keysInput
          .split(/[\s,，\n]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    onSuccess: (res) => {
      setKeysInput("");
      void qc.invalidateQueries({ queryKey: ["albums", "detail", albumId] });
      toast({ variant: "success", title: t(`已加入 ${res.added} 张作品`, `Added ${res.added} asset(s)`) });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const setAclMutation = useMutation({
    mutationFn: () => api.setAlbumACL(albumId, aclGroupId, aclPerm),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["albums", "detail", albumId] });
      toast({ variant: "success", title: t("群组权限已更新", "Group ACL saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const removeAclMutation = useMutation({
    mutationFn: (gid: string) => api.removeAlbumACL(albumId, gid),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["albums", "detail", albumId] }),
  });

  const createShareMutation = useMutation({
    mutationFn: () =>
      api.createAlbumShareLink(albumId, {
        password: sharePass.trim() || undefined,
        expire_days: Math.max(0, Number(shareDays) || 0),
      }),
    onSuccess: (res) => {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedShareUrl(`${origin}${res.url}`);
      setSharePass("");
      void qc.invalidateQueries({ queryKey: ["albums", "detail", albumId] });
      toast({ variant: "success", title: t("相册分享链接已生成", "Album share link created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeShareMutation = useMutation({
    mutationFn: (id: string) => api.revokeAlbumShareLink(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["albums", "detail", albumId] }),
  });

  const deleteAlbumMutation = useMutation({
    mutationFn: () => api.deleteAlbum(albumId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["albums"] });
      void navigate({ to: "/albums" });
    },
  });

  if (detailQuery.isLoading) {
    return (
      <Page width="wide">
        <div className="skeleton h-40 rounded-2xl" />
      </Page>
    );
  }
  if (!detailQuery.data) {
    return (
      <Page width="narrow">
        <EmptyHint icon={<Images className="h-6 w-6" />} title={t("无法访问此相册", "Album unavailable")} />
      </Page>
    );
  }

  const { album, assets, acl, share_links } = detailQuery.data;
  const canAdd = album.permission === "owner" || album.permission === "edit" || album.permission === "upload";
  const isOwner = album.permission === "owner";
  const fitMode = user?.preferences.view_fit ?? "fill";

  return (
    <Page width="wide">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/albums">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t("返回相册", "Albums")}
            </Button>
          </Link>
          <div>
            <h1 className="text-lg font-semibold">{album.name}</h1>
            <p className="text-xs text-muted-foreground">
              {album.description || t("共享相册", "Shared album")} · {assets.length} {t("张作品", "items")}
            </p>
          </div>
        </div>
        {isOwner && (
          <Button size="sm" variant="destructive" onClick={() => deleteAlbumMutation.mutate()}>
            <Trash2 className="mr-1.5 h-3.5 w-3.5" />
            {t("删除相册", "Delete Album")}
          </Button>
        )}
      </div>

      {canAdd && (
        <Card className="border-border/80 bg-card/85 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={keysInput}
              onChange={(e) => setKeysInput(e.target.value)}
              placeholder={t("批量加入作品：输入 asset_key（空格或逗号分隔）", "Add asset_key(s) separated by spaces or commas")}
              className="min-w-[240px] flex-1"
            />
            <Button size="sm" onClick={() => addAssetsMutation.mutate()} disabled={!keysInput.trim() || addAssetsMutation.isPending}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("加入相册", "Add Assets")}
            </Button>
          </div>
        </Card>
      )}

      {isOwner && (
        <div className="grid gap-4 md:grid-cols-2">
          <Section icon={<Shield className="h-4 w-4" />} title={t("群组共享 ACL", "Group ACL")} bodyClassName="space-y-3">
            <div className="flex flex-wrap gap-2">
              <div className="min-w-[140px] flex-1">
                <SelectMenu
                  ariaLabel={t("选择群组", "Select group")}
                  fullWidth
                  size="sm"
                  value={aclGroupId}
                  onValueChange={setAclGroupId}
                  options={[
                    { value: "", label: t("选择群组…", "Select group...") },
                    ...(groupsQuery.data || []).map((g) => ({ value: g.id, label: g.name })),
                  ]}
                />
              </div>
              <div className="w-28">
                <SelectMenu
                  ariaLabel={t("权限", "Permission")}
                  fullWidth
                  size="sm"
                  value={aclPerm}
                  onValueChange={(v) => setAclPerm(v as "view" | "upload" | "edit")}
                  options={[
                    { value: "view", label: t("只读", "View") },
                    { value: "upload", label: t("可上传", "Upload") },
                    { value: "edit", label: t("可编辑", "Edit") },
                  ]}
                />
              </div>
              <Button size="sm" onClick={() => setAclMutation.mutate()} disabled={!aclGroupId || setAclMutation.isPending}>
                {t("授权", "Grant")}
              </Button>
            </div>
            <div className="space-y-1.5">
              {acl.map((item) => (
                <div key={item.group_id} className="flex items-center justify-between rounded-lg bg-muted/45 px-2.5 py-1.5 text-xs">
                  <span className="font-medium">{item.group_name}</span>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{item.permission}</Badge>
                    <button type="button" onClick={() => removeAclMutation.mutate(item.group_id)} className="text-destructive hover:underline">
                      {t("移除", "Remove")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section icon={<Share2 className="h-4 w-4" />} title={t("相册公开链接", "Album Public Share Links")} bodyClassName="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Input type="password" value={sharePass} onChange={(e) => setSharePass(e.target.value)} placeholder={t("密码（可选）", "Password")} className="min-w-[120px] flex-1" />
              <Input type="number" min={0} value={shareDays} onChange={(e) => setShareDays(e.target.value)} placeholder={t("天数", "Days")} className="w-24" />
              <Button size="sm" onClick={() => createShareMutation.mutate()} disabled={createShareMutation.isPending}>
                {t("生成链接", "Create Link")}
              </Button>
            </div>
            {createdShareUrl && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1.5 text-xs">
                <span className="truncate font-mono">{createdShareUrl}</span>
                <CopyButton value={createdShareUrl} size="sm" variant="ghost" className="h-6 px-1.5" label="" copiedLabel="" />
              </div>
            )}
            <div className="space-y-1.5">
              {share_links.filter((l) => !l.revoked_at).map((l) => (
                <div key={l.id} className="flex items-center justify-between rounded-lg bg-muted/45 px-2.5 py-1.5 text-xs">
                  <span className="inline-flex items-center gap-1 font-mono">
                    {l.has_password && <Lock className="h-3 w-3 text-amber-500" />}
                    {l.token_prefix}… · {l.access_count} {t("次", "views")}
                  </span>
                  <button type="button" onClick={() => revokeShareMutation.mutate(l.id)} className="text-destructive hover:underline">
                    {t("撤销", "Revoke")}
                  </button>
                </div>
              ))}
            </div>
          </Section>
        </div>
      )}

      {assets.length === 0 ? (
        <EmptyHint icon={<Images className="h-6 w-6" />} title={t("相册还是空的", "No assets in this album yet")} />
      ) : (
        <MasonryGrid assets={assets} fitMode={fitMode} collapseWorks={false} />
      )}
    </Page>
  );
}
