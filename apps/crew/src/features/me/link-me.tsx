'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Link2, UserPlus, Users } from 'lucide-react';
import { ButtonLink } from '@/components/crew/button-link';
import {
  Button,
  Combobox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
} from '@/components/ui';
import { createMyPersonAction, linkMeToPersonAction } from '@/server/actions/people';
import type { LinkMeOptions } from '@/server/domain/link-me';
import { routes } from '@/lib/routes';
import { useRun } from '@/features/people/bits';

/** The two ways forward for an owner, admin or supervisor whose login has no person yet. */
export function LinkMe({ options }: { readonly options: LinkMeOptions }) {
  const router = useRouter();
  const { run, pending, fields } = useRun();
  const [mode, setMode] = useState<'pick' | 'make' | null>(null);
  const [personId, setPersonId] = useState<string | null>(null);
  const [firstName, setFirstName] = useState(options.firstName);
  const [lastName, setLastName] = useState(options.lastName);

  const done = (linked: { personId: string } | null) => {
    if (!linked) return;
    setMode(null);
    router.refresh();
  };
  const link = async () => {
    if (!personId) return;
    done(
      await run('link', () => linkMeToPersonAction({ personId }), {
        success: 'Your login is linked',
        refresh: false,
      }),
    );
  };
  const make = async () => {
    done(
      await run('make', () => createMyPersonAction({ firstName, lastName, email: options.email }), {
        success: 'You are set up in Crew',
        refresh: false,
      }),
    );
  };

  return (
    <>
      <div className="flex flex-wrap justify-center gap-2">
        <Button leadingIcon={<Link2 aria-hidden />} onClick={() => setMode('pick')} data-testid="link-me">
          Link my login to a person
        </Button>
        <ButtonLink
          href={routes.people()}
          variant="secondary"
          icon={<Users aria-hidden className="size-4" />}
        >
          Open People
        </ButtonLink>
      </div>
      <Dialog open={mode !== null} onOpenChange={(open) => setMode(open ? (mode ?? 'pick') : null)}>
        <DialogContent size="sm">
          {mode === 'make' ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void make();
              }}
            >
              <DialogHeader
                title="Add me as a person"
                description="Crew makes an employee at your main site with your login, so My work shows your own shifts and time card."
              />
              <DialogBody className="flex flex-col gap-3">
                <Field label="First name" required error={fields.firstName ?? null}>
                  {({ inputId, invalid }) => (
                    <Input
                      id={inputId}
                      invalid={invalid}
                      value={firstName}
                      onChange={(event) => setFirstName(event.target.value)}
                      autoFocus
                    />
                  )}
                </Field>
                <Field label="Last name" required error={fields.lastName ?? null}>
                  {({ inputId, invalid }) => (
                    <Input
                      id={inputId}
                      invalid={invalid}
                      value={lastName}
                      onChange={(event) => setLastName(event.target.value)}
                    />
                  )}
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setMode('pick')}>
                  Back
                </Button>
                <Button type="submit" loading={pending === 'make'} data-testid="link-me-make">
                  Add me
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void link();
              }}
            >
              <DialogHeader
                title="Link my login to a person"
                description="Pick yourself from the people who have no login yet. If you are not there, add yourself."
              />
              <DialogBody className="flex flex-col gap-3">
                <Field label="Person" error={fields.personId ?? null}>
                  {({ inputId }) => (
                    <Combobox
                      id={inputId}
                      options={options.candidates.map((row) => ({
                        value: row.id,
                        label: row.label,
                        keywords: [row.number],
                      }))}
                      value={personId}
                      onValueChange={setPersonId}
                      placeholder={
                        options.candidates.length > 0 ? 'Pick a person' : 'Nobody is waiting for a login'
                      }
                      searchPlaceholder="Type a name or number"
                      emptyMessage="Nobody by that name"
                      disabled={options.candidates.length === 0}
                    />
                  )}
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  leadingIcon={<UserPlus aria-hidden />}
                  onClick={() => setMode('make')}
                  data-testid="link-me-new"
                >
                  I am not on the list
                </Button>
                <Button
                  type="submit"
                  disabled={!personId}
                  loading={pending === 'link'}
                  data-testid="link-me-save"
                >
                  Link me
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
