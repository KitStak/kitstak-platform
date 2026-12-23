import { forbidden } from 'next/navigation';

/** The proxy shows this for a document request to /forbidden. Built with a 403. */
export default function StatusPage(): never {
  forbidden();
}
