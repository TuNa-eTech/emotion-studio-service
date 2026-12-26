import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, Blocks, LayoutDashboard, Search, Users, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { detailPaths, useContent } from "@/lib/content";
import { normalizeSearch, sections, useWorkspace } from "@/lib/workspace";

const resultClass =
  "flex items-center gap-3 rounded-lg px-3 py-3 font-medium hover:bg-muted focus-visible:bg-accent focus-visible:outline-none";

function Results() {
  const [query, setQuery] = useState("");
  const { apps, current } = useWorkspace();
  const app = current?.slug ?? "";
  const { items, pending, error } = useContent(app);
  const term = normalizeSearch(query);
  const match = (text: string) => normalizeSearch(text).includes(term);
  const pages = [
    { to: "/", label: "Tổng quan", icon: LayoutDashboard },
    { to: "/apps", label: "Ứng dụng", icon: Blocks },
    { to: "/users", label: "Người dùng", icon: Users },
  ] as const;
  const links = [
    ...pages
      .filter(({ to, label }) => (app || to !== "/") && match(label))
      .map(({ to, label, icon: Icon }) => (
        <Link className={resultClass} key={to} to={to} search={{ app: current?.slug }}>
          <Icon className="size-4" />
          {label}
        </Link>
      )),
    ...Object.values(sections)
      .filter(({ label }) => app && match(label))
      .map(({ to, label, icon: Icon }) => (
        <Link className={resultClass} key={to} to={to} params={{ app }}>
          <Icon className="size-4" />
          {label}
        </Link>
      )),
    ...apps
      .filter((item) => match(`${item.name} ${item.slug}`))
      .map((item) => (
        <Link className={resultClass} key={item.id} to="/" search={{ app: item.slug }}>
          <Blocks className="size-4" />
          <span className="truncate">{item.name}</span>
          <span className="ml-auto text-xs text-muted-foreground">Ứng dụng</span>
        </Link>
      )),
    ...items
      .filter(({ title, category }) => match(`${title} ${category}`))
      .slice(0, 15)
      .map(({ type, title, id }) => {
        const { icon: Icon, label } = sections[type];
        return (
          <Link className={resultClass} key={id} to={detailPaths[type]} params={{ app, id }}>
            <Icon className="size-4" />
            <span className="truncate">{title}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{label}</span>
            <ArrowUpRight className="size-3.5 text-muted-foreground" />
          </Link>
        );
      }),
  ];
  return (
    <Dialog.Content
      className="modal top-[12dvh] max-h-[76dvh] max-w-xl translate-y-0 p-0 sm:p-0"
      aria-describedby={undefined}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input, a")];
        if (event.key === "Enter" && event.target === controls[0]) controls[1]?.click();
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const index = controls.indexOf(event.target as HTMLElement);
        controls[(index + (event.key === "ArrowDown" ? 1 : -1) + controls.length) % controls.length]?.focus();
      }}
    >
      <Dialog.Title className="sr-only">Tìm kiếm nhanh</Dialog.Title>
      <div className="sticky top-0 flex items-center gap-3 border-b bg-card px-4 py-2">
        <Search className="size-5 text-muted-foreground" />
        <input
          className="min-w-0 flex-1 py-2 text-base outline-none"
          aria-label="Tìm trang, ứng dụng hoặc nội dung"
          placeholder="Tìm trang, ứng dụng hoặc nội dung…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Dialog.Close className="icon-button" aria-label="Đóng">
          <X className="size-5" />
        </Dialog.Close>
      </div>
      <div className="p-2">
        {links}
        {!links.length && !pending && (
          <p className="p-5 text-center text-muted-foreground">Không tìm thấy kết quả phù hợp.</p>
        )}
        {pending && <p className="p-3 text-muted-foreground">Đang tải nội dung…</p>}
        {error && <p className="p-3 text-destructive">Một số nội dung chưa tải được.</p>}
      </div>
    </Dialog.Content>
  );
}

export function QuickSearch() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => router.subscribe("onBeforeNavigate", () => setOpen(false)), [router]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (!open && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
        event.preventDefault();
        setOpen(!open);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label="Tìm kiếm nhanh"
        className="flex h-10 items-center gap-2.5 rounded-lg px-2.5 text-muted-foreground hover:bg-muted sm:h-9 sm:w-60 sm:border sm:bg-background sm:text-[13px]"
      >
        <Search className="size-[19px] sm:size-4" />
        <span className="hidden sm:inline">Tìm kiếm nhanh…</span>
        <kbd className="ml-auto hidden rounded border bg-card px-1.5 py-px font-sans text-xs sm:inline">
          {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
        </kbd>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Results />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
