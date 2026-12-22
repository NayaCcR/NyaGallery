import { QueryClient } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { Button, Card, EmptyState } from "@nayaccr/ui";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { NyaGalleryShell } from "@/components/layout/nya-shell";
import { hasPermission } from "@/lib/api";
import { isAdminSectionId } from "@/lib/admin-sections";
import type { AssetMediaType, User } from "@/lib/types";
import { authMeQueryOptions, setupStatusQueryOptions } from "@/lib/queries";
import { AdminPage } from "@/pages/admin-page";
import { AlbumSharePage } from "@/pages/album-share-page";
import { AlbumDetailPage, AlbumsPage } from "@/pages/albums-page";
import { AssetDetailPage } from "@/pages/asset-detail-page";
import { EntitiesPage, EntityDetailPage } from "@/pages/entities-page";
import { FaqPage } from "@/pages/faq-page";
import { FoldersPage } from "@/pages/folders-page";
import { GalleryPage, type GallerySearchParams } from "@/pages/gallery-page";
import { LoginPage } from "@/pages/login-page";
import { PostsPage } from "@/pages/posts-page";
import { SettingsPage } from "@/pages/settings-page";
import { SetupPage } from "@/pages/setup-page";
import { SharePage } from "@/pages/share-page";
import { TagsPage } from "@/pages/tags-page";
import { TextsPage } from "@/pages/texts-page";
import { TimelinePage } from "@/pages/timeline-page";
import { UploadPage } from "@/pages/upload-page";

export interface RouterContext {
  queryClient: QueryClient;
}

function asOptionalString(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return trimmed ? trimmed : undefined;
}

function parseMediaType(v: unknown): AssetMediaType | undefined {
  if (v === "visual" || v === "image" || v === "video" || v === "text" || v === "all") {
    return v;
  }
  return undefined;
}

function parseGallerySearch(raw: Record<string, unknown>): GallerySearchParams {
  const offsetNum = Number(raw.offset);
  const sortOrder = raw.sort_order === "asc" ? "asc" : raw.sort_order === "desc" ? "desc" : undefined;
  return {
    q: asOptionalString(raw.q),
    source: asOptionalString(raw.source),
    media_type: parseMediaType(raw.media_type),
    rating: asOptionalString(raw.rating),
    sort_by: asOptionalString(raw.sort_by),
    sort_order: sortOrder,
    offset: Number.isInteger(offsetNum) && offsetNum > 0 ? offsetNum : undefined,
  };
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
  notFoundComponent: () => (
    <div className="mx-auto flex min-h-[70vh] max-w-lg items-center justify-center p-6">
      <Card className="w-full border-border/80 bg-card/85">
        <EmptyState
          empty
          emptyTitle="页面不存在"
          emptyDescription="当前访问的地址不存在或已被移除。"
          action={
            <Link to="/">
              <Button variant="outline">返回画廊</Button>
            </Link>
          }
        />
      </Card>
    </div>
  ),
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQueryOptions());
    if (status.initialized) {
      throw redirect({ to: "/" });
    }
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQueryOptions());
    if (!status.initialized) {
      throw redirect({ to: "/setup" });
    }
    const me = await context.queryClient.ensureQueryData(authMeQueryOptions());
    if (me.authenticated) {
      throw redirect({ to: "/" });
    }
  },
  component: LoginPage,
});

const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/share/$token",
  component: function ShareRouteComponent() {
    const { token } = shareRoute.useParams();
    return <SharePage token={token} />;
  },
});

const albumShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/album-share/$token",
  component: function AlbumShareRouteComponent() {
    const { token } = albumShareRoute.useParams();
    return <AlbumSharePage token={token} />;
  },
});

const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_app",
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQueryOptions());
    if (!status.initialized) {
      throw redirect({ to: "/setup" });
    }
    const me = await context.queryClient.ensureQueryData(authMeQueryOptions());
    if (!me.authenticated && !me.allow_guest_view) {
      throw redirect({ to: "/login" });
    }
    return { user: me.user };
  },
  component: function AppLayoutComponent() {
    const isEmbedded = useIsEmbeddedPane();
    if (isEmbedded) {
      return <Outlet />;
    }
    return (
      <NyaGalleryShell>
        <Outlet />
      </NyaGalleryShell>
    );
  },
});

const galleryRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/",
  validateSearch: parseGallerySearch,
  component: function GalleryRouteComponent() {
    const searchParams = galleryRoute.useSearch();
    const navigate = galleryRoute.useNavigate();
    return (
      <GalleryPage
        searchParams={searchParams}
        onSearchParamsChange={(next) => {
          void navigate({
            search: () => parseGallerySearch(next as Record<string, unknown>),
            viewTransition: false,
          });
        }}
      />
    );
  },
});

const assetDetailRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/asset/$key",
  component: function AssetDetailRouteComponent() {
    const { key } = assetDetailRoute.useParams();
    return <AssetDetailPage assetKey={key} />;
  },
});

const timelineRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/timeline",
  component: TimelinePage,
});

const postsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/posts",
  component: PostsPage,
});

const textsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/texts",
  component: TextsPage,
});

const entitiesRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/entities",
  component: EntitiesPage,
});

const entityDetailRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/entities/$id",
  component: function EntityDetailRouteComponent() {
    const { id } = entityDetailRoute.useParams();
    return <EntityDetailPage entityId={id} />;
  },
});

const tagsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/tags",
  component: TagsPage,
});

const foldersRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/folders",
  component: FoldersPage,
});

const albumsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/albums",
  component: AlbumsPage,
});

const albumDetailRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/albums/$id",
  component: function AlbumDetailRouteComponent() {
    const { id } = albumDetailRoute.useParams();
    return <AlbumDetailPage albumId={id} />;
  },
});

const faqRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/faq",
  component: FaqPage,
});

const uploadRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/upload",
  validateSearch: (raw: Record<string, unknown>): { tab?: "file" | "text" | "url" | "scrape" } => {
    const tab = raw.tab;
    if (tab === "file" || tab === "text" || tab === "url" || tab === "scrape") {
      return { tab };
    }
    return {};
  },
  beforeLoad: ({ context }) => {
    if (!context.user || !hasPermission(context.user, "upload")) {
      throw redirect({ to: "/login" });
    }
  },
  component: function UploadRouteComponent() {
    const { tab } = uploadRoute.useSearch();
    return <UploadPage initialTab={tab ?? "file"} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/settings",
  beforeLoad: ({ context }) => {
    if (!context.user) {
      throw redirect({ to: "/login" });
    }
  },
  component: SettingsPage,
});

function requireAdmin(user: User | null | undefined) {
  if (!user || !hasPermission(user, "admin")) {
    throw redirect({ to: "/" });
  }
}

const adminRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/admin",
  beforeLoad: ({ context }) => requireAdmin(context.user),
  component: function AdminOverviewRouteComponent() {
    return <AdminPage section="overview" />;
  },
});

const adminSectionRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: "/admin/$section",
  beforeLoad: ({ context, params }) => {
    requireAdmin(context.user);
    if (!isAdminSectionId(params.section) || params.section === "overview") {
      throw redirect({ to: "/admin" });
    }
  },
  component: function AdminSectionRouteComponent() {
    const { section } = adminSectionRoute.useParams();
    return <AdminPage section={isAdminSectionId(section) ? section : "overview"} />;
  },
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  shareRoute,
  albumShareRoute,
  appLayoutRoute.addChildren([
    galleryRoute,
    assetDetailRoute,
    timelineRoute,
    postsRoute,
    textsRoute,
    entitiesRoute,
    entityDetailRoute,
    tagsRoute,
    foldersRoute,
    albumsRoute,
    albumDetailRoute,
    faqRoute,
    uploadRoute,
    settingsRoute,
    adminRoute,
    adminSectionRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultViewTransition: false,
  });
}

export function createPaneRouter(queryClient: QueryClient, initialHref: string) {
  const history = createMemoryHistory({
    initialEntries: [initialHref || "/"],
  });
  return createRouter({
    routeTree,
    history,
    context: { queryClient },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultViewTransition: false,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
