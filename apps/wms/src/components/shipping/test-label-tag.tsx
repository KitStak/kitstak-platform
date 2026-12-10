/** Marks a KitStak Sandbox label or rate, so a UPS look-alike service name never passes for a real shipment (F-61). */
export function TestLabelTag({ rate = false }: { readonly rate?: boolean }) {
  return (
    <span
      className="inline-flex shrink-0 rounded-full bg-warning-soft px-1.5 py-px text-2xs font-semibold leading-4 text-warning"
      title={
        rate
          ? 'Rate from the KitStak Sandbox carrier. Its labels are not real carrier labels.'
          : 'Made with the KitStak Sandbox carrier. It is not a real carrier label.'
      }
    >
      {rate ? 'Test rate' : 'Test label'}
    </span>
  );
}
