export {
  type TableProps,
  PINNED_CELL_SURFACE,
  TableHead,
  TableBody,
  TableRow,
  type TableHeaderCellProps,
  TableHeaderCell,
  type TableCellProps,
  TableCell,
  type TablePaginationProps,
  TablePagination,
} from '@kitstak/ui/primitives/table';

import { Table as SharedTable, type TableProps } from '@kitstak/ui/primitives/table';
export function Table(props: TableProps) {
  return <SharedTable scroll={false} {...props} />;
}
