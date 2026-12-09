'use client';
/**
 * Time clocks and the phone clock (docs/crew/SPEC.md 6.1 `/settings/kiosks`, 6.3): make a device
 * link for a tablet at the door, choose how people sign in, photo, language and idle time, see last
 * seen and clock skew, make a new link or revoke a lost tablet. Then the phone clock: on or off, the
 * fence mode, and each site's fence pin and radius.
 */
import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Link2,
  LocateFixed,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  ShieldOff,
  Smartphone,
  Tablet,
  Trash2,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  Select,
  Switch,
  toast,
  ToggleGroup,
} from '@/components/ui';
import {
  createDeviceAction,
  removeDeviceAction,
  replaceDeviceLinkAction,
  revokeDeviceAction,
  savePhoneClockSettingsAction,
  saveSiteFenceAction,
  updateDeviceAction,
} from '@/server/actions/clock';
import type { DeviceDto, IdentifyMode, PhoneClockSettings } from '@/server/domain/kiosk-devices';
import { formatWhen } from '@/lib/dates';
import { useRun } from '@/features/people/bits';

const MODE_LABELS: Readonly<Record<IdentifyMode, string>> = {
  number_pin: 'Number and PIN',
  badge: 'Badge only',
  badge_pin: 'Badge and PIN',
};
const MODE_HELP: Readonly<Record<IdentifyMode, string>> = {
  number_pin: 'People type their number, then their PIN. Works on any tablet.',
  badge: 'People scan their badge. Fast, but anyone holding a badge can punch with it.',
  badge_pin: 'People scan their badge, then type their PIN. The safest choice with a scanner.',
};

function ago(iso: string | null): string {
  if (!iso) return 'Never';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 2) return 'Just now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function skewText(seconds: number | null): { readonly text: string; readonly warn: boolean } {
  if (seconds === null) return { text: 'Not measured yet', warn: false };
  const abs = Math.abs(seconds);
  if (abs < 5) return { text: 'Right on time', warn: false };
  const amount = abs < 120 ? `${abs} seconds` : `${Math.round(abs / 60)} minutes`;
  return {
    text: seconds > 0 ? `Tablet clock is ${amount} slow` : `Tablet clock is ${amount} fast`,
    warn: abs > 120,
  };
}

interface SiteOption {
  readonly value: string;
  readonly label: string;
}

function DeviceDialog({
  sites,
  device,
  open,
  onOpenChange,
  onCreated,
}: {
  readonly sites: readonly SiteOption[];
  readonly device: DeviceDto | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (token: string, name: string) => void;
}) {
  const { run, pending, fields } = useRun();
  const [siteId, setSiteId] = useState(device?.siteId ?? sites[0]?.value ?? '');
  const [name, setName] = useState(device?.name ?? 'Front door');
  const [identifyMode, setIdentifyMode] = useState<IdentifyMode>(device?.identifyMode ?? 'number_pin');
  const [photoOnPunch, setPhotoOnPunch] = useState(device?.photoOnPunch ?? false);
  const [language, setLanguage] = useState<'en' | 'es'>(device?.defaultLanguage ?? 'en');
  const [idle, setIdle] = useState(String(device?.idleSeconds ?? 20));
  const save = async () => {
    const base = {
      name,
      identifyMode,
      photoOnPunch,
      defaultLanguage: language,
      idleSeconds: Number(idle) || 20,
    };
    if (device) {
      const done = await run(
        'save',
        () => updateDeviceAction({ ...base, deviceId: device.id, version: device.version }),
        { success: 'Time clock saved' },
      );
      if (done) onOpenChange(false);
      return;
    }
    const made = await run('save', () => createDeviceAction({ ...base, siteId }));
    if (made) {
      onOpenChange(false);
      onCreated(made.token, name);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title={device ? `Edit ${device.name}` : 'Make a time clock link'}
          description={
            device
              ? 'Changes reach the tablet within 5 minutes.'
              : 'Any tablet becomes a time clock. You will open this link on it once.'
          }
        />
        <DialogBody className="flex flex-col gap-4">
          {!device ? (
            <Field label="Site" required>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={siteId}
                  onValueChange={setSiteId}
                  options={sites}
                  data-testid="device-site"
                />
              )}
            </Field>
          ) : null}
          <Field
            label="Name"
            required
            hint="Where the tablet hangs, like Front door or Dock 3."
            error={fields.name ?? null}
          >
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={name}
                onChange={(event) => setName(event.target.value)}
                data-testid="device-name"
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-fg">How people sign in</legend>
            {(Object.keys(MODE_LABELS) as IdentifyMode[]).map((mode) => (
              <label
                key={mode}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-border-subtle p-3 hover:bg-muted has-[:checked]:border-primary has-[:checked]:bg-primary-subtle"
              >
                <input
                  type="radio"
                  name="identify"
                  className="mt-1 accent-[var(--color-primary)]"
                  checked={identifyMode === mode}
                  onChange={() => setIdentifyMode(mode)}
                  data-testid={`device-mode-${mode}`}
                />
                <span>
                  <span className="block text-sm font-semibold text-fg">{MODE_LABELS[mode]}</span>
                  <span className="block text-xs text-fg-secondary">{MODE_HELP[mode]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Language it starts in">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={language}
                  onValueChange={(value) => setLanguage(value === 'es' ? 'es' : 'en')}
                  options={[
                    { value: 'en', label: 'English' },
                    { value: 'es', label: 'Spanish' },
                  ]}
                />
              )}
            </Field>
            <Field
              label="Lock after"
              hint="Seconds with no tap (5 to 300)."
              error={fields.idleSeconds ?? null}
            >
              {({ inputId }) => (
                <Input
                  id={inputId}
                  inputMode="numeric"
                  value={idle}
                  onChange={(event) => setIdle(event.target.value.replace(/\D/g, ''))}
                />
              )}
            </Field>
          </div>
          <Checkbox
            label="Take a photo with each punch"
            description="A small photo from the front camera, kept for the days set in Settings. Helps stop buddy punching."
            checked={photoOnPunch}
            onCheckedChange={(on) => setPhotoOnPunch(on === true)}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={pending === 'save'} onClick={() => void save()} data-testid="device-save">
            {device ? 'Save' : 'Make the link'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({
  link,
  onClose,
}: {
  readonly link: { readonly url: string; readonly name: string } | null;
  readonly onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open={link !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md">
        <DialogHeader
          title={`The link for ${link?.name ?? 'your tablet'}`}
          description="This is the only time Crew shows it. Copy it now. If you lose it, make a new link."
        />
        <DialogBody className="flex flex-col gap-4">
          <div className="flex items-center gap-2 rounded-lg border border-border-strong bg-sunken p-3">
            <code className="min-w-0 flex-1 break-all text-sm text-fg" data-testid="device-link">
              {link?.url}
            </code>
            <Button
              variant="secondary"
              leadingIcon={copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              onClick={() => {
                if (!link) return;
                void navigator.clipboard.writeText(link.url).then(
                  () => {
                    setCopied(true);
                    toast.success('Link copied');
                  },
                  () => toast.error('Copy did not work', 'Select the link and copy it by hand.'),
                );
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-fg-secondary">
            <li>Open the link on the tablet in Chrome or Safari.</li>
            <li>Choose Add to Home Screen, so it opens full screen like an app.</li>
            <li>Mount the tablet at the door. It keeps working when the wifi drops.</li>
          </ol>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            leadingIcon={<ExternalLink aria-hidden />}
            onClick={() => link && window.open(link.url, '_blank', 'noopener,noreferrer')}
          >
            Open here to try it
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeviceCard({
  device,
  onEdit,
  onLink,
}: {
  readonly device: DeviceDto;
  readonly onEdit: () => void;
  readonly onLink: (token: string) => void;
}) {
  const { run, pending } = useRun();
  const [confirm, setConfirm] = useState<'revoke' | 'remove' | 'replace' | null>(null);
  const skew = skewText(device.clockSkewSeconds);
  const revoked = device.revokedAt !== null;
  return (
    <li
      className={`rounded-xl border p-4 ${revoked ? 'border-border-subtle bg-sunken' : 'border-border-subtle bg-panel shadow-xs'}`}
      data-testid="device-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary-text">
            <Tablet aria-hidden className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-fg">{device.name}</p>
            <p className="text-sm text-fg-secondary">
              {device.siteName} · {MODE_LABELS[device.identifyMode]} ·{' '}
              {device.defaultLanguage === 'es' ? 'Spanish' : 'English'}
              {device.photoOnPunch ? ' · Photo' : ''}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {revoked ? (
            <Badge tone="neutral">Revoked</Badge>
          ) : device.quiet ? (
            <Badge tone="warning" icon={<AlertTriangle aria-hidden className="size-3.5" />}>
              Not seen for 7 days
            </Badge>
          ) : (
            <Badge tone="success">Working</Badge>
          )}
          <Badge tone="outline">Link {device.tokenPrefix}</Badge>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-fg-muted">Last seen</dt>
          <dd className="text-fg" title={device.lastSeenAt ? formatWhen(device.lastSeenAt) : undefined}>
            {ago(device.lastSeenAt)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-muted">Clock</dt>
          <dd className={skew.warn ? 'font-medium text-warning-text' : 'text-fg'}>{skew.text}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-muted">Punches, last 24 hours</dt>
          <dd className="text-fg tabular-nums">{device.punchesToday}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-muted">Locks after</dt>
          <dd className="text-fg">{device.idleSeconds} seconds</dd>
        </div>
      </dl>
      <div className="mt-3 flex flex-wrap gap-2 border-t border-border-subtle pt-3">
        {!revoked ? (
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Pencil aria-hidden />}
            onClick={onEdit}
            data-testid="device-edit"
          >
            Edit
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<RefreshCw aria-hidden />}
          onClick={() => setConfirm('replace')}
        >
          {revoked ? 'Turn back on with a new link' : 'New link'}
        </Button>
        {!revoked ? (
          <Button
            size="sm"
            variant="danger"
            leadingIcon={<ShieldOff aria-hidden />}
            onClick={() => setConfirm('revoke')}
            data-testid="device-revoke"
          >
            Revoke
          </Button>
        ) : (
          <Button
            size="sm"
            variant="danger-ghost"
            leadingIcon={<Trash2 aria-hidden />}
            onClick={() => setConfirm('remove')}
          >
            Remove from list
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm === 'revoke'}
        onOpenChange={(open) => setConfirm(open ? 'revoke' : null)}
        title={`Revoke ${device.name}?`}
        description="The tablet stops working at once. Punches it already sent stay. Punches still waiting on it will not arrive."
        confirmLabel="Revoke"
        destructive
        loading={pending === 'revoke'}
        onConfirm={() =>
          void run('revoke', () => revokeDeviceAction({ deviceId: device.id }), {
            success: 'Time clock revoked',
          }).then(() => setConfirm(null))
        }
      />
      <ConfirmDialog
        open={confirm === 'replace'}
        onOpenChange={(open) => setConfirm(open ? 'replace' : null)}
        title="Make a new link?"
        description="The old link stops working. Open the new link on the tablet. Do this when the tablet shows no punches waiting to send."
        confirmLabel="Make a new link"
        loading={pending === 'replace'}
        onConfirm={() =>
          void run('replace', () => replaceDeviceLinkAction({ deviceId: device.id })).then((made) => {
            setConfirm(null);
            if (made) onLink(made.token);
          })
        }
      />
      <ConfirmDialog
        open={confirm === 'remove'}
        onOpenChange={(open) => setConfirm(open ? 'remove' : null)}
        title={`Remove ${device.name} from the list?`}
        description="Its punches stay on every time card."
        confirmLabel="Remove"
        destructive
        loading={pending === 'remove'}
        onConfirm={() =>
          void run('remove', () => removeDeviceAction({ deviceId: device.id }), { success: 'Removed' }).then(
            () => setConfirm(null),
          )
        }
      />
    </li>
  );
}

export function DevicesPanel({
  devices,
  sites,
  origin,
}: {
  readonly devices: readonly DeviceDto[];
  readonly sites: readonly SiteOption[];
  readonly origin: string;
}) {
  const [editing, setEditing] = useState<DeviceDto | null>(null);
  const [making, setMaking] = useState(false);
  const [link, setLink] = useState<{ readonly url: string; readonly name: string } | null>(null);
  const show = (token: string, name: string) => setLink({ url: `${origin}/kiosk/t/${token}`, name });
  return (
    <Panel
      title="Time clocks at the door"
      action={
        devices.length > 0 ? (
          <Button leadingIcon={<Plus aria-hidden />} onClick={() => setMaking(true)} data-testid="device-add">
            Make a time clock link
          </Button>
        ) : null
      }
    >
      {devices.length === 0 ? (
        <Teach
          size="sm"
          icon={Tablet}
          title="Turn any tablet into a time clock"
          why="Make a link, open it on a tablet at the door, and people clock in with their number and PIN. It keeps working when the wifi drops."
          points={[
            'Badge, number and PIN, or both',
            'English and Spanish on every screen',
            'Last seen and clock skew for each tablet',
            'Revoke a lost tablet in one tap',
          ]}
          actions={
            <Button
              leadingIcon={<Link2 aria-hidden />}
              onClick={() => setMaking(true)}
              data-testid="device-add"
            >
              Make a time clock link
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              onEdit={() => setEditing(device)}
              onLink={(token) => show(token, device.name)}
            />
          ))}
        </ul>
      )}
      {making ? (
        <DeviceDialog sites={sites} device={null} open onOpenChange={setMaking} onCreated={show} />
      ) : null}
      {editing ? (
        <DeviceDialog
          key={editing.id}
          sites={sites}
          device={editing}
          open
          onOpenChange={(open) => (open ? null : setEditing(null))}
          onCreated={show}
        />
      ) : null}
      <LinkDialog link={link} onClose={() => setLink(null)} />
    </Panel>
  );
}

function FenceRow({ site }: { readonly site: PhoneClockSettings['sites'][number] }) {
  const { run, pending, fields } = useRun();
  const [lat, setLat] = useState(site.lat === null ? '' : String(site.lat));
  const [lng, setLng] = useState(site.lng === null ? '' : String(site.lng));
  const [radius, setRadius] = useState(String(site.radiusM));
  const [locating, setLocating] = useState(false);
  const useHere = () => {
    if (!('geolocation' in navigator)) {
      toast.error('This browser cannot read a location', 'Type the latitude and longitude instead.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLat(position.coords.latitude.toFixed(6));
        setLng(position.coords.longitude.toFixed(6));
        setLocating(false);
        toast.success(
          'Location filled in',
          `About ${Math.round(position.coords.accuracy)} meters accurate. Save to keep it.`,
        );
      },
      () => {
        setLocating(false);
        toast.error('No location', 'Allow location for this page, or type the numbers.');
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  const save = () => {
    const toNumber = (value: string) => (value.trim() === '' ? null : Number(value));
    void run(
      'save',
      () =>
        saveSiteFenceAction({
          siteId: site.id,
          lat: toNumber(lat),
          lng: toNumber(lng),
          radiusM: Number(radius) || 150,
        }),
      { success: `Fence saved for ${site.name}` },
    );
  };
  return (
    <li className="rounded-lg border border-border-subtle p-3" data-testid="fence-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-fg">
          <MapPin aria-hidden className="size-4 text-icon" />
          {site.name}
        </p>
        {site.lat === null ? <Badge tone="neutral">No fence</Badge> : <Badge tone="success">Fence set</Badge>}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_8rem_auto] sm:items-end">
        <Field label="Latitude" error={fields.lat ?? null}>
          {({ inputId }) => (
            <Input
              id={inputId}
              inputMode="decimal"
              value={lat}
              placeholder="41.878100"
              onChange={(event) => setLat(event.target.value)}
            />
          )}
        </Field>
        <Field label="Longitude" error={fields.lng ?? null}>
          {({ inputId }) => (
            <Input
              id={inputId}
              inputMode="decimal"
              value={lng}
              placeholder="-87.629800"
              onChange={(event) => setLng(event.target.value)}
            />
          )}
        </Field>
        <Field label="Radius in meters" error={fields.radiusM ?? null}>
          {({ inputId }) => (
            <Input
              id={inputId}
              inputMode="numeric"
              value={radius}
              onChange={(event) => setRadius(event.target.value.replace(/\D/g, ''))}
            />
          )}
        </Field>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            leadingIcon={<LocateFixed aria-hidden />}
            loading={locating}
            onClick={useHere}
          >
            Use where I am
          </Button>
          <Button loading={pending === 'save'} onClick={save}>
            Save
          </Button>
        </div>
      </div>
    </li>
  );
}

export function PhoneClockPanel({ initial }: { readonly initial: PhoneClockSettings }) {
  const { run, pending } = useRun();
  const [phoneClock, setPhoneClock] = useState(initial.phoneClock);
  const [fenceMode, setFenceMode] = useState(initial.fenceMode);
  const save = (next: { phoneClock: boolean; fenceMode: PhoneClockSettings['fenceMode'] }) =>
    void run('save', () => savePhoneClockSettingsAction(next), { success: 'Phone clock saved' });
  return (
    <section id="phone" className="scroll-mt-24">
      <Panel title="Phone clock">
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex max-w-xl items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary-text">
                <Smartphone aria-hidden className="size-5" />
              </span>
              <p className="text-sm text-fg-secondary">
                People whose login is linked to them in Crew can clock in from their phone at /clock, in
                English or Spanish. Crew keeps only how far they were from the site, never where they were.
              </p>
            </div>
            <Switch
              label="Phone clock on"
              checked={phoneClock}
              disabled={pending === 'save'}
              onCheckedChange={(on) => {
                setPhoneClock(on);
                save({ phoneClock: on, fenceMode });
              }}
              data-testid="phone-clock-switch"
            />
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-fg">When someone is outside the fence</p>
            <ToggleGroup
              label="Fence mode"
              value={fenceMode}
              onValueChange={(value) => {
                setFenceMode(value);
                save({ phoneClock, fenceMode: value });
              }}
              options={[
                { value: 'off', label: 'Do not check' },
                { value: 'flag', label: 'Allow and flag it' },
                { value: 'block', label: 'Do not allow' },
              ]}
            />
            <p className="text-xs text-fg-muted">
              {fenceMode === 'off'
                ? 'Crew does not read the location at all.'
                : fenceMode === 'flag'
                  ? 'The punch is kept and the time card shows "Clocked in far from the site" for a supervisor.'
                  : 'The punch is refused with the distance, and the person is told to clock in when they get there.'}
            </p>
          </div>
          {fenceMode !== 'off' ? (
            <ul className="flex flex-col gap-3">
              {initial.sites.map((site) => (
                <FenceRow key={`${site.id}:${site.version}`} site={site} />
              ))}
            </ul>
          ) : null}
        </div>
      </Panel>
    </section>
  );
}
