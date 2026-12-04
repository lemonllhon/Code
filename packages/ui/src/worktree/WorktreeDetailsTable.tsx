import type { ReactNode } from "react";
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableContainer,
  DataTableHead,
  DataTableRow,
} from "@/components/controls/DataTable.js";

export function WorktreeDetailsTable({
  label,
  children,
  testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <DataTableContainer className="overflow-hidden bg-card">
      <DataTable className="table-fixed text-ui-sm" aria-label={label} data-testid={testId}>
        <DataTableBody>{children}</DataTableBody>
      </DataTable>
    </DataTableContainer>
  );
}

export function WorktreeDetailsRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <DataTableRow className="border-border hover:bg-transparent">
      <DataTableHead
        scope="row"
        className="w-1/3 px-3 py-2 text-left align-top text-ui-sm font-normal whitespace-normal text-foreground-subtle [overflow-wrap:anywhere] sm:w-36"
      >
        {label}
      </DataTableHead>
      <DataTableCell className="min-w-0 px-3 py-2 align-top [overflow-wrap:anywhere]">
        {children}
      </DataTableCell>
    </DataTableRow>
  );
}
