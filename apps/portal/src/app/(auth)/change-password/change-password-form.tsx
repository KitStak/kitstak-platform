'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { Button, EmailText, Field } from '@/components/ui';
import { changePassword, signOut } from '@/lib/auth-client';
import {
  AuthHeading,
  FormAlert,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PasswordInput,
  PasswordRules,
  StrengthMeter,
  authErrorMessage,
  passwordFieldError,
} from '../_components/form-parts';
import { changePasswordCopy, type ChangePasswordCopy, type ChangePasswordMode } from './mode';
import { passwordIssue } from '@/features/signup/password-rules';

const schemaFor = (copy: ChangePasswordCopy) =>
  z
    .object({
      currentPassword: z.string().min(1, copy.currentMissing),
      newPassword: z
        .string()
        .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
        .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`),
      confirmPassword: z.string(),
    })
    .refine((value) => value.newPassword !== value.currentPassword, {
      path: ['newPassword'],
      message: copy.sameAsCurrent,
    })
    .refine((value) => value.newPassword === value.confirmPassword, {
      path: ['confirmPassword'],
      message: 'The two passwords do not match.',
    });

type FieldName = 'currentPassword' | 'newPassword' | 'confirmPassword';
type FieldErrors = Partial<Record<FieldName, string>>;

/** Friendly copy for the change-password errors the shared auth layer returns. */
function changeErrorMessage(
  error: { readonly code?: string; readonly message?: string; readonly status?: number },
  copy: ChangePasswordCopy,
): string {
  if (error.code === 'INVALID_PASSWORD') return copy.wrongCurrent;
  // A password change allows 5 tries a minute, so the wait is 1 minute.
  return authErrorMessage(error, 1);
}

export function ChangePasswordForm({
  email,
  returnTo,
  mode = 'forced',
}: {
  readonly email: string;
  /** `forced`: an administrator-set password; `voluntary`: the person chose to change it (./mode.ts). */
  readonly mode?: ChangePasswordMode;
  /** Already validated on the server: a portal path or a sibling KitStak app URL. */
  readonly returnTo: string;
}) {
  const router = useRouter();
  const copy = changePasswordCopy(mode);
  const [values, setValues] = useState<Record<FieldName, string>>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const setField = (field: FieldName, value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const parsed = schemaFor(copy).safeParse(values);
    // The same rules the server checks, said here first: every missing rule at once, the email
    // name, and a password that is too easy to guess.
    const issue = passwordIssue(values.newPassword, { email });
    if (!parsed.success || issue) {
      const flat: Partial<Record<FieldName, string[]>> = parsed.success
        ? {}
        : z.flattenError(parsed.error).fieldErrors;
      setFieldErrors({
        currentPassword: flat.currentPassword?.[0],
        newPassword: issue ?? flat.newPassword?.[0],
        confirmPassword: flat.confirmPassword?.[0],
      });
      return;
    }
    setFieldErrors({});
    setPending(true);
    try {
      const result = await changePassword({
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        // The password someone else knew must not leave any other session signed in.
        revokeOtherSessions: true,
      });
      if (result.error) {
        setError(changeErrorMessage(result.error, copy));
        setPending(false);
        return;
      }
      // A full navigation: the destination may be another KitStak app.
      window.location.assign(returnTo);
    } catch {
      setError('We couldn’t reach KitStak. Check your connection and try again.');
      setPending(false);
    }
  };

  const onSignOut = async () => {
    try {
      await signOut();
    } finally {
      router.replace('/login?notice=signed-out');
      router.refresh();
    }
  };

  return (
    <>
      <AuthHeading
        title={copy.title}
        subtitle={
          mode === 'forced' ? (
            <>
              Your account <EmailText email={email} className="font-semibold text-fg" /> was set up with a
              temporary password. Replace it with one only you know to continue.
            </>
          ) : (
            <>
              For <EmailText email={email} className="font-semibold text-fg" />. You stay signed in here;
              every other device is signed out.
            </>
          )
        }
      />
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        {error ? <FormAlert>{error}</FormAlert> : null}
        <Field label={copy.currentLabel} error={fieldErrors.currentPassword}>
          {({ inputId, describedBy, invalid }) => (
            <PasswordInput
              id={inputId}
              autoComplete="current-password"
              autoFocus
              value={values.currentPassword}
              onChange={(event) => setField('currentPassword', event.target.value)}
              aria-describedby={describedBy}
              invalid={invalid}
            />
          )}
        </Field>
        {/* The checklist under the field says every rule and marks what is missing, so the error is not printed twice. */}
        <Field label="New password" error={fieldErrors.newPassword} errorHidden>
          {({ inputId, describedBy, invalid }) => (
            <div className="flex flex-col gap-2">
              <PasswordInput
                id={inputId}
                autoComplete="new-password"
                value={values.newPassword}
                onChange={(event) => {
                  setField('newPassword', event.target.value);
                  // After a refusal the sentence follows what is typed, so it is never about an older try.
                  if (fieldErrors.newPassword) {
                    const issue = passwordIssue(event.target.value, { email }) ?? undefined;
                    setFieldErrors((current) => ({ ...current, newPassword: issue }));
                  }
                }}
                aria-describedby={[describedBy, `${inputId}-rules`].filter(Boolean).join(' ')}
                invalid={invalid}
              />
              <StrengthMeter password={values.newPassword} context={{ email }} />
              <PasswordRules
                password={values.newPassword}
                id={`${inputId}-rules`}
                showMissing={Boolean(fieldErrors.newPassword)}
                error={passwordFieldError(values.newPassword, fieldErrors.newPassword)}
                context={{ email }}
              />
            </div>
          )}
        </Field>
        <Field label="Confirm new password" error={fieldErrors.confirmPassword}>
          {({ inputId, describedBy, invalid }) => (
            <PasswordInput
              id={inputId}
              autoComplete="new-password"
              value={values.confirmPassword}
              onChange={(event) => setField('confirmPassword', event.target.value)}
              aria-describedby={describedBy}
              invalid={invalid}
            />
          )}
        </Field>
        <Button type="submit" size="lg" fullWidth loading={pending}>
          {copy.submit}
        </Button>
      </form>
      <p className="mt-8 text-center text-base text-fg-secondary">
        Not you?{' '}
        <button type="button" onClick={onSignOut} className="font-semibold text-fg-link hover:underline">
          Sign out
        </button>
      </p>
    </>
  );
}
