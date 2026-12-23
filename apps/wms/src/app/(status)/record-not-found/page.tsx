import { notFound } from 'next/navigation';

/** The proxy shows this for a missing record, at the record's own address. Built with a 404. */
export default function StatusPage(): never {
  notFound();
}
