import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { JoinInvitations } from './join-invitations';

it('delegates joining to the configured Portal, with the invitation ID as a single path segment', () => {
  const html = renderToStaticMarkup(
    <JoinInvitations
      portal="https://portal.example/"
      invitations={[
        { id: 'id', orgName: 'Example & Co', inviterName: 'Taylor' },
        { id: '//other.example/?redirect=x', orgName: 'Another', inviterName: null },
      ]}
    />,
  );
  expect(html).toContain('href="https://portal.example/invite/id"');
  expect(html).toContain('href="https://portal.example/invite/%2F%2Fother.example%2F%3Fredirect%3Dx"');
  expect(html).toContain('Example &amp; Co');
  expect(html).toContain('Taylor invited you.');
  expect(html).not.toContain('<button');
});

it('omits invitation links and IDs if the matching preview cannot be resolved', () => {
  const html = renderToStaticMarkup(
    <JoinInvitations
      portal="https://preview-unavailable.invalid"
      invitations={[{ id: 'private-id', orgName: 'Example', inviterName: null }]}
    />,
  );
  expect(html).not.toContain('private-id');
  expect(html).not.toContain('href=');
});
