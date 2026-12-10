'use client';
/**
 * The phone clock (docs/crew/SPEC.md 6.3): the same buttons as the time clock at the door, in English
 * or Spanish. When the site has a fence, the location is read once per punch and only the distance is
 * kept. No offline queue on the phone: with no signal it says so.
 */
import { useState } from 'react';
import { Check, Coffee, Languages, LogIn, LogOut, MapPin, Repeat, ShieldCheck, Utensils } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { phonePunchAction } from '@/server/actions/clock';
import type { PhoneClockDto, PhonePunchResult } from '@/server/domain/phone-clock';
import type { PunchKind } from '@/lib/time/segments';
import { newClientRef } from '@/features/kiosk/kiosk-store';
import { distanceText, WORDS, type Lang } from '@/features/kiosk/kiosk-words';

const base =
  'inline-flex min-h-16 w-full select-none items-center justify-center gap-3 rounded-2xl px-5 text-xl font-semibold transition focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50';
const primary = cn(base, 'bg-primary text-primary-fg hover:bg-primary-hover active:bg-primary-active');
const quiet = cn(base, 'border-2 border-border-strong bg-panel text-fg hover:bg-muted active:bg-pressed');

interface Location {
  readonly lat: number;
  readonly lng: number;
  readonly accuracyM: number;
}

function readLocation(): Promise<Location | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracyM: Math.round(position.coords.accuracy),
        }),
      () => resolve(null),
      // A fresh reading every punch: a cached one from the parking lot would refuse a person who just walked in.
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
    );
  });
}

export function PhoneClockView({ initial }: { readonly initial: PhoneClockDto }) {
  const [clock, setClock] = useState(initial);
  const [lang, setLang] = useState<Lang>(initial.person.language);
  const [areaId, setAreaId] = useState<string | null>(initial.defaultAreaId);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    readonly tone: 'ok' | 'warn' | 'error';
    readonly text: string;
  } | null>(null);
  const [picking, setPicking] = useState(false);
  const t = WORDS[lang];
  const areaName = (id: string | null) =>
    id ? (clock.areas.find((area) => area.id === id)?.name ?? null) : null;
  const checksFence = clock.fenceMode !== 'off' && clock.site.hasFence;

  const tap = async (
    kind: PunchKind,
    breakKind: 'meal' | 'rest' | null = null,
    area: string | null = null,
  ) => {
    setBusy(kind + (breakKind ?? ''));
    setNotice(null);
    try {
      const location = checksFence ? await readLocation() : null;
      if (checksFence && !location && clock.fenceMode === 'block') {
        setNotice({ tone: 'error', text: t.locationNeeded });
        return;
      }
      const result = await phonePunchAction({
        kind,
        breakKind,
        areaId: area,
        clientRef: newClientRef(),
        location,
      });
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error.message });
        return;
      }
      const data: PhonePunchResult = result.data;
      setClock(data.clock);
      if (data.status === 'refused') {
        if (data.reason === 'outside_fence')
          setNotice({ tone: 'error', text: t.blocked(distanceText(data.distanceM), clock.site.name) });
        else if (data.reason === 'off') setNotice({ tone: 'error', text: t.phoneOff });
        else
          setNotice({
            tone: 'error',
            text:
              data.reason === 'already_in'
                ? t.alreadyIn(data.sinceText)
                : data.reason === 'not_in'
                  ? t.notIn
                  : data.reason === 'on_break'
                    ? t.onBreakNow
                    : data.reason === 'week_locked'
                      ? t.weekLocked
                      : t.notOnBreak,
          });
      } else if (data.status === 'already') setNotice({ tone: 'ok', text: t.alreadyDone });
      else {
        const done =
          kind === 'in'
            ? t.doneIn(data.atText)
            : kind === 'out'
              ? t.doneOut(data.atText)
              : kind === 'break_start'
                ? breakKind === 'rest'
                  ? t.doneRest(data.atText)
                  : t.doneMeal(data.atText)
                : kind === 'break_end'
                  ? t.doneBreakEnd(data.atText)
                  : t.doneSwitch(data.atText, areaName(area));
        setNotice(
          data.outsideFence
            ? { tone: 'warn', text: `${done}. ${t.farAway(distanceText(data.distanceM), clock.site.name)}` }
            : { tone: 'ok', text: done },
        );
      }
    } catch {
      setNotice({ tone: 'error', text: t.noSignal });
    } finally {
      setBusy(null);
      setPicking(false);
    }
  };

  const stateLine =
    clock.state === 'working'
      ? t.working(clock.sinceText ?? '', areaName(clock.areaId))
      : clock.state === 'on_break'
        ? clock.breakKind === 'rest'
          ? t.onRest(clock.sinceText ?? '')
          : t.onMeal(clock.sinceText ?? '')
        : t.notClockedIn;

  if (!clock.enabled) {
    return (
      <div
        className="mx-auto flex max-w-md flex-col items-center gap-4 rounded-2xl border border-border-subtle bg-panel p-8 text-center"
        data-testid="phone-clock-off"
      >
        <ShieldCheck aria-hidden className="size-12 text-icon" />
        <p className="text-lg text-fg">{t.phoneOff}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4" data-testid="phone-clock">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-3xl font-semibold text-fg">{t.hi(clock.person.firstName)}</h2>
          <p className="text-base text-fg-secondary">
            {clock.site.name} · {clock.person.number}
          </p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border-strong bg-panel px-3 text-sm font-semibold text-fg hover:bg-muted"
          onClick={() => setLang(lang === 'en' ? 'es' : 'en')}
          data-testid="phone-language"
        >
          <Languages aria-hidden className="size-4" />
          {t.language}
        </button>
      </div>

      <div
        className={cn(
          'rounded-2xl border p-5',
          clock.state === 'off'
            ? 'border-border-subtle bg-sunken'
            : clock.state === 'on_break'
              ? 'border-warning/40 bg-warning-subtle'
              : 'border-success/40 bg-success-subtle',
        )}
      >
        <p className="flex items-center gap-2 text-xl font-semibold text-fg" data-testid="phone-state">
          <span
            aria-hidden
            className={cn(
              'size-3 rounded-full',
              clock.state === 'off'
                ? 'bg-border-strong'
                : clock.state === 'on_break'
                  ? 'bg-warning'
                  : 'bg-success',
            )}
          />
          {stateLine}
        </p>
        <p className="mt-1 text-sm text-fg-secondary">
          {clock.today ? t.yourShiftToday(clock.today.start, clock.today.end) : t.noShiftToday}
        </p>
      </div>

      {notice ? (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-start gap-2 rounded-2xl px-4 py-3 text-base font-medium',
            notice.tone === 'ok'
              ? 'bg-success-subtle text-success-text'
              : notice.tone === 'warn'
                ? 'bg-warning-subtle text-warning-text'
                : 'bg-danger-subtle text-danger-text',
          )}
          data-testid="phone-notice"
        >
          {notice.tone === 'ok' ? <Check aria-hidden className="mt-0.5 size-5 shrink-0" /> : null}
          {notice.text}
        </p>
      ) : null}

      {busy && checksFence ? <p className="text-center text-sm text-fg-muted">{t.locating}</p> : null}

      {picking ? (
        <div className="flex flex-col gap-2" data-testid="phone-areas">
          <p className="text-lg font-semibold text-fg">{t.pickArea}</p>
          {clock.areas.map((area) => (
            <button
              key={area.id}
              type="button"
              className={cn(quiet, 'justify-start', areaId === area.id && 'border-primary bg-primary-subtle')}
              onClick={() => {
                setAreaId(area.id);
                if (clock.state === 'working') void tap('switch', null, area.id);
                else setPicking(false);
              }}
            >
              <span
                aria-hidden
                className="size-3 rounded-full"
                style={{ background: area.color ?? 'var(--color-border-strong)' }}
              />
              {area.name}
            </button>
          ))}
          <button type="button" className={quiet} onClick={() => setPicking(false)}>
            {t.back}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {clock.allowed.includes('in') ? (
            <>
              {clock.areas.length > 0 ? (
                <button
                  type="button"
                  className="flex min-h-12 items-center justify-between gap-2 rounded-xl border border-border-subtle bg-panel px-4 text-left text-base text-fg hover:bg-muted"
                  onClick={() => setPicking(true)}
                  data-testid="phone-change-area"
                >
                  <span className="flex items-center gap-2">
                    <MapPin aria-hidden className="size-5 text-icon" />
                    {areaName(areaId) ?? t.pickArea}
                  </span>
                  <span className="font-semibold text-fg-link">{t.change}</span>
                </button>
              ) : null}
              <button
                type="button"
                className={cn(primary, 'min-h-20 text-2xl')}
                disabled={busy !== null}
                onClick={() => void tap('in', null, areaId)}
                data-testid="phone-clock-in"
              >
                <LogIn aria-hidden className="size-7" />
                {t.clockIn}
              </button>
            </>
          ) : null}
          {clock.allowed.includes('break_end') ? (
            <button
              type="button"
              className={cn(primary, 'min-h-20 text-2xl')}
              disabled={busy !== null}
              onClick={() => void tap('break_end')}
              data-testid="phone-break-end"
            >
              <Repeat aria-hidden className="size-7" />
              {t.endBreak}
            </button>
          ) : null}
          {clock.allowed.includes('break_start') ? (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                className={quiet}
                disabled={busy !== null}
                onClick={() => void tap('break_start', 'meal')}
                data-testid="phone-meal"
              >
                <Utensils aria-hidden className="size-6" />
                {t.startMeal}
              </button>
              <button
                type="button"
                className={quiet}
                disabled={busy !== null}
                onClick={() => void tap('break_start', 'rest')}
                data-testid="phone-rest"
              >
                <Coffee aria-hidden className="size-6" />
                {t.startRest}
              </button>
            </div>
          ) : null}
          {clock.allowed.includes('switch') && clock.areas.length > 1 ? (
            <button
              type="button"
              className={quiet}
              disabled={busy !== null}
              onClick={() => setPicking(true)}
              data-testid="phone-switch"
            >
              <MapPin aria-hidden className="size-6" />
              {t.switchArea}
            </button>
          ) : null}
          {clock.allowed.includes('out') ? (
            <button
              type="button"
              className={cn(
                base,
                'min-h-20 border-2 border-danger bg-panel text-2xl text-danger-text hover:bg-danger-subtle',
              )}
              disabled={busy !== null}
              onClick={() => void tap('out')}
              data-testid="phone-clock-out"
            >
              <LogOut aria-hidden className="size-7" />
              {t.clockOut}
            </button>
          ) : null}
        </div>
      )}
      {checksFence ? <p className="text-center text-xs text-fg-muted">{t.locationPrivacy}</p> : null}
    </div>
  );
}
