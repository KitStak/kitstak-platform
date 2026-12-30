// @vitest-environment jsdom
/** F-210 and F-231: text typed before the scripts of a page are ready stays in the field and reaches the form. */
import { act, useState } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodeInput } from '@/app/(auth)/_components/code-input';
import { PasswordInput } from '@/app/(auth)/_components/form-parts';
import { Input } from './input';

const joined = vi.fn();
const ref = vi.fn();

function Form() {
  const [name, setName] = useState('');
  const [city, setCity] = useState('Austin');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        joined({ name, city, password, code });
      }}
    >
      <Input ref={ref} id="name" value={name} onChange={(event) => setName(event.target.value)} />
      <Input id="city" value={city} onChange={(event) => setCity(event.target.value)} />
      <PasswordInput id="password" value={password} onChange={(event) => setPassword(event.target.value)} />
      <CodeInput id="code" value={code} onChange={setCode} />
      <Input id="untouched" defaultValue="as it was" />
      <button id="join">Join</button>
    </form>
  );
}

let host: HTMLElement;
let root: Root;
const field = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  host.innerHTML = renderToString(<Form />);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  joined.mockReset();
});

it('keeps the text of every field and sends it with the form', async () => {
  field('name').value = 'Ana Ruiz';
  field('password').value = 'long enough words';
  field('code').value = '123 456';
  await act(async () => {
    root = hydrateRoot(host, <Form />);
  });
  expect(field('name').value).toBe('Ana Ruiz');
  await act(async () => host.querySelector<HTMLButtonElement>('#join')!.click());
  expect(joined).toHaveBeenCalledWith({
    name: 'Ana Ruiz',
    city: 'Austin',
    password: 'long enough words',
    code: '123456',
  });
  expect(field('untouched').value).toBe('as it was');
  expect(ref).toHaveBeenCalledWith(field('name'));
});
