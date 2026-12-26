import { ChevronRight, Search, SearchX } from "lucide-react";
import { type ReactNode, useState } from "react";
import { EmptyState } from "@/components/states";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { normalizeSearch } from "@/lib/workspace";

interface CollectionProps<T> {
  items: T[];
  name: string;
  empty: string;
  placeholder: string;
  search: (item: T) => string;
  columns: { label: string; render: (item: T) => ReactNode }[];
  filter?: {
    options: Record<string, string>;
    value: (item: T) => string;
  };
  limit?: number;
  linked?: boolean;
}

export const publicationFilter = {
  options: { published: "Đã công bố", draft: "Bản nháp" },
  value: (item: { status: string }) => item.status,
};

export function Collection<T extends { id: string }>({
  name,
  items,
  search,
  placeholder,
  filter,
  columns,
  empty,
  limit,
  linked,
}: CollectionProps<T>) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const term = normalizeSearch(query);
  const rows = items.filter(
    (item) =>
      (!term || normalizeSearch(search(item)).includes(term)) && (!selected || filter?.value(item) === selected),
  );

  if (!items.length)
    return (
      <div className="panel">
        <EmptyState>{empty}</EmptyState>
      </div>
    );
  return (
    <section className="panel" aria-label={name}>
      <div className="flex flex-wrap items-center gap-3 p-4 sm:px-5">
        <div className="relative min-w-0 flex-1 basis-60 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            className="pl-9"
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {filter && (
          <NativeSelect
            aria-label="Lọc theo trạng thái"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <NativeSelectOption value="">Tất cả trạng thái</NativeSelectOption>
            {Object.entries(filter.options).map(([key, label]) => (
              <NativeSelectOption key={key} value={key}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <p role="status" className="ml-auto text-[13px] text-muted-foreground">
          {rows.length} kết quả
        </p>
      </div>
      {limit && items.length >= limit && (
        <p className="px-5 pb-4 text-[13px] text-muted-foreground">Chỉ hiển thị và tìm trong {limit} mục API trả về.</p>
      )}
      {rows.length === 0 ? (
        <EmptyState icon={SearchX}>
          Không tìm thấy kết quả phù hợp.
          <button
            className="mx-auto block pt-2 font-medium text-accent-foreground"
            onClick={() => {
              setQuery("");
              setSelected("");
            }}
          >
            Xóa bộ lọc
          </button>
        </EmptyState>
      ) : (
        <Table className="collection" aria-label={name}>
          <TableHeader>
            <TableRow>
              {columns.map(({ label }) => (
                <TableHead scope="col" key={label}>
                  {label}
                </TableHead>
              ))}
              {linked && (
                <TableHead>
                  <span className="sr-only">Chi tiết</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((item) => (
              <TableRow key={item.id}>
                {columns.map(({ label, render }, index) => (
                  <TableCell key={label}>
                    {index > 0 && (
                      <span className="text-muted-foreground md:hidden" aria-hidden="true">
                        {label}
                      </span>
                    )}
                    <div>{render(item)}</div>
                  </TableCell>
                ))}
                {linked && (
                  <TableCell className="row-arrow">
                    <ChevronRight className="size-4" />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
