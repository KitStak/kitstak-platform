'use client';
/**
 * The time clock at the door (docs/crew/SPEC.md 6.2). Opened from a device link on a tablet, never a
 * personal login. Big targets, high contrast, English and Spanish on every screen. Flow: idle (a
 * big clock, "Scan your badge or type your number"), identify (badge or number, then the PIN), the
 * person (only the buttons that fit), done (a big check, then back to idle).
 *
 * Offline: the roster is cached; a punch made with no network is queued in IndexedDB with a
 * client_ref made once here and the PIN sealed with this tablet's public key, then sent oldest first
 * when the network is back. A retry never makes a second punch. A reload with no network still
 * opens (the service worker in /kiosk/sw.js keeps the page).
 */
import { Select } from '../../components/ui/select';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CloudOff,
  Coffee,
  Delete,
  Languages,
  LogIn,
  LogOut,
  MapPin,
  Repeat,
  ScanLine,
  Utensils,
  Wifi,
} from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { CrewMark } from '@/features/shell/logo';
import type { IdentifyResult, KioskPerson, KioskPunchResult, KioskState } from '@/server/domain/kiosk-public';
import { allowedNext, type PunchKind } from '@/lib/time/segments';
import { withQueue } from './queue-state';
import {
  addToQueue,
  bumpAttempts,
  cachedState,
  cacheState,
  hashBadgeText,
  KioskHttpError,
  kioskPost,
  newClientRef,
  readQueue,
  removeFromQueue,
  sealPin,
  type QueuedPunch,
} from './kiosk-store';
import { WORDS, type Lang, type Words } from './kiosk-words';

type Screen = 'idle' | 'pin' | 'person' | 'area' | 'photo' | 'done';
type BreakKind = 'meal' | 'rest';

interface Current {
  readonly person: KioskPerson;
  readonly personToken: string | null;
  readonly via: 'badge' | 'number';
  readonly pin: string;
  readonly defaultAreaId: string | null;
  readonly offline: boolean;
}

interface Pending {
  readonly kind: PunchKind;
  readonly breakKind: BreakKind | null;
  readonly areaId: string | null;
  readonly pulseJobId?: string | null;
}

interface Done {
  readonly text: string;
  readonly note: string | null;
  readonly queued: boolean;
  readonly person: KioskPerson;
  readonly ok: boolean;
}

const APP_VERSION = 'crew-kiosk-3';
const REFRESH_MS = 5 * 60_000;
const FLUSH_MS = 20_000;
const DONE_MS = 4_000;
/** The error code of a kiosk call while Crew is view only (LC-7): the tablet pauses and keeps its queue. */
const PLAN_PAUSED = 'plan.read_only';

const big =
  'inline-flex min-h-16 select-none items-center justify-center gap-3 rounded-2xl px-6 text-2xl font-semibold transition focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40';
const primary = cn(big, 'bg-primary text-primary-fg hover:bg-primary-hover active:bg-primary-active');
const quiet = cn(big, 'border-2 border-border-strong bg-panel text-fg hover:bg-muted active:bg-pressed');
const danger = cn(big, 'bg-danger text-fg-inverse hover:bg-danger-hover active:bg-danger-active');

function timeIn(
  zone: string,
  date: Date,
  options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' },
): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', options).format(date);
  }
}

interface PadProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly max: number;
  readonly onEnter: () => void;
  readonly enterLabel: string;
  readonly busy: boolean;
  readonly onTouch: () => void;
  readonly words: Words;
  readonly mask?: boolean;
  readonly testId: string;
}

/** The big number pad: digits, clear, back, and the main button. */
function Pad({
  value,
  onChange,
  max,
  onEnter,
  enterLabel,
  busy,
  onTouch,
  words,
  mask = false,
  testId,
}: PadProps) {
  const add = (digit: string) => {
    onTouch();
    if (value.length < max) onChange(value + digit);
  };
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4" data-testid={testId}>
      <div
        className={cn(
          'flex min-h-20 items-center justify-center rounded-2xl border-2 border-border-strong bg-panel px-4 font-semibold tabular-nums text-fg',
          mask ? 'text-5xl tracking-[0.5em]' : 'text-4xl tracking-widest',
        )}
        aria-live="polite"
      >
        {mask
          ? '•'.repeat(value.length) || (
              <span className="text-2xl tracking-normal text-fg-muted">{words.typePin}</span>
            )
          : value || <span className="text-2xl tracking-normal text-fg-muted">{words.typeNumber}</span>}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button
            key={digit}
            type="button"
            className={cn(quiet, 'min-h-20 text-4xl')}
            onClick={() => add(digit)}
            data-testid={`key-${digit}`}
          >
            {digit}
          </button>
        ))}
        <button
          type="button"
          className={cn(quiet, 'min-h-20 text-xl')}
          onClick={() => {
            onTouch();
            onChange('');
          }}
        >
          {words.clear}
        </button>
        <button
          type="button"
          className={cn(quiet, 'min-h-20 text-4xl')}
          onClick={() => add('0')}
          data-testid="key-0"
        >
          0
        </button>
        <button
          type="button"
          aria-label={words.back}
          className={cn(quiet, 'min-h-20')}
          onClick={() => {
            onTouch();
            onChange(value.slice(0, -1));
          }}
        >
          <Delete aria-hidden className="size-8" />
        </button>
      </div>
      <button
        type="button"
        className={cn(primary, 'min-h-20 text-3xl')}
        disabled={busy || value.length === 0}
        onClick={onEnter}
        data-testid={`${testId}-enter`}
      >
        {enterLabel}
      </button>
    </div>
  );
}

/**
 * The first visit loads the page and its files before the service worker controls the tab, so they
 * never pass through it. Hand the worker the page address and every same origin app file this page
 * loaded, so a reload with no network still opens after a single online visit.
 */
function askWorkerToKeepPage(registration: ServiceWorkerRegistration): void {
  const worker = registration.active ?? navigator.serviceWorker.controller;
  if (!worker) return;
  const origin = window.location.origin;
  const loaded = performance
    .getEntriesByType('resource')
    .map((entry) => entry.name)
    .concat(
      Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'), (node) => node.src),
      Array.from(document.querySelectorAll<HTMLLinkElement>('link[href]'), (node) => node.href),
    )
    .filter((href) => {
      try {
        const url = new URL(href);
        return (
          url.origin === origin &&
          (url.pathname.startsWith('/_next/static/') || /\.(?:png|svg|ico|woff2?)$/.test(url.pathname))
        );
      } catch {
        return false;
      }
    });
  worker.postMessage({ type: 'precache', urls: [window.location.href, ...new Set(loaded)] });
}

export function KioskApp({ token, deviceKey }: { readonly token: string; readonly deviceKey: string }) {
  const [kstate, setKstate] = useState<KioskState | null>(null);
  const [inactive, setInactive] = useState(false);
  // Crew is view only (LC-7): the server answers `plan.read_only`. Saved punches stay queued.
  const [paused, setPaused] = useState(false);
  const [online, setOnline] = useState(true);
  const [lang, setLang] = useState<Lang>('en');
  const [screen, setScreen] = useState<Screen>('idle');
  const [entry, setEntry] = useState('');
  const [badge, setBadge] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [pin, setPin] = useState('');
  const [current, setCurrent] = useState<Current | null>(null);
  const [jobChoice, setJobChoice] = useState<string | null>();
  const [areaChoice, setAreaChoice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [queue, setQueue] = useState<QueuedPunch[]>([]);
  const [busy, setBusy] = useState(false);
  // Null until the first tick in the browser, so the server and the tablet never disagree on the minute.
  const [now, setNow] = useState<Date | null>(null);
  const [countdown, setCountdown] = useState(3);
  const lastActivity = useRef(0);
  const flushing = useRef(false);
  const scanInput = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const t = WORDS[lang];
  const zone = kstate?.device.timezone ?? 'America/Chicago';
  const areaName = useCallback(
    (id: string | null) => (id ? (kstate?.areas.find((area) => area.id === id)?.name ?? null) : null),
    [kstate],
  );

  const touch = useCallback(() => {
    lastActivity.current = Date.now();
  }, []);

  const reset = useCallback(() => {
    setScreen('idle');
    setEntry('');
    setBadge(null);
    setTyping(false);
    setPin('');
    setCurrent(null);
    setPending(null);
    setAreaChoice(null);
    setJobChoice(undefined);
    setMessage(null);
    setDone(null);
    setLang(kstate?.device.defaultLanguage ?? 'en');
  }, [kstate]);

  const refreshQueue = useCallback(async () => {
    try {
      setQueue(await readQueue(deviceKey));
    } catch {
      setQueue([]);
    }
  }, [deviceKey]);

  /* State and queue -------------------------------------------------------------------------- */

  const refresh = useCallback(async () => {
    try {
      const fresh = await kioskPost<KioskState>(token, 'state', {
        deviceTime: new Date().toISOString(),
        appVersion: APP_VERSION,
      });
      setKstate(fresh);
      cacheState(deviceKey, fresh);
      setOnline(true);
      setInactive(false);
      setPaused(false);
      return true;
    } catch (error) {
      if (error instanceof KioskHttpError && error.code === PLAN_PAUSED) setPaused(true);
      else if (error instanceof KioskHttpError && error.status === 404) setInactive(true);
      else setOnline(false);
      return false;
    }
  }, [token, deviceKey]);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      const items = await readQueue(deviceKey);
      for (const item of items) {
        try {
          await kioskPost<KioskPunchResult>(token, 'punch', {
            clientRef: item.clientRef,
            kind: item.kind,
            breakKind: item.breakKind,
            areaId: item.areaId,
            pulseJobId: item.pulseJobId,
            deviceTime: item.deviceTime,
            queued: {
              personId: item.personId,
              via: item.via,
              pinCipher: item.pinCipher,
              keyVersion: item.keyVersion,
            },
          });
          if (item.photo)
            await kioskPost(token, 'photo', { clientRef: item.clientRef, jpegBase64: item.photo }).catch(
              () => undefined,
            );
          await removeFromQueue(item.clientRef);
          setOnline(true);
        } catch (error) {
          if (error instanceof KioskHttpError) {
            // Paused: keep this punch and every one after it on the tablet.
            if (error.code === PLAN_PAUSED) {
              setPaused(true);
              break;
            }
            if (error.status === 404 && error.message.includes('not active')) {
              setInactive(true);
              break;
            }
            if (error.status >= 500 || error.status === 429) break;
            // The server will never take it (the person was removed): keep trying a few times, then let it go.
            if (item.attempts >= 4) await removeFromQueue(item.clientRef);
            else await bumpAttempts(deviceKey, item);
            continue;
          }
          setOnline(false);
          break;
        }
      }
    } finally {
      flushing.current = false;
      await refreshQueue();
    }
  }, [deviceKey, token, refreshQueue]);

  useEffect(() => {
    lastActivity.current = Date.now();
    void Promise.resolve().then(() => {
      const cached = cachedState(deviceKey);
      if (cached) {
        setKstate((current) => current ?? cached);
        setLang(cached.device.defaultLanguage);
      }
      void refreshQueue();
      void refresh().then((ok) => {
        if (ok) void flush();
      });
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/kiosk/sw.js', { scope: '/kiosk/' })
        .then(() => navigator.serviceWorker.ready)
        .then((registration) => askWorkerToKeepPage(registration))
        .catch(() => undefined);
    }
    const goOnline = () => {
      setOnline(true);
      void refresh().then(() => flush());
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    const refreshTimer = window.setInterval(() => void refresh(), REFRESH_MS);
    const flushTimer = window.setInterval(() => void flush(), FLUSH_MS);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.clearInterval(refreshTimer);
      window.clearInterval(flushTimer);
    };
    // Run once per tablet link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceKey]);

  // The clock, the idle lock and the done screen timer.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
      if (screen === 'idle' || screen === 'photo') return;
      const limit = screen === 'done' ? DONE_MS : (kstate?.device.idleSeconds ?? 20) * 1000;
      if (Date.now() - lastActivity.current > limit) reset();
    }, 500);
    return () => window.clearInterval(timer);
  }, [screen, kstate, reset]);

  // Keep the hidden badge field focused while idle, so a USB or Bluetooth scanner can type into it.
  useEffect(() => {
    if (screen === 'idle' && !typing && kstate?.device.identifyMode !== 'number_pin')
      scanInput.current?.focus();
  }, [screen, typing, kstate]);

  /* Identify --------------------------------------------------------------------------------- */

  const offlineFind = useCallback(
    async (input: { readonly number?: string; readonly badge?: string }): Promise<KioskPerson | null> => {
      if (!kstate) return null;
      if (input.badge) {
        const hash = await hashBadgeText(input.badge);
        return kstate.roster.find((person) => person.badgeHash === hash) ?? null;
      }
      const wanted = (input.number ?? '').trim().toLowerCase();
      return kstate.roster.find((person) => person.number.toLowerCase() === wanted) ?? null;
    },
    [kstate],
  );

  const openPerson = useCallback(
    (person: KioskPerson, extra: Omit<Current, 'person'>) => {
      setCurrent({ person, ...extra });
      setLang(person.language);
      setAreaChoice(extra.defaultAreaId);
      setJobChoice(undefined);
      setMessage(null);
      setScreen('person');
      touch();
    },
    [touch],
  );

  const identify = useCallback(
    async (input: { readonly number?: string; readonly badge?: string; readonly pin?: string }) => {
      if (!kstate) return;
      setBusy(true);
      setMessage(null);
      const via: 'badge' | 'number' = input.badge ? 'badge' : 'number';
      try {
        const result = await kioskPost<IdentifyResult>(token, 'identify', {
          number: input.number ?? null,
          badge: input.badge ?? null,
          pin: input.pin ?? null,
        });
        setOnline(true);
        if (result.ok) {
          openPerson(withQueue(result.person, queue), {
            personToken: result.personToken,
            via,
            pin: input.pin ?? '',
            defaultAreaId: result.defaultAreaId,
            offline: false,
          });
          return;
        }
        setPin('');
        if (result.reason === 'not_found') {
          setMessage(t.notFound);
          setScreen('idle');
          setEntry('');
        } else if (result.reason === 'wrong_pin') setMessage(t.wrongPin(result.triesLeft ?? 0));
        else if (result.reason === 'locked') {
          setMessage(t.locked(timeIn(zone, new Date(result.lockedUntil ?? Date.now()))));
          setScreen('idle');
          setEntry('');
        } else {
          setMessage(t.noPin);
          setScreen('idle');
        }
      } catch (error) {
        if (error instanceof KioskHttpError && error.status < 500 && error.status !== 429) {
          if (error.code === PLAN_PAUSED) setPaused(true);
          if (error.status === 404 && error.message.includes('not active')) setInactive(true);
          setMessage(error.message);
          return;
        }
        // No network: check the cached roster and take the PIN as typed; the server checks it later.
        setOnline(false);
        const person = await offlineFind(input);
        if (!person) {
          setMessage(t.notFound);
          setScreen('idle');
          setEntry('');
          setPin('');
          return;
        }
        openPerson(withQueue(person, queue), {
          personToken: null,
          via,
          pin: input.pin ?? '',
          defaultAreaId: person.areaId ?? person.today?.areaId ?? person.usualAreaId,
          offline: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [kstate, token, queue, openPerson, offlineFind, t, zone],
  );

  const needsPinFor = useCallback(
    (via: 'badge' | 'number') => via === 'number' || kstate?.device.identifyMode === 'badge_pin',
    [kstate],
  );

  const submitNumber = useCallback(() => {
    if (!entry.trim()) return;
    touch();
    setMessage(null);
    setScreen('pin');
  }, [entry, touch]);

  const submitBadge = useCallback(
    (value: string) => {
      const clean = value.trim();
      if (!clean) return;
      touch();
      setBadge(clean);
      if (needsPinFor('badge')) {
        setMessage(null);
        setScreen('pin');
      } else void identify({ badge: clean });
    },
    [identify, needsPinFor, touch],
  );

  const submitPin = useCallback(() => {
    if (pin.length < 4) return;
    void identify(badge ? { badge, pin } : { number: entry, pin });
  }, [pin, badge, entry, identify]);

  /* Punch ------------------------------------------------------------------------------------ */

  const takePhoto = useCallback(async (): Promise<string | null> => {
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: 320, height: 240 },
        audio: false,
      });
      if (video.current) {
        video.current.srcObject = stream;
        await video.current.play();
      }
      for (let left = 3; left > 0; left -= 1) {
        setCountdown(left);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const context = canvas.getContext('2d');
      if (!context || !video.current) return null;
      context.drawImage(video.current, 0, 0, 320, 240);
      return canvas.toDataURL('image/jpeg', 0.6).split(',')[1] ?? null;
    } catch {
      return null;
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
    }
  }, []);

  const doneText = useCallback(
    (kind: PunchKind, breakKind: BreakKind | null, time: string, areaId: string | null) => {
      if (kind === 'in') return t.doneIn(time);
      if (kind === 'out') return t.doneOut(time);
      if (kind === 'break_start') return breakKind === 'rest' ? t.doneRest(time) : t.doneMeal(time);
      if (kind === 'break_end') return t.doneBreakEnd(time);
      return t.doneSwitch(time, areaName(areaId));
    },
    [t, areaName],
  );

  const queuePunch = useCallback(
    async (who: Current, punch: Pending, photo: string | null, clientRef: string, deviceTime: string) => {
      if (!kstate) return;
      const needsPin = needsPinFor(who.via);
      const pinCipher =
        needsPin && who.pin ? await sealPin(kstate.device.publicKey, who.pin).catch(() => null) : null;
      const item: QueuedPunch = {
        clientRef,
        personId: who.person.id,
        kind: punch.kind as QueuedPunch['kind'],
        breakKind: punch.breakKind,
        areaId: punch.areaId,
        pulseJobId: punch.pulseJobId,
        deviceTime,
        via: who.via,
        pinCipher,
        keyVersion: kstate.device.keyVersion,
        photo,
        attempts: 0,
        createdAt: Date.now(),
      };
      await addToQueue(deviceKey, item);
      const nextQueue = [...queue, item];
      setQueue(nextQueue);
      const person = withQueue(who.person, [item]);
      setDone({
        text: doneText(punch.kind, punch.breakKind, timeIn(zone, new Date(deviceTime)), punch.areaId),
        note: t.savedOnTablet,
        queued: true,
        person,
        ok: true,
      });
      setScreen('done');
      touch();
    },
    [kstate, needsPinFor, deviceKey, queue, doneText, zone, t, touch],
  );

  const punch = useCallback(
    async (next: Pending) => {
      if (!current || !kstate) return;
      setBusy(true);
      setMessage(null);
      touch();
      let photo: string | null = null;
      if (kstate.device.photoOnPunch) {
        setPending(next);
        setScreen('photo');
        photo = await takePhoto();
        if (!photo) setMessage(t.noCamera);
      }
      const clientRef = newClientRef();
      const deviceTime = new Date().toISOString();
      try {
        if (!current.personToken) throw new TypeError('offline');
        const result = await kioskPost<KioskPunchResult>(token, 'punch', {
          clientRef,
          kind: next.kind,
          breakKind: next.breakKind,
          areaId: next.areaId,
          pulseJobId: next.pulseJobId,
          deviceTime,
          personToken: current.personToken,
        });
        setOnline(true);
        if (result.status === 'saved' || result.status === 'duplicate') {
          if (photo) void kioskPost(token, 'photo', { clientRef, jpegBase64: photo }).catch(() => undefined);
          setDone({
            text: doneText(next.kind, next.breakKind, result.atText, next.areaId),
            note: photo || !kstate.device.photoOnPunch ? null : t.noCamera,
            queued: false,
            person: result.person,
            ok: true,
          });
          setScreen('done');
        } else if (result.status === 'already') {
          setDone({ text: t.alreadyDone, note: null, queued: false, person: result.person, ok: true });
          setScreen('done');
        } else if (result.status === 'refused') {
          const reason =
            result.reason === 'already_in'
              ? t.alreadyIn(result.sinceText)
              : result.reason === 'not_in'
                ? t.notIn
                : result.reason === 'on_break'
                  ? t.onBreakNow
                  : result.reason === 'week_locked'
                    ? t.weekLocked
                    : t.notOnBreak;
          setCurrent({ ...current, person: result.person });
          setMessage(reason);
          setScreen('person');
        }
        void refresh();
      } catch (error) {
        if (error instanceof KioskHttpError && error.status === 401) {
          reset();
          setMessage(t.typePin);
          return;
        }
        if (error instanceof KioskHttpError && error.code === PLAN_PAUSED) {
          reset();
          setPaused(true);
          return;
        }
        if (error instanceof KioskHttpError && error.status < 500 && error.status !== 429) {
          setMessage(error.message);
          setScreen('person');
          return;
        }
        setOnline(false);
        await queuePunch(current, next, photo, clientRef, deviceTime);
      } finally {
        setBusy(false);
        setPending(null);
        touch();
      }
    },
    [current, kstate, token, takePhoto, doneText, refresh, reset, queuePunch, t, touch],
  );

  /* Render ----------------------------------------------------------------------------------- */

  const header = (
    <header className="flex items-center justify-between gap-4 px-6 pt-5">
      <div className="flex min-w-0 items-center gap-3">
        <CrewMark size={36} />
        <div className="min-w-0">
          <p className="truncate text-xl font-semibold text-fg">{kstate?.device.siteName ?? 'Crew'}</p>
          <p className="truncate text-sm text-fg-muted">{kstate?.device.name}</p>
        </div>
      </div>
      <div className="flex items-center gap-3">
        {queue.length > 0 ? (
          <span
            className="rounded-full bg-warning-subtle px-3 py-1.5 text-base font-medium text-warning-text"
            data-testid="kiosk-queue"
          >
            {t.waiting(queue.length)}
          </span>
        ) : null}
        <span
          className={cn(
            'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-base font-medium',
            online ? 'bg-success-subtle text-success-text' : 'bg-danger-subtle text-danger-text',
          )}
          data-testid="kiosk-online"
        >
          {online ? <Wifi aria-hidden className="size-5" /> : <CloudOff aria-hidden className="size-5" />}
          {online ? t.online : t.offline}
        </span>
        <button
          type="button"
          className="inline-flex min-h-14 items-center gap-2 rounded-2xl border-2 border-border-strong bg-panel px-4 text-lg font-semibold text-fg hover:bg-muted"
          onClick={() => {
            touch();
            setLang(lang === 'en' ? 'es' : 'en');
          }}
          data-testid="kiosk-language"
        >
          <Languages aria-hidden className="size-6" />
          {t.language}
        </button>
      </div>
    </header>
  );

  if (inactive) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-app p-6" data-testid="kiosk-inactive">
        <div className="max-w-lg text-center">
          <CrewMark size={56} className="mx-auto" />
          <h1 className="mt-6 text-4xl font-semibold text-fg">{t.linkInactive}</h1>
          <p className="mt-3 text-2xl text-fg-secondary">{t.linkInactiveHelp}</p>
          {queue.length > 0 ? (
            <p className="mt-6 text-xl text-warning-text">{t.waiting(queue.length)}</p>
          ) : null}
        </div>
      </main>
    );
  }

  if (paused) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-app p-6" data-testid="kiosk-paused">
        <div className="max-w-lg text-center">
          <CrewMark size={56} className="mx-auto" />
          <h1 className="mt-6 text-4xl font-semibold text-fg">{t.paused}</h1>
          <p className="mt-3 text-2xl text-fg-secondary">{t.pausedHelp}</p>
          {queue.length > 0 ? (
            <p className="mt-6 text-xl text-warning-text">{t.waiting(queue.length)}</p>
          ) : null}
        </div>
      </main>
    );
  }

  if (!kstate) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-app p-6" aria-busy="true">
        <CrewMark size={56} className="animate-pulse motion-reduce:animate-none" />
        <p className="text-2xl text-fg-secondary">{online ? t.loading : t.noSignal}</p>
        {!online ? (
          <button type="button" className={quiet} onClick={() => void refresh()}>
            {t.tryAgain}
          </button>
        ) : null}
      </main>
    );
  }

  const banner = message ? (
    <p
      role="alert"
      className="mx-auto mt-4 max-w-2xl rounded-2xl bg-danger-subtle px-5 py-4 text-center text-xl font-medium text-danger-text"
      data-testid="kiosk-message"
    >
      {message}
    </p>
  ) : null;

  const shell = (body: React.ReactNode) => (
    <main className="flex min-h-dvh flex-col bg-app" onPointerDown={touch} onKeyDown={touch}>
      {header}
      {banner}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-6">{body}</div>
    </main>
  );

  if (screen === 'idle') {
    const badgeMode = kstate.device.identifyMode !== 'number_pin';
    return shell(
      <div
        className="grid w-full max-w-5xl items-center justify-items-center gap-8 text-center landscape:md:grid-cols-2"
        data-testid="kiosk-idle"
      >
        <div className="flex flex-col items-center gap-6">
          <div>
            <p
              className="text-[clamp(4.5rem,13vw,9rem)] font-semibold leading-none tracking-tight text-fg tabular-nums landscape:md:text-[clamp(4rem,9vw,7.5rem)]"
              data-testid="kiosk-clock"
            >
              {now ? timeIn(zone, now) : ' '}
            </p>
            <p className="mt-3 text-2xl text-fg-secondary">
              {now ? timeIn(zone, now, { weekday: 'long', month: 'long', day: 'numeric' }) : ' '}
            </p>
          </div>
          <p className="text-3xl font-semibold text-fg">
            {badgeMode && !typing ? t.scanBadge : badgeMode ? t.scanOrType : t.typeNumber}
          </p>
        </div>
        <div className="flex w-full flex-col items-center gap-4">
          {badgeMode && !typing ? (
            <div className="flex flex-col items-center gap-4">
              <ScanLine aria-hidden className="size-24 text-primary-text" />
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = scanInput.current?.value ?? '';
                  if (scanInput.current) scanInput.current.value = '';
                  submitBadge(value);
                }}
              >
                <input
                  ref={scanInput}
                  aria-label={t.scanBadge}
                  className="sr-only"
                  autoComplete="off"
                  inputMode="none"
                  data-testid="kiosk-badge-input"
                />
              </form>
              <button
                type="button"
                className={quiet}
                onClick={() => setTyping(true)}
                data-testid="kiosk-type-number"
              >
                {t.typeNumberInstead}
              </button>
            </div>
          ) : (
            <Pad
              value={entry}
              onChange={setEntry}
              max={12}
              onEnter={submitNumber}
              enterLabel={t.next}
              busy={busy}
              onTouch={touch}
              words={t}
              testId="kiosk-number"
            />
          )}
          {badgeMode && typing ? (
            <button
              type="button"
              className="text-xl font-medium text-fg-link underline"
              onClick={() => {
                setTyping(false);
                setEntry('');
              }}
            >
              <ScanLine aria-hidden className="mr-2 inline size-5" />
              {t.scanBadge}
            </button>
          ) : null}
        </div>
      </div>,
    );
  }

  if (screen === 'pin') {
    return shell(
      <div className="flex w-full flex-col items-center gap-6" data-testid="kiosk-pin">
        <p className="text-3xl font-semibold text-fg">{t.typePin}</p>
        <Pad
          value={pin}
          onChange={setPin}
          max={kstate.device.pinLength}
          onEnter={submitPin}
          enterLabel={t.next}
          busy={busy}
          onTouch={touch}
          words={t}
          mask
          testId="kiosk-pin-pad"
        />
        <button type="button" className={quiet} onClick={reset}>
          <ArrowLeft aria-hidden className="size-6" />
          {t.back}
        </button>
      </div>,
    );
  }

  if (screen === 'photo') {
    return shell(
      <div className="flex flex-col items-center gap-6" data-testid="kiosk-photo">
        <p className="text-3xl font-semibold text-fg">{t.smile}</p>
        <video ref={video} muted playsInline className="h-60 w-80 rounded-2xl bg-sunken object-cover" />
        <p className="font-display text-7xl text-primary-text tabular-nums">{t.photoIn(countdown)}</p>
      </div>,
    );
  }

  if (screen === 'done' && done) {
    return shell(
      <div className="flex w-full max-w-2xl flex-col items-center gap-6 text-center" data-testid="kiosk-done">
        <span
          className={cn(
            'flex size-36 items-center justify-center rounded-full',
            done.queued ? 'bg-warning-subtle text-warning-text' : 'bg-success-subtle text-success-text',
          )}
        >
          {done.queued ? (
            <CloudOff aria-hidden className="size-20" />
          ) : (
            <Check aria-hidden className="size-24" strokeWidth={3} />
          )}
        </span>
        <p className="text-4xl font-semibold text-fg" data-testid="kiosk-done-text">
          {done.text}
        </p>
        {done.note ? <p className="text-2xl text-fg-secondary">{done.note}</p> : null}
        <div className="w-full rounded-2xl border border-border-subtle bg-panel p-5 text-left">
          <p className="text-lg font-semibold text-fg-secondary">{t.nextShifts}</p>
          {done.person.next.length === 0 ? (
            <p className="mt-2 text-xl text-fg-muted">{t.noShifts}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {done.person.next.map((shift) => (
                <li
                  key={`${shift.date}${shift.start}`}
                  className="flex justify-between gap-4 text-xl text-fg tabular-nums"
                >
                  <span>
                    {new Intl.DateTimeFormat(lang === 'es' ? 'es-US' : 'en-US', {
                      weekday: 'long',
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    }).format(new Date(`${shift.date}T12:00:00Z`))}
                  </span>
                  <span>{t.range(shift.start, shift.end)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" className={primary} onClick={reset} data-testid="kiosk-done-close">
          <Check aria-hidden className="size-7" />
          OK
        </button>
      </div>,
    );
  }

  if (!current) return shell(null);
  const person = current.person;
  const allowed = allowedNext(person.state);
  const since = person.since ? timeIn(zone, new Date(person.since)) : '';
  const stateLine =
    person.state === 'working'
      ? t.working(since, areaName(person.areaId))
      : person.state === 'on_break'
        ? person.breakKind === 'rest'
          ? t.onRest(since)
          : t.onMeal(since)
        : t.notClockedIn;

  if (screen === 'area') {
    const forKind = pending?.kind ?? 'in';
    return shell(
      <div className="flex w-full max-w-4xl flex-col items-center gap-6" data-testid="kiosk-areas">
        <p className="text-3xl font-semibold text-fg">{t.pickArea}</p>
        <div className="grid w-full grid-cols-2 gap-4 sm:grid-cols-3">
          {kstate.areas.map((area) => (
            <button
              key={area.id}
              type="button"
              className={cn(
                quiet,
                'min-h-28 flex-col text-2xl',
                areaChoice === area.id && 'border-primary bg-primary-subtle',
              )}
              onClick={() => {
                setAreaChoice(area.id);
                if (forKind === 'switch')
                  void punch({ kind: 'switch', breakKind: null, areaId: area.id, pulseJobId: jobChoice });
                else setScreen('person');
              }}
              data-testid={`kiosk-area-${area.id}`}
            >
              <span
                aria-hidden
                className="size-4 rounded-full"
                style={{ background: area.color ?? 'var(--color-border-strong)' }}
              />
              {area.name}
            </button>
          ))}
        </div>
        <button type="button" className={quiet} onClick={() => setScreen('person')}>
          <ArrowLeft aria-hidden className="size-6" />
          {t.back}
        </button>
      </div>,
    );
  }

  return shell(
    <div className="flex w-full max-w-3xl flex-col gap-6" data-testid="kiosk-person">
      <div className="text-center">
        <h1 className="text-5xl font-semibold text-fg" data-testid="kiosk-hi">
          {t.hi(person.firstName)}
        </h1>
        <p
          className={cn('mt-3 text-2xl', person.state === 'off' ? 'text-fg-secondary' : 'text-fg')}
          data-testid="kiosk-state"
        >
          {stateLine}
        </p>
        {person.today ? (
          <p className="mt-1 text-xl text-fg-muted">{t.shiftToday(person.today.start, person.today.end)}</p>
        ) : null}
        {current.offline ? <p className="mt-2 text-lg text-warning-text">{t.savedOnTablet}</p> : null}
      </div>
      <div className="grid gap-4">
        {kstate.jobs?.length && (allowed.includes('in') || allowed.includes('switch')) ? (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-w-0 flex-1 items-center gap-3 text-xl text-fg">
              {t.job}
              <Select
                aria-label={t.job}
                size="lg"
                className="min-h-14 min-w-0 flex-1 rounded-xl text-xl"
                value={
                  jobChoice ?? (jobChoice === undefined && allowed.includes('switch') ? 'current' : 'none')
                }
                disabled={busy}
                onValueChange={(value) => {
                  touch();
                  setJobChoice(value === 'current' ? undefined : value === 'none' ? null : value);
                }}
                options={[
                  ...(allowed.includes('switch') ? [{ value: 'current', label: t.keepJob }] : []),
                  { value: 'none', label: t.noJob },
                  ...kstate.jobs.map((job) => ({ value: job.id, label: job.name })),
                ]}
                data-testid="kiosk-job"
              />
            </label>
            {allowed.includes('switch') ? (
              <button
                type="button"
                className={quiet}
                disabled={busy || jobChoice === undefined}
                data-testid="kiosk-switch-job"
                onClick={() =>
                  void punch({
                    kind: 'switch',
                    breakKind: null,
                    areaId: person.areaId,
                    pulseJobId: jobChoice,
                  })
                }
              >
                {t.switchJob}
              </button>
            ) : null}
          </div>
        ) : null}
        {allowed.includes('in') ? (
          <>
            <div className="flex items-center justify-between gap-4 rounded-2xl border border-border-subtle bg-panel px-5 py-4">
              <span className="flex min-w-0 items-center gap-3 text-xl text-fg">
                <MapPin aria-hidden className="size-6 shrink-0 text-icon" />
                <span className="truncate">{areaName(areaChoice) ?? t.pickArea}</span>
              </span>
              {kstate.areas.length > 0 ? (
                <button
                  type="button"
                  className="min-h-14 rounded-xl px-4 text-xl font-semibold text-fg-link hover:bg-muted"
                  onClick={() => {
                    setPending({ kind: 'in', breakKind: null, areaId: null });
                    setScreen('area');
                  }}
                  data-testid="kiosk-change-area"
                >
                  {t.change}
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className={cn(primary, 'min-h-24 text-4xl')}
              disabled={busy}
              onClick={() =>
                void punch({ kind: 'in', breakKind: null, areaId: areaChoice, pulseJobId: jobChoice })
              }
              data-testid="kiosk-clock-in"
            >
              <LogIn aria-hidden className="size-9" />
              {t.clockIn}
            </button>
          </>
        ) : null}
        {allowed.includes('break_end') ? (
          <button
            type="button"
            className={cn(primary, 'min-h-24 text-4xl')}
            disabled={busy}
            onClick={() => void punch({ kind: 'break_end', breakKind: null, areaId: null })}
            data-testid="kiosk-break-end"
          >
            <Repeat aria-hidden className="size-9" />
            {t.endBreak}
          </button>
        ) : null}
        {allowed.includes('break_start') ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <button
              type="button"
              className={quiet}
              disabled={busy}
              onClick={() => void punch({ kind: 'break_start', breakKind: 'meal', areaId: null })}
              data-testid="kiosk-meal"
            >
              <Utensils aria-hidden className="size-7" />
              {t.startMeal}
            </button>
            <button
              type="button"
              className={quiet}
              disabled={busy}
              onClick={() => void punch({ kind: 'break_start', breakKind: 'rest', areaId: null })}
              data-testid="kiosk-rest"
            >
              <Coffee aria-hidden className="size-7" />
              {t.startRest}
            </button>
          </div>
        ) : null}
        {allowed.includes('switch') && kstate.areas.length > 1 ? (
          <button
            type="button"
            className={quiet}
            disabled={busy}
            onClick={() => {
              setPending({ kind: 'switch', breakKind: null, areaId: null });
              setAreaChoice(person.areaId);
              setScreen('area');
            }}
            data-testid="kiosk-switch"
          >
            <MapPin aria-hidden className="size-7" />
            {t.switchArea}
          </button>
        ) : null}
        {allowed.includes('out') ? (
          <button
            type="button"
            className={cn(danger, 'min-h-24 text-4xl')}
            disabled={busy}
            onClick={() => void punch({ kind: 'out', breakKind: null, areaId: null })}
            data-testid="kiosk-clock-out"
          >
            <LogOut aria-hidden className="size-9" />
            {t.clockOut}
          </button>
        ) : null}
      </div>
      <button type="button" className={cn(quiet, 'self-center')} onClick={reset} data-testid="kiosk-cancel">
        <ArrowLeft aria-hidden className="size-6" />
        {t.cancel}
      </button>
    </div>,
  );
}
