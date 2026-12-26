import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useParams, useRouter } from "@tanstack/react-router";
import {
  Blocks,
  Check,
  ChevronRight,
  ChevronsUpDown,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeft,
  Sun,
  Users,
  X,
} from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import { useEffect, useLayoutEffect, useState } from "react";
import studioLogo from "@/assets/emotion-studio.svg";
import logo from "@/assets/hub.svg";
import { QuickSearch } from "@/components/quick-search";
import { Toaster } from "@/components/ui/sonner";
import { meQuery } from "@/lib/queries";
import { sections, useWorkspace } from "@/lib/workspace";

function AppPicker() {
  const { apps, current } = useWorkspace();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="flex h-12 w-full items-center gap-2.5 rounded-lg border px-2.5 text-left font-medium shadow-panel transition-colors hover:bg-muted"
        aria-label={`Chọn ứng dụng, ${current?.name ?? "chưa chọn"}`}
      >
        {current?.slug === "emotion-studio" ? (
          <img className="size-8 shrink-0 scale-125" src={studioLogo} alt="" />
        ) : (
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground">
            {current?.name.charAt(0).toUpperCase() || <Blocks className="size-4" />}
          </span>
        )}
        <span className="flex-1 truncate">{current?.name ?? "Chọn ứng dụng"}</span>
        <ChevronsUpDown className="size-4 text-muted-foreground" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="z-[60] max-h-[min(22rem,var(--radix-dropdown-menu-content-available-height))] w-60 overflow-auto rounded-xl border bg-card p-1.5 shadow-lg"
          align="start"
          sideOffset={6}
        >
          {apps.map((app) => (
            <DropdownMenu.Item key={app.id} asChild>
              <Link
                to="/"
                search={{ app: app.slug }}
                className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 outline-none data-highlighted:bg-muted"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{app.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{app.slug}</span>
                </span>
                {current?.id === app.id && <Check className="size-4 text-accent-foreground" />}
              </Link>
            </DropdownMenu.Item>
          ))}
          {apps.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-border" />}
          <DropdownMenu.Item asChild>
            <Link
              to="/apps"
              search={{ app: current?.slug }}
              className="flex items-center gap-2 rounded-lg px-3 py-2.5 font-medium text-accent-foreground outline-none data-highlighted:bg-muted"
            >
              <Blocks className="size-4" /> Quản lý ứng dụng
            </Link>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Sidebar({ mobile = false }: { mobile?: boolean }) {
  const { current } = useWorkspace();
  const { data: me } = useQuery(meQuery);
  const search = { app: current?.slug };
  return (
    <div className="flex h-full flex-col overflow-y-auto bg-card">
      <div className="flex h-[68px] shrink-0 items-center justify-between px-6">
        <Link to="/" search={search} className="inline-flex items-center gap-2 text-xl font-bold tracking-[-0.045em]">
          <img src={logo} alt="" className="mr-0.5 size-8" /> App Hub
          <span className="rounded-md bg-accent px-1.5 py-0.5 text-[11px] leading-4 font-semibold tracking-normal text-accent-foreground">
            CMS
          </span>
        </Link>
        {mobile && (
          <Dialog.Close aria-label="Đóng menu" className="icon-button -mr-2">
            <X className="size-5" />
          </Dialog.Close>
        )}
      </div>
      <div className="px-4 pt-4">
        <AppPicker />
      </div>
      <nav aria-label="Chính" className="flex-1 space-y-7 px-4 py-7">
        {current && (
          <div className="space-y-1">
            <p className="mb-2 px-3 text-xs font-medium text-muted-foreground">Không gian làm việc</p>
            <Link className="nav-link" to="/" search={search} activeOptions={{ exact: true, includeSearch: false }}>
              <LayoutDashboard className="size-[18px]" /> Tổng quan
            </Link>
            {Object.values(sections).map(({ to, icon: Icon, label }) => (
              <Link key={to} className="nav-link" to={to} params={{ app: current.slug }}>
                <Icon className="size-[18px]" /> {label}
              </Link>
            ))}
          </div>
        )}
        <div className="space-y-1 border-t pt-6">
          <p className="mb-2 px-3 text-xs font-medium text-muted-foreground">Hệ thống</p>
          <Link className="nav-link" to="/apps" search={search} activeOptions={{ exact: true, includeSearch: false }}>
            <Blocks className="size-[18px]" /> Ứng dụng
          </Link>
          <Link className="nav-link" to="/users" search={search} activeOptions={{ includeSearch: false }}>
            <Users className="size-[18px]" /> Người dùng
          </Link>
        </div>
      </nav>
      {me && (
        <div className="flex items-center gap-3 border-t px-5 py-5">
          <span
            className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-base font-semibold text-accent-foreground"
            aria-hidden="true"
          >
            {me.email.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="font-medium">Quản trị viên</p>
            <p className="truncate text-xs text-muted-foreground" title={me.email}>
              {me.email}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

function NavigationDrawer() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => router.subscribe("onBeforeNavigate", () => setOpen(false)), [router]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="icon-button lg:hidden" aria-label="Mở menu">
        <Menu className="size-5" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="fixed inset-y-0 left-0 z-50 w-[min(19rem,90%)] outline-none"
          aria-describedby={undefined}
        >
          <Dialog.Title className="sr-only">Điều hướng</Dialog.Title>
          <Sidebar mobile />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Breadcrumb() {
  const { current } = useWorkspace();
  const { app, id } = useParams({ strict: false });
  const pathname = useLocation({ select: (location) => location.pathname });
  const section = Object.values(sections).find(({ to }) => pathname.startsWith(to.replace("$app", app ?? "")));
  const title =
    section?.label ??
    (pathname.startsWith("/users") ? "Người dùng" : pathname.startsWith("/apps") ? "Ứng dụng" : "Tổng quan");
  useEffect(() => {
    document.title = `${title} – App Hub CMS`;
  }, [title]);
  return (
    <nav className="flex min-w-0 items-center gap-2 font-medium" aria-label="Vị trí">
      {app && (
        <>
          <Link
            to="/"
            search={{ app }}
            className={`max-w-56 truncate hover:text-foreground sm:block sm:text-muted-foreground ${id ? "hidden" : ""}`}
          >
            {current?.name ?? app}
          </Link>
          <ChevronRight className="hidden size-4 text-muted-foreground sm:block" />
        </>
      )}
      {id && section && app ? (
        <>
          <Link to={section.to} params={{ app }} className="truncate text-muted-foreground hover:text-foreground">
            {title}
          </Link>
          <ChevronRight className="size-4 text-muted-foreground" />
          <span className="shrink-0">Chi tiết</span>
        </>
      ) : (
        <span className={app ? "hidden truncate sm:block" : "truncate"}>{title}</span>
      )}
    </nav>
  );
}

function readDarkMode() {
  try {
    return localStorage.getItem("cms-theme") === "dark";
  } catch {
    return false;
  }
}

function useDarkMode() {
  const [dark, setDark] = useState(readDarkMode);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  function toggleTheme() {
    setDark(!dark);
    try {
      localStorage.setItem("cms-theme", dark ? "light" : "dark");
    } catch {
      // Vẫn đổi giao diện cho phiên này nếu trình duyệt chặn lưu trữ.
    }
  }
  return { dark, toggleTheme };
}

function ThemeButton({ dark, toggleTheme }: ReturnType<typeof useDarkMode>) {
  const label = dark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối";
  const Icon = dark ? Sun : Moon;
  return (
    <button className="icon-button" aria-label={label} title={label} onClick={toggleTheme}>
      <Icon className="size-[19px]" />
    </button>
  );
}

export function Workspace() {
  const theme = useDarkMode();
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="flex min-h-dvh">
      <link rel="icon" href={logo} type="image/svg+xml" />
      {!collapsed && (
        <aside className="sticky top-0 hidden h-dvh w-[244px] shrink-0 border-r lg:block">
          <Sidebar />
        </aside>
      )}
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b bg-card px-3 sm:h-[68px] sm:gap-3 sm:px-6 xl:px-9">
          <NavigationDrawer />
          <button
            className="icon-button -ml-2 hidden lg:inline-flex"
            aria-label={collapsed ? "Hiện thanh bên" : "Ẩn thanh bên"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeft className="size-[18px]" />
          </button>
          <span className="mr-1 hidden h-5 w-px bg-border sm:block" />
          <Breadcrumb />
          <div className="ml-auto flex items-center gap-1 sm:gap-3">
            <QuickSearch />
            <ThemeButton {...theme} />
          </div>
        </header>
        <main className="mx-auto max-w-[1360px] px-4 pt-5 pb-12 sm:px-6 sm:pt-7 xl:px-10 xl:pt-8">
          <Outlet />
        </main>
      </div>
      <Toaster theme={theme.dark ? "dark" : "light"} position="top-center" />
    </div>
  );
}
